'use strict';

const assert = require('assert');
const {readLoads} = require('../apps/cluster_light_keeper/power-loads');

// Synthetic D83BX7C0 / BDC_G11 responses; nothing contacts the car.
// Fuel pump 50 W, glow 100 W, fan 15 A, separator 0.63 A, pumps 1/5/7 A.
const dde = '6243fe01f456e387cf4a9d46425604491a05492719493323';
const wipers = '6ab10000300000002ee000000120ffffffff'; // corrected 12 A, not raw 12.288 A
const bdc = '62d0740101500201' + wipers; // 8 A
const none = {coverage:0, loads:[]};
const bytes = hex => Array.from(Buffer.from(hex, 'hex'));

async function sample(replies, volts=12, cancelAt=Infinity, available=true) {
    const calls = [];
    const diag = {
        available,
        async physical(ecu, sid, identifiers, ms, accept, options) {
            calls.push([ecu, sid, Buffer.from(identifiers).toString('hex'), options.maxRetries,
                accept(bytes('6240c62e8401480401')), accept(bytes('7f3113'))]);
            const hex = replies[calls.length - 1];
            if (hex === 'refused') throw new Error('transport refused');
            return hex ? bytes(hex) : null;
        }
    };
    const value = await readLoads(diag, () => calls.length < cancelAt, volts);
    for (const [ecu, sid, , retries, wrongDid, wrongService] of calls) {
        assert([0x12,0x40].includes(ecu));
        assert.strictEqual(sid,0x22);
        assert.strictEqual(retries,0);
        assert(!wrongDid && !wrongService);
    }
    return {value, calls:calls.map(([ecu, , request]) => [ecu,request])};
}

async function run() {
    const ranked = await sample([dde,bdc]);
    assert.deepStrictEqual(ranked.calls,[[0x12,'43fe56e34a9d4256491a49274933'],[0x40,'d0746ab1']]);
    assert.deepStrictEqual(ranked.value, {coverage:9, loads:[
        {name:'Cooling fan', watts:180, kind:'Calculated'},
        {name:'Front wipers', watts:144, kind:'Calculated'},
        {name:'Glow system', watts:100, kind:'Measured'},
        {name:'Steering heater', watts:96, kind:'Calculated'},
        {name:'Coolant pump 23', watts:84, kind:'Calculated'}
    ]});
    for (const volts of [null,NaN,0,20]) {
        const direct = await sample([dde.slice(0,18)], volts);
        assert.deepStrictEqual(direct.calls,[[0x12,'43fe56e3']]);
        assert.deepStrictEqual(direct.value,{coverage:2, loads:[
            {name:'Glow system', watts:100, kind:'Measured'},
            {name:'Fuel pump', watts:50, kind:'Measured'}
        ]});
    }

    // A verified zero is useful coverage, never a placeholder 'top consumer'.
    const idle = '6243fe000056e37fff4a9d37425600491a00492700493300';
    const off = '62d07400000002016ab1000001200000000000000120ffffffff';
    assert.deepStrictEqual((await sample([idle,off])).value,{coverage:9, loads:[]});
    const invalid = '6243feffff56e300004a9dff4256ff491aff4927ff4933ff';
    for (const wheel of ['0001500201','0101500200','0101ff0201']) {
        const noBody = '62d074'+wheel+'6ab100000000ffffffff00000000ffffffff';
        assert.deepStrictEqual((await sample([invalid,noBody])).value, none);
    }

    const split = await sample(['7f2231','6243fe01f4','7f2231','7f2231','7f2213','7f2231','62'+wipers]);
    assert.deepStrictEqual(split.calls.slice(1),[[0x12,'43fe'],[0x12,'56e3'],[0x12,'4a9d4256491a49274933'],
        [0x40,'d0746ab1'],[0x40,'d074'],[0x40,'6ab1']]);
    assert.deepStrictEqual(split.value, {coverage:2, loads:[
        {name:'Front wipers', watts:144, kind:'Calculated'},
        {name:'Fuel pump', watts:50, kind:'Measured'}
    ]});
    for (const bad of [null,'refused','7f2221',dde.slice(0,-2),dde+'00',dde.replace('491a','4933')]) {
        const failed = await sample([bad]);
        assert.strictEqual(failed.calls.length,1);
        assert.deepStrictEqual(failed.value,none);
    }
    assert.deepStrictEqual(await sample([],12,0),{value:none,calls:[]});
    assert.deepStrictEqual(await sample([],12,1,false),{value:none,calls:[]});
    for (const stop of [1,2]) {
        const cancel = await sample([dde,bdc],12,stop);
        assert.strictEqual(cancel.calls.length,stop);
        assert.deepStrictEqual(cancel.value,none);
    }
    const interrupted = await sample(['7f2231','6243fe01f4'],12,2);
    assert.strictEqual(interrupted.calls.length,2);
    assert.deepStrictEqual(interrupted.value,none);
    console.log('Power loads: metering, top five, unavailable channels, grouped reads, fallback and cancellation passed.');
}
run().catch(e=>{ console.error(e); process.exitCode = 1; });
