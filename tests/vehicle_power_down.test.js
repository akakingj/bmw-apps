'use strict';

const assert = require('assert');
const crypto = require('crypto');
const { Diag } = require('../kit/runtime/diag');
const { createController } = require('../apps/cluster_light_keeper/power-controller');

const vin = 'TEST0000000000001';
const salt = Buffer.alloc(16, 7);
const verifier = salt.toString('hex') + ':' + crypto.pbkdf2Sync(vin, salt, 600000, 32, 'sha256').toString('hex');
const keys = ['2e:f190', '40:2531', '18:da2e', '18:da31', '12:5955', '12:473a'];
const replies = {
    '2e:f190': [0x62, 0xF1, 0x90].concat(Array.from(Buffer.from(vin))),
    '40:2531': [0x62, 0x25, 0x31, 0x05],
    '18:da2e': [0x62, 0xDA, 0x2E, 0, 0],
    '18:da31': [0x62, 0xDA, 0x31, 0, 1],
    '12:5955': [0x62, 0x59, 0x55, 0, 0],
    '12:473a': [0x62, 0x47, 0x3A, 0, 0]
};

async function bench(settings) {
    const s = settings || {};
    const calls = [];
    let recv, t = 0, visible = true, ctrl;
    let speed = 0;
    const frame = (ecu, uds) => {
        const hdr = [0, 0, 0, 0, 0, 0, ecu, 0, 0];
        recv({ udsResponse: Buffer.from(hdr.concat(uds)), errorCode: 0 });
    };
    const signals = {
        proxy: async () => ({}),
        on: async (_, name, fn) => { assert.strictEqual(name, 'sendTasuResponse'); recv = fn; },
        onAvailable: async (_, fn) => fn(true),
        call: async (_, method, p, timeout) => {
            assert.strictEqual(method, 'sendTasuRequest');
            assert.strictEqual(p.sourceAddress, 0xF2);
            assert.strictEqual(p.udsDataLength, p.udsData.length);
            const ecu = p.targetAddress, sid = p.serviceID, data = p.udsData;
            const key = ecu.toString(16) + ':' + data.toString('hex');
            calls.push([sid, key]);
            if (s.onCall) s.onCall({ ctrl, sid, key, elapsed: (n) => { t += n; }, hide: () => { visible = false; } });
            if (sid === 0x22) {
                assert.strictEqual(timeout, 1000);
                assert(keys.indexOf(key) >= 0);
                const r = Object.prototype.hasOwnProperty.call(s, key) ? s[key] : replies[key];
                // An answer to the same DID from another controller cannot authorize anything.
                frame(0x10, replies[key]);
                if (r) frame(ecu, r);
                return { TasuErrorEnum: 'NO_ERROR' };
            }
            assert.strictEqual(sid, 0x31);
            assert.strictEqual(key, '40:011031101002');
            assert.strictEqual(timeout, 1600);
            if (s.busy) return { TasuErrorEnum: 'APP_REQUEST_TEMPORARILY_NOT_ACCEPTED' };
            if (s.linkGone) throw new Error('transport disconnected before reply');
            if (s.decline) frame(ecu, [0x7F, 0x31, 0x22]);
            else {
                frame(ecu, [0x71, 0x01, 0x10, 0x32]);
                frame(0x10, [0x71, 0x01, 0x10, 0x31]);
                frame(ecu, [0x71, 0x01, 0x10, 0x31]);
            }
            return { TasuErrorEnum: 'NO_ERROR' };
        }
    };
    const diag = new Diag(signals, { info: () => {}, warn: () => {} });
    await diag.init();
    ctrl = createController({
        diag,
        now: () => t,
        visible: () => visible,
        readSpeed: async () => speed,
        verifier: s.verifier === undefined ? verifier : s.verifier
    });
    return {
        ctrl, diag, calls, signals, at: (n) => { t = n; }, speed: (n) => { speed = n; },
        writes: () => calls.filter((a) => a[0] === 0x31).length
    };
}

