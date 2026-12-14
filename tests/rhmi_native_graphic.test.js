'use strict';

const assert = require('assert');
const fs = require('fs');
const { EventEmitter } = require('events');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../kit/runtime/mgu.js'), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));
function pixel(n) {
    return { d: Buffer.from([n]), png: () => Buffer.from([n]) };
}
function deferred() {
    let finish;
    const promise = new Promise((resolve) => { finish = resolve; });
    return { finish, promise };
}

async function setup() {
    const calls = [], queue = [], files = new Map(), handles = new Map(), logs = [];
    let nativeRows = 0, nextHandle = 0, displayed, errorFor, errorText, assetGate;
    const main = new EventEmitter();
    main.getId = () => 1;
    const image = new EventEmitter();
    // The local placeholder makes the old setValue path skip a native row update.
    image.localRows = 1;
    image.setRowCount = (n) => { image.localRows = n; queue.push({ count: n }); calls.push(['row', n]); return Promise.resolve(); };
    image.setValue = async (row, cell, file, type) => {
        if (row >= image.localRows) await image.setRowCount(row + 1);
        queue.push({ row, file });
        calls.push(['cell', cell, file, type]);
        if (type === 'ResourceId') assert(handles.has(file), 'the ResourceId must already have an SDK handle');
    };
    const rhmi = new EventEmitter();
    rhmi.getByName = (name) => name === 'MAIN' ? main : (name === 'MAIN_GFX' ? image : null);
    rhmi.flush = async () => {
        const batch = queue.splice(0, queue.length);
        for (const update of batch) {
            const row = update.count !== undefined;
            calls.push(['flush', row ? 'row' : 'cell']);
            if (row && errorFor === 'row' || !row && errorFor === 'cell') {
                errorFor = '';
                throw new Error(errorText);
            }
            if (row) nativeRows = update.count;
            else {
                if (update.row >= nativeRows) throw new Error('RemoteError: INVALID_MODELID');
                if (assetGate) await assetGate.promise;
                displayed = update.file;
            }
        }
    };
    rhmi.getResourceBundle = () => ({
        getResourceHandle: (file) => handles.get(file),
        createResourceHandles: async ([file]) => {
            assert(files.has(file), 'the PNG must be published before registering its path');
            assert(!handles.has(file), 'a live native image path must not be overwritten');
            handles.set(file, ++nextHandle);
            calls.push(['create', file]);
        },
        destroyResourceHandles: async ([file]) => {
            assert.notStrictEqual(file, displayed, 'do not destroy the currently displayed handle');
            handles.delete(file);
            calls.push(['destroy', file]);
        },
    });

    class FakeOnlineApp extends EventEmitter {
        async start() { this.startReason = 'AUTOSTART'; this.rhmiApplication = rhmi; }
        async registerActive() {}
        async initialized() {}
    }
    const sdkLog = { warn() {}, error() {}, info() {}, debug() {} };
    const processStub = new EventEmitter();
    processStub.env = {};
    processStub.cwd = () => '/test/data';
    const moduleStub = { exports: {} };
    const deps = {
        fs: {
            existsSync: () => false,
            readdirSync: () => [],
            appendFileSync: (_file, line) => logs.push(line),
            writeFileSync: (file, value) => files.set(file, value),
            renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); },
            unlinkSync: (file) => files.delete(file),
            readFileSync(file) {
                const name = path.basename(file);
                if (name === 'app-spec.json') return JSON.stringify({
                    id: 'test_app', version: '0.0.0', screens: [{ name: 'MAIN', kind: 'canvas' }], settings: [],
                });
                if (name === 'application.json') return JSON.stringify({ application: { entryPoints: [] } });
                throw new Error('test file not present');
            },
        },
        path,
        'oap-sdk': { OnlineApp: FakeOnlineApp, logging: { getSDKLogger: () => sdkLog } },
        './display': { Display: class Display { present(name, frame, native) { return native(name, frame); } } },
        './hmi-text': { HmiText: class HmiText {} },
        './themes': {}, './sheet': {}, './signals': {},
    };
    vm.runInNewContext(source, {
        process: processStub,
        module: moduleStub,
        require: (id) => deps[id],
        __dirname: '/test/source/javascript/kit',
        setTimeout, clearTimeout, Buffer,
    });
    const ctx = await moduleStub.exports.run();
    return {
        ctx, calls, files, handles, logs, image, rhmi,
        nativeReset() { nativeRows = 0; },
        fail(phase, detail) { errorFor = phase; errorText = detail; },
        delayAsset(gate) { assetGate = gate; },
        displayed: () => displayed,
        push: (value) => ctx.ui.image('MAIN_GFX', pixel(value)),
    };
}

