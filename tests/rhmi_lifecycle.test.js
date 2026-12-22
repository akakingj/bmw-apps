'use strict';

const assert = require('assert');
const fs = require('fs');
const { EventEmitter } = require('events');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../kit/runtime/mgu.js'), 'utf8');
const MAIN = 'entry-main';
const OTHER = 'entry-other';
const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
    let finish;
    const promise = new Promise((resolve) => { finish = resolve; });
    return { promise, finish };
}

function fixture(options) {
    const calls = [], logs = [], opens = [], timers = new Map();
    const sdkLog = { warn() {}, error() {}, info() {}, debug() {} };
    const screen = new EventEmitter();
    screen.getId = () => 1;
    let app, nextTimer = 0, now = 100000;
    const rhmi = new EventEmitter();
    const canvas = { name: 'MAIN', kind: 'canvas' };
    const components = { MAIN: screen }, labels = {}, native = {};
    if (options.bar) {
        canvas.nativeBarRows = true;
        canvas.buttons = [['GO', 'Go'], ['STOP', 'Stop']];
        // The SDK resolves setters when queued. Only a flush creates the
        // native rows, and touching the entire canvas would reset MAIN_GFX.
        screen.updateResources = async () => { calls.push('resources MAIN'); };
        for (const [name, text] of [['MAIN_GFX', ''], ...canvas.buttons]) {
            const queue = (key, value) => rhmi.updatePackage.push({ name, key, value });
            components[name] = {
                async updateResources() {
                    calls.push('resources ' + name);
                    queue('initial', text);
                },
                async setProperty(key, value) { queue(key, value); },
                async setValue(row, key, value) {
                    assert.strictEqual(row, 0);
                    queue(key, value);
                },
            };
        }
    }
    rhmi.getByName = (name) => components[name] || null;
    rhmi.mapEntryState = (uuid) => { calls.push('map ' + uuid); return Promise.resolve(); };
    rhmi.openEntryState = (uuid) => {
        opens.push(uuid);
        calls.push('open ' + uuid);
        if (options.openGate) return options.openGate.promise;
        return options.openError ? Promise.reject(new Error(options.openError)) : Promise.resolve();
    };
    rhmi.updatePackage = options.batch || [];
    rhmi.sendCachedUpdates = function () {
        if (options.bar) for (const { name, key, value } of this.updatePackage) {
            if (key === 'initial') native[name] = { Text: value, Visible: 1, Enabled: 1 };
            else native[name][key] = value;
        }
        this.updatePackage = [];
        return options.flushError ? Promise.reject(new Error(options.flushError)) : Promise.resolve();
    };
    rhmi.flush = function () {
        calls.push('flush');
        if (options.flushGate) return options.flushGate.promise.then(() => this.sendCachedUpdates());
        return this.sendCachedUpdates();
    };

    class FakeOnlineApp extends EventEmitter {
        constructor() { super(); app = this; }
        async start() {
            calls.push('start');
            this.startReason = options.reason;
            this.emit('appStatusProxyReady');
            if (options.headless) {
                sdkLog.info('OnlineApp::createRhmiApplication ' + (this.startReason === 'CONFIG_STATE' ?
                    'Skipping creation of RHMI Application due to CONFIG_STATE start reason.' :
                    'No appDescription available, Not creating RHMI App'));
            } else {
                this.rhmiApplication = rhmi;
            }
            if (options.startGate) await options.startGate.promise;
        }
        registerActive() { calls.push('active'); return Promise.resolve(); }
        registerInactive() { calls.push('inactive'); return Promise.resolve(); }
        getLastExecutedEntryPointUuid() { return options.metadata; }
        getLastExecutedEntryPointReason() { return options.entryReason; }
        async initialized() {
            calls.push('initialized');
            if (options.initGate) await options.initGate.promise;
            calls.push('initialized acknowledged');
        }
    }

    const processStub = new EventEmitter();
    processStub.env = {};
    processStub.cwd = () => '/test/data';
    processStub.exit = (code) => calls.push('exit ' + code);
    const moduleStub = { exports: {} };
    const deps = {
        fs: {
            existsSync: () => false,
            readdirSync: () => [],
            appendFileSync: (_file, line) => logs.push(line),
            readFileSync(file) {
                const name = path.basename(file);
                if (name === 'app-spec.json') return JSON.stringify({
                    id: 'test_app', version: '0.0.0', screens: [canvas], settings: [],
                });
                if (name === 'application.json') return JSON.stringify({
                    application: { entryPoints: [{ uuid: MAIN }, { uuid: OTHER }] },
                });
                throw new Error('test file not present');
            },
        },
        path,
        'oap-sdk': { OnlineApp: FakeOnlineApp, logging: { getSDKLogger: () => sdkLog } },
        './display': { Display: class Display {
            label(name, text) { labels[name] = text; }
        } },
        './hmi-text': { HmiText: class HmiText {
            set(component, name, row, cell, text) { return component.setValue(row, cell, text, 'Text'); }
        } },
        './themes': {}, './sheet': {}, './signals': {},
    };
    vm.runInNewContext(source, {
        process: processStub,
        module: moduleStub,
        require: (id) => {
            assert(Object.prototype.hasOwnProperty.call(deps, id), 'Unexpected runtime dependency ' + id);
            return deps[id];
        },
        __dirname: '/test/source/javascript/kit',
        Date: class extends Date { static now() { return now; } },
        setTimeout(fn, delay) { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
        clearTimeout(id) { timers.delete(id); },
    });
    const bookmarks = [];
    const running = moduleStub.exports.run({ async start(ctx) {
        calls.push('app setup');
        if (options.setupGate) await options.setupGate.promise;
        if (options.bookmarks) ctx.onBookmark(() => bookmarks.push(ctx.ui.isVisible('MAIN')));
        calls.push('app setup done');
    } });
    return {
        running, calls, logs, opens, labels, native, bookmarks,
        tile(uuid, reason = 'ENTRY_POINT') { app.emit('entryPointExecute', uuid, reason, 'test'); },
        visibility(reason, visible = true) { app.emit('changeVisibility', { reason, visible, sourceUuid: 'bookmark-id' }); },
        advance(ms) { now += ms; },
        shutdown() { app.emit('shutdown'); },
        runTimers(delay) {
            for (const [id, timer] of timers) {
                if (timer.delay !== delay) continue;
                timers.delete(id);
                timer.fn();
            }
        },
        timers,
    };
}

async function nativeBar() {
    const flushGate = deferred();
    const f = fixture({ reason: 'ENTRY_POINT', metadata: MAIN, bar: true, flushGate });
    await tick();
    assert.deepStrictEqual(f.calls.filter(x => x.startsWith('resources ')).sort(), ['resources GO', 'resources STOP']);
    assert(f.calls.includes('flush') && !f.calls.includes('app setup'), 'app must await native rows');
    flushGate.finish();
    const { ui } = await f.running;
    assert(f.calls.includes('app setup'));
    assert.strictEqual(f.native.GO.Text, 'Go');
    assert.strictEqual(f.native.STOP.Text, 'Stop');
    await ui._setBarHidden(true);
    await ui.rhmi.flush();
    assert.strictEqual(f.native.GO.Visible, 0);
    assert.strictEqual(f.native.STOP.Visible, 0);
    await ui.text('GO', 'Wait');
    await ui.text('GO', 'Resume');
    await ui.text('STOP', 'Cancel');
    await ui.visible('GO', true);
    await ui.visible('STOP', false);
    await ui.enabled('GO', false);
    await ui.enabled('STOP', false);
    await ui.enabled('STOP', true);
    assert.strictEqual(ui.rhmi.updatePackage.length, 0, 'no hidden bar updates queued');
    await ui.rhmi.flush();
    assert.deepStrictEqual(f.labels, { GO: 'Resume', STOP: 'Cancel' });
    assert.deepStrictEqual(f.native, {
        GO: { Text: 'Go', Visible: 0, Enabled: 1 },
        STOP: { Text: 'Stop', Visible: 0, Enabled: 1 },
    }, 'hidden native controls must not receive virtual bar updates');
    await ui._setBarHidden(false);
    await ui.rhmi.flush();
    assert.deepStrictEqual(f.native, {
        GO: { Text: 'Resume', Visible: 1, Enabled: 0 },
        STOP: { Text: 'Cancel', Visible: 0, Enabled: 1 },
    }, 'native fallback restores current controls, not default labels or visibility');
}

async function favorites() {
    // Executed tile and visibility reasons use different enum numbers. In
    // particular, a normal tile with visibilityReason=2 must never trigger it.
    const live = fixture({ reason: 'ENTRY_POINT', metadata: MAIN, bookmarks: true });
    const ctx = await live.running;
    await tick();
    live.visibility(2);
    live.visibility('BOOKMARK', false);
    live.tile('unregistered', 'BOOKMARK');
    live.tile(MAIN, 'QUICK_ACCESS');
    await tick();
    assert.deepStrictEqual(live.bookmarks, []);
    const count = live.opens.length;
    live.tile(MAIN, 2);
    live.visibility('BOOKMARK');
    live.advance(699);
    live.tile(MAIN, 'BOOKMARK');
    assert.deepStrictEqual(live.bookmarks, [true]);
    live.advance(1);
    live.visibility(1);
    assert.deepStrictEqual(live.bookmarks, [true, true]);
    assert.strictEqual(live.opens.length, count, 'a visible screen is not reopened');
    live.advance(900);
    ctx.ui._setFocus('MAIN', false);
    live.tile(MAIN, 'BOOKMARK');
    assert.strictEqual(live.bookmarks.length, 2, 'popup keeps focus');
    ctx.ui._setFocus('MAIN', true);
    live.shutdown();
    live.visibility(1);
    live.tile(MAIN, 2);
    assert.strictEqual(live.bookmarks.length, 2);

    for (const metadata of [
        { reason: 'BOOKMARK' },
        { reason: 'BOOKMARK', metadata: MAIN },
        { reason: 'ENTRY_POINT', metadata: MAIN, entryReason: 'BOOKMARK' },
        { reason: 'ENTRY_POINT', metadata: MAIN, entryReason: '2' },
    ]) {
        const openGate = deferred();
        const cold = fixture(Object.assign({bookmarks: true, openGate}, metadata));
        await cold.running;
        await tick();
        assert.deepStrictEqual(cold.opens, [MAIN]);
        assert.deepStrictEqual(cold.bookmarks, [], 'wait for successful RHMI open');
        cold.visibility(1);
        openGate.finish();
        await tick();
        assert.deepStrictEqual(cold.bookmarks, [true]);
        assert.deepStrictEqual(cold.opens, [MAIN]);
    }

    for (const opt of [{reason: 'BOOKMARK'}, {reason: 'BOOKMARK', metadata: 'unregistered', bookmarks: true},
        {reason: 'ENTRY_POINT', bookmarks: true, entryReason: 'BOOKMARK'}]) {
        const absent = fixture(opt);
        await absent.running;
        if (!opt.bookmarks) absent.visibility('BOOKMARK');
        await tick();
        assert.deepStrictEqual(absent.opens, []);
        assert.deepStrictEqual(absent.bookmarks, []);
    }
    for (const early of [f => f.tile(OTHER, 'BOOKMARK'), f => f.visibility('BOOKMARK')]) {
        const setupGate = deferred();
        const queued = fixture({reason: 'BACKGROUND', bookmarks: true, setupGate});
        await tick();
        early(queued);
        setupGate.finish();
        await queued.running;
        await tick();
        assert.deepStrictEqual(queued.bookmarks, [true]);
        assert.strictEqual(queued.opens.length, 1);
    }
    const setupGate = deferred();
    const superseded = fixture({reason: 'BOOKMARK', bookmarks: true, setupGate});
    superseded.visibility('BOOKMARK');
    superseded.tile(MAIN);
    setupGate.finish();
    await superseded.running;
    await tick();
    assert.deepStrictEqual(superseded.opens, [MAIN]);
    assert.deepStrictEqual(superseded.bookmarks, []);
    const fail = fixture({reason: 'BOOKMARK', bookmarks: true, openError: 'INVALID_MODELID'});
    await fail.running;
    await tick();
    assert.deepStrictEqual(fail.bookmarks, []);
    const retryOptions = {reason: 'BOOKMARK', bookmarks: true, openError: 'INVALID_STATE'};
    const retry = fixture(retryOptions);
    await retry.running;
    await tick();
    assert.deepStrictEqual(retry.bookmarks, []);
    retryOptions.openError = null;
    retry.runTimers(800);
    await tick();
    assert.deepStrictEqual(retry.bookmarks, [true]);
    const openGate = deferred();
    const stopped = fixture({reason: 'BOOKMARK', bookmarks: true, openGate});
    await stopped.running;
    await tick();
    stopped.shutdown();
    openGate.finish();
    await tick();
    assert.deepStrictEqual(stopped.bookmarks, []);
}

async function main() {
    await favorites();
    await nativeBar();
    const config = fixture({ reason: 'CONFIG_STATE', headless: true });
    assert.strictEqual(await config.running, undefined);
    assert.deepStrictEqual(config.calls, ['start', 'inactive', 'initialized', 'initialized acknowledged']);
    assert(config.logs.some((x) => /SDK_INFO .*CONFIG_STATE start reason/.test(x)));
    assert(config.logs.some((x) => /configuration start: no RHMI screen expected/.test(x)));
    assert(!config.logs.some((x) => / ERROR /.test(x)));

    const missing = fixture({ reason: 'ENTRY_POINT', headless: true });
    assert.strictEqual(await missing.running, undefined);
    assert.deepStrictEqual(missing.calls, ['start', 'active', 'inactive', 'initialized', 'initialized acknowledged']);
    assert(missing.logs.some((x) => /SDK_INFO .*No appDescription available/.test(x)));
    assert(missing.logs.some((x) => /no RHMI application \(start reason ENTRY_POINT\)/.test(x)));

    const startGate = deferred(), setupGate = deferred(), initGate = deferred();
    const normal = fixture({ reason: 'ENTRY_POINT', metadata: MAIN, startGate, setupGate, initGate });
    normal.tile(MAIN);
    startGate.finish();
    await tick();
    assert(normal.calls.includes('app setup'));
    normal.tile(MAIN);
    normal.tile('unknown-entry');
    assert.deepStrictEqual(normal.opens, []);
    setupGate.finish();
    await tick();
    assert(normal.calls.includes('initialized'));
    assert(!normal.calls.includes('initialized acknowledged'));
    normal.tile(OTHER);
    normal.tile(OTHER);
    assert.deepStrictEqual(normal.opens, []);
    initGate.finish();
    const ctx = await normal.running;
    await tick();
    assert.deepStrictEqual(normal.opens, [OTHER]);
    assert(normal.calls.indexOf('app setup done') < normal.calls.indexOf('flush'));
    assert(normal.calls.indexOf('initialized acknowledged') < normal.calls.indexOf('open ' + OTHER));
    assert.strictEqual(normal.calls.filter((x) => x === 'active').length, 1);
    assert(ctx.ui.isVisible('MAIN'));

    const cached = fixture({
        reason: 'BOOKMARK', metadata: MAIN, flushError: 'INVALID_MODELID',
        batch: [
            { dataModelUpdate: { componentId: 7, dataModel: ['SECRET_VALUE'] } },
            { propertyUpdate: { componentId: 4, propertyMap: new Map([[2, 'HIDDEN_VALUE']]) } },
            { dataModelUpdate: { componentId: 7, dataModel: [] } },
            { defaultValueUpdate: { componentId: 'not-a-number' } },
        ],
    });
    await cached.running;
    await tick();
    assert.deepStrictEqual(cached.opens, [MAIN]);
    assert(cached.logs.some((x) => /RHMI rejected model batch \(components: 7:dataModelUpdate, 4:propertyUpdate\)/.test(x)));
    assert(cached.logs.some((x) => /ERROR startup RHMI model updates .*INVALID_MODELID/.test(x)));
    assert(!cached.logs.some((x) => /SECRET_VALUE|HIDDEN_VALUE|not-a-number/.test(x)));

    const flushGate = deferred();
    const stalled = fixture({ reason: 'ENTRY_POINT', metadata: MAIN, flushGate });
    await tick();
    assert(stalled.calls.includes('flush'));
    assert.deepStrictEqual(stalled.opens, []);
    stalled.runTimers(1500);
    await stalled.running;
    await tick();
    assert.deepStrictEqual(stalled.opens, [MAIN]);
    assert(stalled.logs.some((x) => /startup RHMI model updates still pending/.test(x)));
    flushGate.finish();

    const cancelGate = deferred();
    const cancelled = fixture({ reason: 'ENTRY_POINT', metadata: MAIN, setupGate: cancelGate });
    await tick();
    cancelled.tile(MAIN);
    cancelled.shutdown();
    cancelled.shutdown();
    cancelGate.finish();
    await cancelled.running;
    assert.deepStrictEqual(cancelled.opens, []);
    assert(!cancelled.calls.includes('initialized'));
    cancelled.runTimers(200);
    assert.strictEqual(cancelled.calls.filter((x) => x === 'exit 0').length, 1);

    const rejected = fixture({ reason: 'ENTRY_POINT', metadata: MAIN, openError: 'INVALID_MODELID' });
    const rejectedCtx = await rejected.running;
    await tick();
    assert.deepStrictEqual(rejected.opens, [MAIN]);
    assert(!rejectedCtx.ui.isVisible('MAIN'));
    assert(!Array.from(rejected.timers.values()).some((timer) => timer.delay === 800));

    const transient = fixture({ reason: 'ENTRY_POINT', metadata: MAIN, openError: 'INVALID_STATE' });
    await transient.running;
    await tick();
    assert(Array.from(transient.timers.values()).some((timer) => timer.delay === 800));
    transient.shutdown();
    transient.runTimers(800);
    assert.deepStrictEqual(transient.opens, [MAIN]);
    transient.runTimers(200);
    assert(transient.calls.includes('exit 0'));
    console.log('RHMI lifecycle: favorite launches, headless acknowledgement, startup tile queue, model diagnostics and clean shutdown verified');
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