async function main() {
    const b = await bench();
    await b.ctrl.powerDown();
    assert.deepStrictEqual(b.calls, []);
    await b.ctrl.check();
    assert.strictEqual(b.ctrl.state().phase, 'ready');
    assert.deepStrictEqual(b.calls.map((c) => c[1]), keys);
    b.at(100);
    await b.ctrl.powerDown();
    assert.strictEqual(b.writes(), 0);
    b.at(510);
    await Promise.all([b.ctrl.powerDown(), b.ctrl.powerDown()]);
    assert.strictEqual(b.ctrl.state().phase, 'accepted');
    assert.strictEqual(b.writes(), 1);
    assert.deepStrictEqual(b.calls.slice(6, 12).map((c) => c[1]), keys);
    b.ctrl.invalidate();
    await b.ctrl.check();
    await b.ctrl.powerDown();
    assert.strictEqual(b.writes(), 1);
    assert.strictEqual(b.diag.listenerCount('frame'), 0);

    const blocked = [
        { verifier: '' },
        { verifier: '0'.repeat(64) },
        { verifier: '0'.repeat(32) + ':' + '0'.repeat(64) },
        { '2e:f190': [0x62, 0xF1, 0x90] },
        { '40:2531': [0x62, 0x25, 0x31, 0x0A] },
        { '18:da2e': [0x62, 0xDA, 0x2E, 0, 1] }, // requested range and actual gear both matter
        { '18:da31': [0x62, 0xDA, 0x31, 0, 0] },
        { '18:da31': [0x62, 0xDA, 0x31, 0, 1, 0] }, // wrong payload length
        { '12:5955': [0x62, 0x59, 0x55, 0x05, 0] },
        { '12:473a': [0x62, 0x47, 0x3A, 0, 1] },
        { '12:473a': [0x7F, 0x22, 0x31] },
        { '12:473a': null }, // valid-looking reply from wrong ECU, target timeout
        { onCall: ({ elapsed }) => elapsed(1200) }
    ];
    for (const settings of blocked) {
        const x = await bench(settings);
        await x.ctrl.check();
        assert.strictEqual(x.ctrl.state().phase, 'blocked');
        x.at(700);
        await x.ctrl.powerDown();
        assert.strictEqual(x.writes(), 0);
    }

    for (const n of [undefined, '0', 65535, 1]) {
        const x = await bench();
        await x.ctrl.check();
        x.speed(n);
        x.at(700);
        await x.ctrl.powerDown();
        assert.strictEqual(x.ctrl.state().phase, 'blocked');
        assert.strictEqual(x.writes(), 0);
    }

    const changedVehicle = {};
    const swapped = await bench(changedVehicle);
    await swapped.ctrl.check();
    swapped.at(700);
    changedVehicle['2e:f190'] = [0x62, 0xF1, 0x90].concat(Array.from(Buffer.from('TEST0000000000002')));
    await swapped.ctrl.powerDown();
    assert.strictEqual(swapped.ctrl.state().phase, 'blocked');
    assert.strictEqual(swapped.writes(), 0);

    const changed = await bench();
    await changed.ctrl.check();
    changed.at(13001);
    await changed.ctrl.powerDown();
    assert.strictEqual(changed.ctrl.state().phase, 'idle');
    assert.strictEqual(changed.writes(), 0);

    let count = 0;
    const hidden = await bench({ onCall: ({ ctrl, key, hide }) => {
        if (key === '12:473a' && ++count === 2) { hide(); ctrl.invalidate(); }
    } });
    await hidden.ctrl.check();
    hidden.at(700);
    await hidden.ctrl.powerDown();
    assert.strictEqual(hidden.writes(), 0);

    for (const [settings, phase] of [
        [{ decline: true, '40:2531': [0x62, 0x25, 0x31, 0x07] }, 'rejected'],
        [{ busy: true }, 'uncertain'],
        [{ linkGone: true }, 'uncertain']
    ]) {
        const x = await bench(settings);
        await x.ctrl.check();
        assert.strictEqual(x.ctrl.state().phase, 'ready');
        x.at(700);
        await x.ctrl.powerDown();
        assert.strictEqual(x.ctrl.state().phase, phase);
        await x.ctrl.powerDown();
        assert.strictEqual(x.writes(), 1);
        assert.strictEqual(x.diag.listenerCount('frame'), 0);
    }
    console.log('Vehicle Power Down: safety, one-send transport, focus loss and uncertain response checks passed.');
}

module.exports = { bench, verifier };
if (require.main === module) main().catch((e) => { console.error(e); process.exitCode = 1; });
