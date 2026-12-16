'use strict';

const assert = require('assert');
const {readLoads} = require('../apps/cluster_light_keeper/power-loads');
const {Diag} = require('../kit/runtime/diag');

// Replay through the real TASU response filter, without contacting the car.
// An unsupported channel must not discard a sibling or block the other ECU.
const sampleData = {
    '43fe':'6243fe01f4', '56e3':'6256e387cf', '4a9d':'624a9d46', '4256':'62425604',
    '491a':'62491a05', '4927':'62492719', '4933':'62493323',
    'd074':'62d0740101500201', '6ab1':'626ab10000300000002ee000000120ffffffff'
};
const none = {coverage:0, loads:[]};
async function sample(data, volts=12, cancelAt=Infinity, budget=Infinity) {
    const calls = [], errors = [];
    const diag = new Diag({
        async call(proxy,method,request) {
            const id = request.udsData.toString('hex');
            const ecu = request.targetAddress;
            calls.push([ecu,id,request.serviceID]);
            const hex = data[id] || '7f2231';
            if (hex === 'refused') throw Error('Transport refused');
            if (hex === 'busy') return 'APP_REQUEST_TEMPORARILY_NOT_ACCEPTED';
            if (hex === 'timeout') return 'NO_ERROR';
            const send = msg => diag._onResponse({udsResponse:Buffer.concat([
                Buffer.from([0,0,0,0,0,0,ecu,0,0]), Buffer.from(msg,'hex')
            ])});
            // Another app's unrelated reply must not satisfy this request.
            send('6240c62e8401480401');
            send(hex);
            return 'NO_ERROR';
        }
    }, {info(){},warn(e){errors.push(e);}});
    diag.available = diag.quiet = true;
    diag.p = {};
    const value = await readLoads(diag,()=>calls.length<cancelAt,volts,()=>calls.length<budget);
    assert.deepStrictEqual(errors,[]);
    const ids = calls.map(c=>c[1]);
    assert.strictEqual(ids.length,new Set(ids).size,'never retry a meter within a sample');
    for (const [ecu,id,sid] of calls) {
        assert(id in sampleData && id.length===4 && sid===0x22);
        assert.strictEqual(ecu,['d074','6ab1'].includes(id)?0x40:0x12);
    }
    return {value,ids};
}

async function run() {
    const ranked = await sample(sampleData);
    assert.deepStrictEqual(ranked.value, {coverage:9, loads:[
        {name:'Cooling fan', watts:180, kind:'Calculated'},
        {name:'Front wipers', watts:144, kind:'Calculated'},
        {name:'Glow system', watts:100, kind:'Measured'},
        {name:'Steering heater', watts:96, kind:'Calculated'},
        {name:'Coolant pump 23', watts:84, kind:'Calculated'}
    ]});
    for (const volts of [null,NaN,0,20]) {
        const direct = await sample(sampleData,volts);
        assert.deepStrictEqual(direct.ids,['43fe','56e3']);
        assert.deepStrictEqual(direct.value,{coverage:2, loads:[
            {name:'Glow system', watts:100, kind:'Measured'},
            {name:'Fuel pump', watts:50, kind:'Measured'}
        ]});
    }

    // Archived individual G12 pump and glow replies. Unsupported meters
    // are not zeros and neither of these two zeros belongs in the ranking.
    const idle = {'43fe':'6243fe0000','56e3':'6256e37fff'};
    assert.deepStrictEqual((await sample(idle)).value, {coverage:2, loads:[]});
    const off = {...idle,'4a9d':'624a9d37','4256':'62425600','491a':'62491a00','4927':'62492700',
        '4933':'62493300','d074':'62d0740000000201','6ab1':'626ab1000001200000000000000120ffffffff'};
    assert.deepStrictEqual((await sample(off)).value,{coverage:9, loads:[]});
    const bad = {'43fe':'6243feffff','56e3':'6256e30000','4a9d':'624a9dff','4256':'624256ff',
        '491a':'62491aff','4927':'624927ff','4933':'624933ff','6ab1':'626ab100000000ffffffff00000000ffffffff'};
    for (const wheel of ['0001500201','0101500200','0101ff0201']) {
        assert.strictEqual((await sample({...bad,d074:'62d074'+wheel})).value.coverage,0);
    }
    for (const fail of ['7f2231','7f2221','timeout','refused','6243fe01','6243fe01f400','6243fe01f456e387cf']) {
        const {value} = await sample({'43fe':fail,d074:sampleData.d074});
        assert.deepStrictEqual(value,{coverage:1,loads:[{name:'Steering heater', watts:96, kind:'Calculated'}]});
    }
    assert.strictEqual((await sample({})).value.issue,'Refused (NRC 31)');
    const link = await sample({'43fe':'busy'});
    assert.strictEqual(link.value.issue,'Link busy');
    assert.strictEqual(link.ids.length,1);
    const limited=await sample(sampleData,12,Infinity,2);
    assert.deepStrictEqual(limited.ids,['43fe','56e3']);
    assert.strictEqual(limited.value.coverage,2);
    for(const n of [0,1,2,7]) assert.deepStrictEqual((await sample(sampleData,12,n)).value,none);
    console.log('Load meters: real TASU filter, partial support, idle, timeout, cancellation and five highest watts passed.');
}
run().catch(e=>{console.error(e);process.exitCode = 1;});