async function main() {
    const f = await setup();
    await f.image.setValue(0, 'Graphic', 7, 'Asset');
    await assert.rejects(f.rhmi.flush(), /INVALID_MODELID/);
    f.calls.length = 0;

    f.fail('row', 'RemoteError: INVALID_MODELID');
    await f.push(1);
    assert.deepStrictEqual(f.calls, [['row', 1], ['flush', 'row']]);
    assert.strictEqual(f.handles.size, 0);
    assert(!f.logs.some((x) => /: shown after/.test(x)));
    f.calls.length = 0;

    const gate = deferred();
    f.delayAsset(gate);
    const first = f.push(1);
    await tick();
    const beforeAck = f.calls.map((x) => x.slice(0, 2));
    assert.deepStrictEqual(beforeAck.map((x) => x[0]), ['row', 'flush', 'create', 'cell', 'flush']);
    assert.strictEqual(f.calls[3][3], 'ResourceId');
    assert.strictEqual(f.displayed(), undefined);
    assert(!f.logs.some((x) => /: shown after/.test(x)), 'a queued update was not yet shown');
    gate.finish();
    await first;
    f.delayAsset(null);
    const accepted1 = f.displayed();
    assert(f.logs.some((x) => /: shown after/.test(x)));
    f.calls.length = 0;
    await f.push(1);
    assert.deepStrictEqual(f.calls, [], 'an unchanged frame must not reset an initialized row');

    f.nativeReset();
    f.ctx.ui._setVisible('MAIN', false);
    f.ctx.ui._setVisible('MAIN', true);
    await f.push(1);
    assert.deepStrictEqual(f.calls.slice(0, 2), [['row', 1], ['flush', 'row']]);
    const accepted2 = f.displayed();
    assert.notStrictEqual(accepted1, accepted2);
    f.calls.length = 0;

    f.fail('cell', 'RemoteError: INVALID_MODELID');
    await f.push(2);
    await tick();   // the retired handle is destroyed before unlinking its file
    const rejected = f.calls.find((x) => x[0] === 'create')[1];
    assert.strictEqual(f.displayed(), accepted2);
    assert(f.handles.has(accepted1) && f.handles.has(accepted2));
    assert(!f.handles.has(rejected) && !f.files.has(rejected));
    assert.deepStrictEqual(f.calls.filter((x) => x[0] === 'destroy'), [['destroy', rejected]]);
    f.calls.length = 0;

    await f.push(2);
    await tick();
    assert.deepStrictEqual(f.calls.slice(0, 2), [['row', 1], ['flush', 'row']]);
    const accepted3 = f.displayed();
    assert(accepted3 && accepted3 !== accepted2);
    assert(!f.handles.has(accepted1) && !f.files.has(accepted1));
    assert(f.handles.has(accepted2) && f.handles.has(accepted3));
    f.calls.length = 0;

    f.fail('cell', 'transport disconnected while awaiting response');
    await f.push(3);
    const pending = f.calls.find((x) => x[0] === 'create')[1];
    assert(f.handles.has(pending), 'an ambiguous response must not free a potentially displayed handle');
    assert.strictEqual(f.displayed(), accepted3);
    f.calls.length = 0;

    await f.push(4);
    await tick();
    const submitted = f.calls.filter((x) => x[0] === 'cell').map((x) => x[2]);
    assert.strictEqual(submitted.length, 2, 'retry the ambiguous candidate, then catch up to the latest frame');
    assert.strictEqual(submitted[0], pending);
    assert.notStrictEqual(submitted[1], pending);
    assert.strictEqual(f.displayed(), submitted[1]);
    assert.strictEqual(f.handles.size, 2);
    console.log('Native graphic: cached row rejection, acknowledged assets, reset, retry and handle retirement verified');
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
