'use strict';
const assert=require('assert');
const fs=require('fs');
const path=require('path');
const {Recorder,play}=require('../kit/runtime/record');
const {Canvas}=require('../kit/runtime/canvas');
const {createMonitor}=require('../apps/cluster_light_keeper/power-monitor');
const {render}=require('../apps/cluster_light_keeper/power-view');
const {readLoads}=require('../apps/cluster_light_keeper/power-loads');
const {readBatteries}=require('../components/cluster-light-keeper-helper/files/batteries');
const {readAux}=require('../apps/cluster_light_keeper/power-aux');

// Saved main / converter replies and synthetic G12 records. All tests are offline.
const replies={
    '12:40c6':'6240c62e8401480401',
    '12:40b5':'6240b5'+'00'.repeat(19)+'610301',
    '12:40ad':'6240ad51034b034a034b0349034c030000000c00170031015f04670031',
    '2e:da57':'62da57393637d5152b163437b601044c044d044a044f044f044d0462391e37b7',
    '40:db2e':'62db2e0499',
    '12:40b6':'6240b6033406680a00010101',
    '2e:e2d8':'62e2d800',
    '2e:da5b':'62da5b01230071',
    '2e:db0c':'62db0c510a78007faa902ee0000007c102'+'41'.repeat(24),
    '12:43fe':'6243fe01f4', '12:56e3':'6256e387cf', '12:4a9d':'624a9d46',
    '12:4256':'62425604', '12:491a':'62491a05', '12:4927':'62492719', '12:4933':'62493323',
    '40:d074':'62d0740101500201', '40:6ab1':'626ab10000300000002ee000000120ffffffff'
};
async function run(){
    let now=0, readTime=0, visible=true, park={}, delay=null;
    const calls=[];
    const diag={async physical(ecu,sid,bytes,timeout,accept,opt){
        const id=ecu.toString(16)+':'+Buffer.from(bytes).toString('hex');
        calls.push({id,sid,opt});
        if(delay) await delay;
        now+=readTime;
        const frame=Array.from(Buffer.from(replies[id] || '7f2231','hex'));
        return accept(frame) ? frame : null;
    }};
    const monitor=createMonitor({diag, readBatteries, readAux, readLoads, redraw(){}, clock:()=>now,
        visible:()=>visible, readPark:async()=>park, readCabin:async()=>['Front blower · 4','Rear blower · 3','Driver heat · 2','Rear window heating','Right rear screen']});
    const sample=()=>monitor.state().sample;
    const step=async(ms=5000)=>{now+=ms;await monitor.poll();};
    function preview(name,index=0) {
        const cv=new Recorder(1600,520);
        cv.own=true;
        cv.clear('#0b0d10');
        render(cv,monitor.state(),index,()=>{},()=>{});
        assert.deepStrictEqual(cv.targets.map(t=>t.key),monitor.state().reason ? ['BATTERIES'] : ['BATTERIES','LOADS']);
        if(!process.argv[2]) return;
        const canvas=new Canvas(cv.w,cv.h);
        play(cv.words(),canvas);
        fs.writeFileSync(path.join(process.argv[2],'battery-'+name+'.png'),canvas.png());
    }
    await step(0);
    assert.strictEqual(sample().rate.minutes,null);
    assert.strictEqual(sample().main.soh,97);
    assert.strictEqual(sample().aux.chargeAh,291);
    assert.strictEqual(sample().loads.length,5);
    assert.strictEqual(sample().seconds,1177);
    const count=calls.length;
    await step(4999);
    assert.strictEqual(count,calls.length);
    await step(1); await step(); await step();
    assert(Math.abs(sample().rate.minutes-60)<1e-6);
    preview('main'); preview('cabin',1);
    // Simulate 15 minutes of consecutive BUM readings. A 2 Ah delta
    // does not establish direction with two whole-Ah counters.
    for(let i=1;i<=180;i++){
        replies['2e:da5b']='62da5b0123'+(113+Math.floor(i/60)).toString(16).padStart(4,'0');
        await step();
        if (i===179) assert.strictEqual(sample().trend,null);
    }
    assert.strictEqual(sample().trend.charging,false);
    assert(sample().trend.low<=4 && sample().trend.high>=19);
    replies['2e:da5b']='62da5b00000001';
    await step();
    assert.strictEqual(sample().trend,null,'a reset is not a sudden charge');
    replies['12:40c6']='6240c6389aff340801';
    replies['2e:e2d8']='62e2d801';
    replies['40:db2e']='62db2efffe';
    await step();
    assert.strictEqual(sample().rate.direction,-1);
    assert.strictEqual(sample().rate.minutes,null);
    assert.strictEqual(sample().seconds,null);
    preview('charge');
    replies['12:40c6']='6240c62e8401480401';
    replies['12:40b6']='6240b6033406680a00010001';
    await step();
    assert.strictEqual(sample().rate.avg,null);
    assert.strictEqual(sample().margin,null);
    replies['12:40b6']='6240b60334fff50a00010101';
    await step();
    assert.strictEqual(sample().rate.minutes,0);
    await step(13000);
    assert.strictEqual(sample().rate.avg,null);
    // Power data is optional: preserve the fresh battery sample while a
    // partial, refused or slow scan clears the last ranking.
    replies['12:40b6']='6240b6033406680a00010101';
    replies['40:db2e']='62db2e0499';
    const allMeters={...replies};
    for (const id of ['12:4a9d','12:4256','12:491a','12:4927','12:4933','40:6ab1']) delete replies[id];
    replies['12:43fe']='6243fe0000';
    replies['12:56e3']='6256e37fff';
    await step();
    assert.strictEqual(sample().coverage,3);
    assert.deepStrictEqual(sample().loads.map(r=>r.name),['Steering heater']);
    preview('partial');
    delete replies['40:d074'];
    await step();
    assert.strictEqual(sample().coverage,2);
    assert.deepStrictEqual(sample().loads,[]);
    preview('idle');
    delete replies['12:43fe'];
    delete replies['12:56e3'];
    await step();
    assert.strictEqual(sample().coverage,0);
    assert.strictEqual(sample().main.soc,81);
    assert.strictEqual(sample().issue,'Refused (NRC 31)');
    preview('unavailable');
    const beforeSlow=calls.length;
    readTime=750;
    await step();
    readTime=0;
    assert(sample() && !monitor.state().reason);
    const slowMeters=calls.slice(beforeSlow+8).map(c=>c.id);
    assert.deepStrictEqual(slowMeters,['12:43fe','12:56e3'],'reserve time for cabin readings');
    Object.assign(replies,allMeters);
    const afterSlow=calls.length;
    await step();
    assert.strictEqual(calls[afterSlow+8].id,'40:d074','start with the first skipped meter');
    assert.strictEqual(sample().coverage,9);
    assert.strictEqual(sample().issue,undefined);
    park={controlParkConsumer:'VORANKUENDIGUNG_ABSCHALTUNG_STANDVERBRAUCHER'};
    const n=calls.length;
    await step(); await step();
    assert.strictEqual(calls.length,n);
    assert.strictEqual(sample(),null);
    assert(monitor.state().reason.includes('pending'));
    preview('warning');
    park={}; monitor.reset();
    let finish;
    delay=new Promise(resolve=>{finish=resolve;});
    const pending=monitor.poll();
    await new Promise(resolve=>setImmediate(resolve));
    await step(5500);
    visible=false; monitor.reset(); finish(); await pending;
    await step();
    assert.strictEqual(calls.length,n+1);
    assert.strictEqual(sample(),null);
    assert(calls.every(c=>c.sid===0x22 && c.opt.maxRetries===0));
    console.log('Power monitor: current direction, reserve, timer, warnings, interruption and serial sampling passed.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
