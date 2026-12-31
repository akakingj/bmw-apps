'use strict';
const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const {bench}=require('./vehicle_power_down.test');
const code=fs.readFileSync(require.resolve('../apps/cluster_light_keeper/restart-parked'),'utf8');

async function fixture(s={}) {
    let active=true, t=0, motion, reads=0, closes=0, expire;
    const b=await bench(Object.assign({},s,{onCall({key}){
        if (key==='18:da2e') {
            if (s.leave) active=false;
            if (s.motion) {motion({speedVehicleCentreOfGravity:1});motion({speedVehicleCentreOfGravity:0});}
            if (s.slow) t+=2200;
        }
    }}));
    const shut=()=>{closes++;};
    const signals=Object.assign({},b.signals,{
        async proxy(){return {shutdown:shut};},
        async watch(iface,instance,handlers) {
            assert.strictEqual(iface,'de.bmw.infotainment.vehicle.Vehicle2');
            motion=handlers.statusCarSpeed2;
            if (s.hold) await s.hold;
            return {available:true,shutdown:shut,proxy:{
                async getValue(name) {
                    assert.strictEqual(name,'statusCarSpeed2');
                    if (s.unavailable) throw Error('provider lost');
                    return {speedVehicleCentreOfGravity:s.values?s.values[reads++]:0};
                }
            }};
        }
    });
    const mod={exports:{}};
    vm.runInNewContext(code,{module:mod,require(k){
        assert.strictEqual(k,'./kit/diag'); return require('../kit/runtime/diag');
    },setTimeout(fn,ms){
        if(ms===4500) expire=fn;
        return setTimeout(fn,ms);
    },clearTimeout});
    const verify=mod.exports.create({signals,log:{info(){},warn(){}}},()=>t);
    return {check:()=>verify(()=>active),leave:()=>{active=false;},at:n=>{t=n;},calls:b.calls,
        closes:()=>closes,expire:()=>expire()};
}
async function run(){
    const b=await fixture();
    const first=await b.check();
    assert(first.ok && first.valid());
    assert.deepStrictEqual(b.calls,[[0x22,'18:da2e'],[0x22,'12:473a']]);
    assert.strictEqual(b.closes(),2);
    const second=await b.check();
    assert(!first.valid() && second.valid());
    b.at(350);
    assert(!second.valid());
    const third=await b.check();
    b.leave();
    assert(!third.valid());
    assert(!(await b.check()).ok);
    assert.strictEqual(b.calls.length,6);

    for (const opts of [{values:[1,0]},{values:[0,1]},{values:[null,0]},{values:[0,'0']},
        {values:[65535,0]},{unavailable:true},{leave:true},{motion:true},{slow:true},
        {'18:da2e':[0x62,0xDA,0x2E,0,1]},{'18:da2e':[0x62,0xDA,0x2E,1,0]},
        {'12:473a':[0x62,0x47,0x3A,0,1]},{'12:473a':[0x62,0x47,0x3A,0,0,0]},
        {'18:da2e':[0x7F,0x22,0x22]},{'12:473a':[0x62,0x47,0x3A,255,255]}]) {
        const x=await fixture(opts);
        const result=await x.check();
        assert(!result.ok && !result.valid(),JSON.stringify(opts));
        assert(x.calls.length<=2 && x.calls.every(([sid])=>sid===0x22));
        if (opts.motion || opts.leave || opts.slow) assert.strictEqual(x.calls.length,1);
        if (opts.values && opts.values[0]!==0) assert.strictEqual(x.calls.length,0);
    }

    let release;
    const slow=await fixture({hold:new Promise(resolve=>{release=resolve;})});
    const attempt=slow.check();
    assert(!(await slow.check()).ok);
    slow.expire();
    assert(!(await attempt).ok);
    release();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepStrictEqual(slow.calls,[]);
    assert.strictEqual(slow.closes(),1);
    console.log('Restart: corroborated Park and standstill, cancellation, timeout, malformed replies, expiry and read-only checks passed.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
