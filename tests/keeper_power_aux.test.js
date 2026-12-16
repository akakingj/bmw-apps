'use strict';

const assert = require('assert');
const { Diag } = require('../kit/runtime/diag');
const { readAux } = require('../apps/cluster_light_keeper/power-aux');

// Synthetic PCU_G11 frames from the E2D8, DA5B and DB0C result tables.
const none = { type: null, soc: null, volts: null, amps: null, soh: null, chargeAh: null, dischargeAh: null };
const bum = '62e2d800', lto = '62e2d801';
const counters = '62da5b01230071';
const live = '62db0c' + '510a78007faa902ee0000007c102' + '41'.repeat(24);

async function sample(frames, stopAfter = Infinity, available = true) {
    let receive;
    const calls = [];
    const diag = await new Diag({
        proxy: async () => ({}),
        on: async (_, name, fn) => { receive = fn; },
        onAvailable: async (_, fn) => fn(available),
        call: async (_, method, req) => {
            calls.push([method, req.targetAddress, req.serviceID, req.udsData.toString('hex')]);
            const reply = frames[calls.length - 1];
            if (!reply) return 'APP_REQUEST_TEMPORARILY_NOT_ACCEPTED';
            const emit = (ecu, hex) => {
                const header = Buffer.alloc(9);
                header[6] = ecu;
                receive({ udsResponse: Buffer.concat([header, Buffer.from(hex, 'hex')]) });
            };
            emit(0x12, bum); // shared response stream, another ECU
            emit(0x2e, '62da570000'); // same ECU, different record
            emit(0x2e, reply);
            return 'NO_ERROR';
        }
    }, {info() {}, warn() {}}).init();
    const result = await readAux(diag, () => calls.length < stopAfter);
    assert.strictEqual(diag.listenerCount('frame'), 0);
    assert.deepStrictEqual(calls, ['e2d8', frames[0] === lto ? 'db0c' : 'da5b']
        .slice(0, calls.length).map(did => ['sendTasuRequest', 0x2e, 0x22, did]));
    return { result, calls };
}

async function run() {
    const typeOnly = type => ({...none, type});
    const es2 = await sample([bum, counters]);
    assert.deepStrictEqual(es2.result, {...none, type:'BUM', chargeAh:291, dischargeAh:113});
    assert.deepStrictEqual((await sample([bum, '62da5bffff0000'])).result,
        {...none, type:'BUM', dischargeAh:0});
    assert.deepStrictEqual((await sample([lto, live])).result,
        {...none, type:'LTO', soc:81, volts:13.4, amps:-4.25, soh:96.5});
    assert.strictEqual((await sample([lto, live.replace('7faa','803f')])).result.amps, 3.2);
    const invalid = live.replace('51','ff').replace('7faa','ffff').replace('c102','ff02');
    assert.deepStrictEqual((await sample([lto, invalid])).result, {...none, type:'LTO', volts:13.4});
    for (const bad of [live.slice(0,-2), live.replace('0a78','0000'), live.replace('7800','78ff'), '7f2231', null]) {
        assert.deepStrictEqual((await sample([lto, bad])).result, typeOnly('LTO'));
    }
    assert.deepStrictEqual((await sample([bum, counters.slice(0,-2)])).result, typeOnly('BUM'));
    for (const variant of ['62e2d802','62e2d8','7f2231',null]) {
        const stopped = await sample([variant]);
        assert.strictEqual(stopped.calls.length, 1);
        assert.deepStrictEqual(stopped.result, none);
    }
    for (const n of [0,1,2]) {
        const stopped = await sample([lto, live], n);
        assert.strictEqual(stopped.calls.length, n);
        assert.deepStrictEqual(stopped.result, none);
    }
    assert.deepStrictEqual((await sample([bum, counters], 2)).result, none);
    assert.strictEqual((await sample([bum], Infinity, false)).calls.length, 0);
    console.log('Auxiliary battery: PCU variants, signed LTO, ES2 counters, invalid replies and cancellation passed.');
}

run().catch(e => { console.error(e); process.exitCode = 1; });
