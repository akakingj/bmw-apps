'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { isIPv4 } = require('node:net');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../apps/hotspot_studio/main.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

async function setup(port = 6801, workerReady = true) {
    let now = 100000, app, tab, render, noteVisible, noteFocus, visible = true, focused = true;
    let deferStart = false, finishStart;
    const sends = [], click = {}, signals = {};
    const peer = { ip: '172.16.222.100', mac: 'B2:11:33:44:55:66', interface: 'wlan_bridge' };
    const factoryDiag = { address: '172.16.222.97', clients: [peer], active: false, listening: false, workerReady };
    const enet = { address: '192.168.68.104', clients: [{ ip: '192.168.70.200', mac: 'B2:22:33:44:55:66' }] };
    const capturedText = [];
    function handle(message, reply) {
        sends.push(message);
        const respond = () => {
            reply({ ok: true, state: { enet, proxy: {}, uplink: { state: 'online' }, factoryDiag } });
        };
        if (message.action === 'diag-start') {
            const grant = () => {
                factoryDiag.active = true; factoryDiag.listening = true; factoryDiag.port = port;
                factoryDiag.client = peer.ip; factoryDiag.expiresAt = now / 1000 + 720;
                respond();
            };
            if (deferStart) finishStart = grant;
            else grant();
        } else {
            if (message.action === 'diag-stop' || (message.action === 'diag-heartbeat' && !message.parked))
                factoryDiag.active = factoryDiag.listening = false;
            respond();
        }
    }
    function connect() {
        const sock = new EventEmitter();
        let closed = false;
        sock.setEncoding = () => {};
        sock.destroy = () => { closed = true; };
        sock.write = (line) => handle(JSON.parse(line), (reply) => {
            if (!closed) sock.emit('data', JSON.stringify(reply) + '\n');
        });
        queueMicrotask(() => { if (!closed) sock.emit('connect'); });
        return sock;
    }
    const deps = {
        net: { isIPv4, connect }, './kit/mgu': { run: (spec) => { app = spec; } },
        './kit/gauges': { panel() {}, frame() {} }, './kit/canvas': { withAlpha: (color) => color },
    };
    class TestDate extends Date { static now() { return now; } }
    vm.runInNewContext(source, {
        require: (id) => deps[id], Date: TestDate, setTimeout, clearTimeout,
    });
    const ctx = {
        spec: { config: {} }, log: {},
        theme: () => ({}), canvas: () => ({
            clear() { return this; }, text(text) { capturedText.push(text); }, roundRect() {}, fillRect() {},
        }),
        ui: {
            isVisible: () => visible, hasFocus: () => focused, image: async () => {},
            onClick(name, cb) { click[name] = cb; }, onVisible(cb) { noteVisible = cb; },
            onFocus(cb) { noteFocus = cb; },
        },
        signals: {
            async watch(_iface, _instance, handlers) {
                Object.assign(signals, handlers);
                return { available: true };
            },
        },
        loop(_name, _fps, callback) { render = callback; },
        onTab(cb) { tab = cb; }, onTap() {},
    };
    await app.start(ctx);
    await flush();
    function samples(speed = 0, gear = 3) {
        signals.statusCarSpeed2({ speedVehicleCentreOfGravity: speed });
        signals.DataPowerTrain2({ statusGearSelectionDrive: { value: gear } });
    }
    return {
        sends, click, tab, render, samples, signals, capturedText,
        activateVisible(v) { visible = v; noteVisible('MAIN', v); },
        activateFocus(v) { focused = v; noteFocus('MAIN', v); },
        holdGrant() { deferStart = true; },
        finishGrant() { finishStart(); },
        advance(ms) { now += ms; },
        actions(action, parked) { return sends.filter((x) => x.action === action &&
            (parked === undefined || x.parked === parked)); },
    };
}

async function start(fixture) {
    fixture.tab(2);
    fixture.click.BTN_CLIENT();
    fixture.samples();
    fixture.click.BTN_ACTION();
    await flush();
}

async function main() {
    const f = await setup();
    f.tab(2);
    f.click.BTN_ACTION();
    await flush();
    assert.equal(f.actions('diag-start').length, 0, 'No auto-select or start without live Park data');
    f.click.BTN_CLIENT();
    f.click.BTN_ACTION();
    await flush();
    assert.equal(f.actions('diag-start').length, 0, 'No start without fresh signals');
    f.samples(0, 3);
    f.click.BTN_ACTION();
    await flush();
    assert.deepEqual(f.actions('diag-start'), [{
        action: 'diag-start', client: '172.16.222.100', clientMac: 'b2:11:33:44:55:66', parked: true,
    }]);
    await f.render();
    assert(f.capturedText.includes('LISTENING • ISTA NOT VERIFIED'));
    assert(f.capturedText.includes('Manual ENET target: 172.16.222.97:6801'));
    const fallback = await setup(16801);
    await start(fallback);
    await fallback.render();
    assert(fallback.capturedText.includes('Manual ENET target: 172.16.222.97:16801'));
    assert(fallback.capturedText.some((x) => x.includes('DiagnosticPort = 16801')));

    const offline = await setup(6801, false);
    await start(offline);
    await offline.render();
    assert.equal(offline.actions('diag-start').length, 0);
    assert(offline.capturedText.includes('DIAGNOSTICS NOT READY'));
    f.advance(1000);
    f.samples();
    await flush();
    assert.equal(f.actions('diag-heartbeat', true).length, 1, 'Renew while the selection and safety state are current');
    f.advance(3201);
    await f.render();
    await flush();
    assert.equal(f.actions('diag-heartbeat', false).length, 1, 'An idle, stale signal must revoke');
    f.samples();
    f.advance(1000);
    await f.render();
    await flush();
    assert.equal(f.actions('diag-heartbeat', true).length, 1, 'Returning to Park must not silently renew');

    const moving = await setup();
    await start(moving);
    moving.signals.statusCarSpeed2({ speedVehicleCentreOfGravity: 1 });
    await flush();
    assert.equal(moving.actions('diag-heartbeat', false).length, 1, 'Even nonzero raw speed below 1 km/h revokes');

    const gear = await setup();
    await start(gear);
    gear.signals.statusGearboxDrive({ statusActualStageDrive: 4 });
    await flush();
    assert.equal(gear.actions('diag-heartbeat', false).length, 1, 'Conflicting live gear readings revoke');

    const hidden = await setup();
    await start(hidden);
    hidden.activateVisible(false);
    await flush();
    assert.equal(hidden.actions('diag-heartbeat', false).length, 1, 'Hiding the app revokes immediately');

    const focus = await setup();
    await start(focus);
    focus.activateFocus(false);
    await flush();
    assert.equal(focus.actions('diag-heartbeat', false).length, 1, 'A covered Diagnostics screen revokes');

    const race = await setup();
    race.holdGrant();
    await start(race);
    race.tab(1);
    race.tab(2);
    race.finishGrant();
    await flush();
    assert.equal(race.actions('diag-heartbeat', false).length, 1, 'A grant that arrived after leaving is still revoked');
    assert.equal(race.actions('diag-heartbeat', true).length, 0);

    const internet = await setup();
    internet.click.BTN_CLIENT();
    internet.click.BTN_ACTION();
    await flush();
    assert.deepEqual(internet.actions('start'), [{ action: 'start', client: '192.168.70.200' }]);
    console.log('Hotspot Studio UI: read-only selection, Park, lifecycle, and existing Huawei action verified');
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
