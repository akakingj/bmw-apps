'use strict';

const assert = require('assert');
const { Diag } = require('../kit/runtime/diag');
const { readBatteries } = require('../components/cluster-light-keeper-helper/files/batteries');

// Saved G12 DDE and PCU replies; no vehicle I/O.
const records = [
    '6240c62e8401480401',
    '6240ad51034b034a034b0349034c030000000c00170031015f04670031',
    '62da57393637d5152b163437b601044c044d044a044f044f044d0462391e37b7'
];
const unknown = { soc: null, volts: null, amps: null };
const normal = {
    main: { soc: 81, volts: 11.908, amps: 16.4 },
    aux: { soc: null, volts: 14.293, amps: 1.285 }
};

async function snapshot(replies, stopAfter, ready) {
    const calls = [];
    let receive;
    const signals = {
        proxy: async () => ({}),
        on: async (_, name, fn) => { receive = fn; },
        onAvailable: async (_, fn) => fn(ready !== false),
        call: async (_, method, req) => {
            calls.push([method, req.targetAddress, req.serviceID, req.udsData.toString('hex')]);
            const answer = replies[calls.length - 1];
            if (!answer) return 'APP_REQUEST_TEMPORARILY_NOT_ACCEPTED';
            const emit = (ecu, data) => {
                const head = Buffer.alloc(9);
                head[6] = ecu;
                receive({ udsResponse: Buffer.concat([head, Buffer.from(data, 'hex')]) });
            };
            // Other applications share the response stream.
            emit(0x10, '6240c62e75012f0401');
            emit(req.targetAddress, '6259550000');
            emit(req.targetAddress, answer);
            return 'NO_ERROR';
        }
    };
    const diag = await new Diag(signals, { info: () => {}, warn: () => {} }).init();
    const value = await readBatteries(diag, () => stopAfter === undefined || calls.length < stopAfter);
    assert.strictEqual(diag.listenerCount('frame'), 0);
    return { value, calls };
}

async function run() {
    const result = await snapshot(records);
    assert.deepStrictEqual(result.value, normal);
    assert.deepStrictEqual(result.calls, [
        ['sendTasuRequest', 0x12, 0x22, '40c6'],
        ['sendTasuRequest', 0x12, 0x22, '40ad'],
        ['sendTasuRequest', 0x2e, 0x22, 'da57']
    ]);

    const opposite = await snapshot([
        '6240c6389aff340801', records[1],
        '62da572e6633ec15b515b32cfd0103f003f103f003f203f103f004072e9033ec'
    ]);
    assert.deepStrictEqual(opposite.value.main, { soc: 81, volts: 14.49, amps: -10.2 });
    assert.deepStrictEqual(opposite.value.aux, { soc: null, volts: 13.292, amps: -0.005 });

    const bad = await snapshot(['6240c62e8401480400', records[1].replace('5103', '51ff'), '7f2231']);
    assert.deepStrictEqual(bad.value, { main: unknown, aux: unknown });
    const short = await snapshot([records[0].slice(0, -2), records[1].slice(0, -2), records[2].slice(0, -2)]);
    assert.deepStrictEqual(short.value, { main: unknown, aux: unknown });
    const noSoc = await snapshot(['6240c62e8400000401', '7f2231', records[2].replace('1634', 'ffff')]);
    assert.deepStrictEqual(noSoc.value.main, { soc: null, volts: 11.908, amps: 0 });
    assert.deepStrictEqual(noSoc.value.aux, { soc: null, volts: 14.293, amps: null });

    for (const n of [0, 1, 2, 3]) {
        const stopped = await snapshot(records, n);
        assert.strictEqual(stopped.calls.length, n);
        assert.deepStrictEqual(stopped.value, { main: unknown, aux: unknown });
    }
    assert.strictEqual((await snapshot(records, undefined, false)).calls.length, 0);
    const busy = await snapshot([records[0], records[1]]);
    assert.strictEqual(busy.calls.length, 3);
    assert.deepStrictEqual(busy.value, { main: normal.main, aux: unknown });
    console.log('Dual battery snapshots: live frame decoding, validity, cancellation and no retries passed.');
}

run().catch((e) => { console.error(e); process.exitCode = 1; });
