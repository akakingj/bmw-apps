'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

// Resolve the actual tool manifest as build_components.py does, including the
// unmodified DPF Monitor modules and their Kit dependency.
const source = path.resolve(__dirname, '../components/cluster-light-keeper-helper');
const manifest = require(path.join(source, 'component.json'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-dpf-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
for (const name of ['dpf-feed.js', 'catalog.js', 'dpf.js', 'kit/sgbd.js']) {
    const entry = manifest.files.find((f) => f.path === name);
    const dst = path.join(root, name);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(source, entry.from || 'files/' + name), dst);
}
const { readDpf } = require(path.join(root, 'dpf-feed'));
const available = () => true;
const blank = { sootG: null, tempC: null, regen: null, sinceKm: null, nextKm: null, nextMin: null };
const sample = {
    F150: '0F2670', '44BE': '0402', '4502': '2F54', '44BF': '0004581C', '44C7': '01CE', '44B7': '00003160'
};

const reply = (did, raw) => Array.from(Buffer.from('62' + did + raw, 'hex'));
function link(overrides, onRead) {
    const diag = new EventEmitter();
    const values = Object.assign({}, sample, overrides || {});
    diag.calls = [];
    diag.physical = async (target, service, bytes, ms, accept, options) => {
        const did = Buffer.from(bytes).toString('hex').toUpperCase();
        diag.calls.push({ target, service, did, timeout: options.hardTimeoutMs, retries: options.maxRetries,
            unrelated: accept([0x62, 0x99, 0x77, 1]) });
        if (onRead) onRead(did);
        const value = values[did];
        if (value === 'NRC') return [0x7F, 0x22, 0x31];
        if (value == null) return null;
        const uds = reply(did, value);
        diag.emit('frame', { ecu: target, uds });
        return uds;
    };
    return diag;
}

async function run() {
    const unknown = link({ F150: 'DF1234' });
    assert.deepStrictEqual(await readDpf(unknown, () => false), blank);
    assert.strictEqual(unknown.calls.length, 0);
    assert.deepStrictEqual(await readDpf(unknown, available), blank);
    assert.deepStrictEqual(unknown.calls.map((c) => c.did), ['F150']);

    let active = true;
    const cancelled = link({}, (id) => { if (id === '44BE') active = false; });
    assert.deepStrictEqual(await readDpf(cancelled, () => active), blank);
    assert.deepStrictEqual(cancelled.calls.map((c) => c.did), ['F150', '44BE']);

    let now = 1000000;
    const originalNow = Date.now;
    Date.now = () => now;
    try {
        const diag = link();
        const reading = await readDpf(diag, available);
        assert.strictEqual(reading.regen, 'NOT DETECTED');
        assert(Math.abs(reading.sootG - 15.65575) < 0.0001);
        assert(Math.abs(reading.tempC - 329) < 0.2);
        assert.strictEqual(reading.sinceKm, 284.7);
        assert(Math.abs(reading.nextKm - 177.3) < 0.01);
        assert(Math.abs(reading.nextMin - 131.19) < 0.1);
        assert(diag.calls.every((c) => c.target === 0x12 && c.service === 0x22 && c.retries === 0 &&
            c.timeout <= 1000 && !c.unrelated));
        assert.deepStrictEqual(diag.calls.map((c) => c.did), ['F150', '44BE', '4502', '44BF', '44C7', '44B7']);
        await readDpf(diag, available);
        assert.strictEqual(diag.calls.length, 6, 'rapid redraw must not send requests');

        now += 9000;
        diag.emit('frame', { ecu: 0x12, uds: reply('4502', '4AF0') });
        diag.emit('frame', { ecu: 0x12, uds: reply('44BE', '03F0') });
        diag.emit('frame', { ecu: 0x40, uds: reply('44BE', '06F0') });
        const hot = await readDpf(diag, available);
        assert.strictEqual(hot.regen, 'ACTIVE \u00b7 INFERRED');
        assert.strictEqual(hot.nextKm, null);
        assert.strictEqual(hot.nextMin, null);
        assert.strictEqual(diag.calls.length, 6, 'use fresh DPF Monitor broadcasts and slow counters');
        assert.strictEqual(diag.listenerCount('frame'), 1);
        diag.emit('frame', { ecu:0x12, uds:reply('44BB','04') });
        diag.emit('frame', { ecu:0x12, uds:reply('467E','00000000') });
        const request = await readDpf(diag, available);
        assert.strictEqual(request.regen, 'REQUESTED');
        assert.strictEqual(request.nextKm, null);
        diag.emit('frame', { ecu:0x12, uds:reply('467E','00000002') });
        assert.strictEqual((await readDpf(diag, available)).regen, 'ACTIVE');
        assert.strictEqual(diag.calls.length, 6, 'existing flag broadcasts need no new requests');

        now += 50000;
        const n = diag.calls.length;
        diag.physical = async () => { diag.calls.push('timeout'); return null; };
        assert.deepStrictEqual(await readDpf(diag, available), blank);
        assert.strictEqual(diag.calls.length, n + 1, 'stop the batch after timeout');

        const invalid = link({ '44BE': 'FFFF', '4502': '12', '44BF': 'FFFFFFFF' });
        assert.deepStrictEqual(await readDpf(invalid, available), blank);
        const few = link({ '44B7': '00000003' });
        const partial = await readDpf(few, available);
        assert.strictEqual(partial.nextMin, null);
        assert(Math.abs(partial.nextKm - 177.3) < 0.01);
    } finally { Date.now = originalNow; }
    console.log('Keeper DPF: verified DDE, live-only sampling, cancellation, passive reuse and projections passed.');
}
run().catch((e) => { console.error(e); process.exitCode = 1; });
