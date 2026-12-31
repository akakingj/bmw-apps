'use strict';
const assert=require('assert');
const fs=require('fs');
const path=require('path');
const {Recorder,play}=require('../kit/runtime/record');
const {Canvas}=require('../kit/runtime/canvas');
const {createMonitor}=require('../apps/cluster_light_keeper/power-monitor');
const {render}=require('../apps/cluster_light_keeper/power-view');
const vehicle=require('./keeper_home_fixture')['./g12'].vehicle;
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
    '40:d074':'62d0740000000101',
    '40:d542':'62d542'+'00'.repeat(29)+'fdfdfd'
};
async function run(){
    let now=0, readTime=0, visible=true, park={}, delay=null;
    let refused=null;
    const calls=[], messages=[];
    const log={info:msg=>messages.push(msg),warn:msg=>messages.push(msg)};
    let cabin={climate:false,seats:false,screens:false};
    const diag={async physical(ecu,sid,bytes,timeout,accept,opt){
        const id=ecu.toString(16)+':'+Buffer.from(bytes).toString('hex');
        calls.push({id,sid,opt});
        if(delay) await delay;
        now+=readTime;
        if(id===refused) throw Error('transport refused: BUSY');
        const frame=Array.from(Buffer.from(replies[id] || '7f2231','hex'));
        return accept(frame) ? frame : null;
    }};
    const monitor=createMonitor({diag, log, readBatteries, readAux, redraw(){}, clock:()=>now,
        visible:()=>visible, readPark:async()=>park, readCabin:async()=>cabin});
    const sample=()=>monitor.state().sample;
    const step=async(ms=5000)=>{now+=ms;await monitor.poll();};
    function displayed() {
        const cv=new Recorder(1600,520),labels=[];
        cv.text=label=>labels.push(label);
        for(let tab=0;tab<=3;tab++) render(cv,monitor.state(),()=>{},tab,()=>{});
        return labels;
    }
    function preview(name) {
        const pages=['map','main','aux','loads'];
        let current=0;
        const back=()=>{current=0;};
        const pick=i=>{current=i;};
        const draw=()=>{
            const cv=new Recorder(1600,520);
            cv.own=true;
            cv.clear('#0b0d10');
            render(cv,monitor.state(),back,current,pick,vehicle);
            if(process.argv[2]){
                const canvas=new Canvas(cv.w,cv.h);
                play(cv.words(),canvas);
                fs.writeFileSync(path.join(process.argv[2],'battery-'+name+'-'+pages[current]+'.png'),canvas.png());
            }
            return cv;
        };
        const map=draw();
        if(!sample()) return assert.deepStrictEqual(map.targets.map(t=>t.key),['BATTERIES']);
        for(const [key,expected] of [['BAT:main',1],['BAT:aux',2],['BAT:details',1],['BAT:loads',3]]){
            map.targets.find(t=>t.key===key).run();
            assert.strictEqual(current,expected,key);
            const detail=draw();
            detail.targets.find(t=>t.key==='BAT:home').run();
            assert.strictEqual(current,0);
        }
    }
    await step(0);
    assert.strictEqual(sample().rate.minutes,null);
    assert.strictEqual(sample().main.soh,97);
    assert.strictEqual(sample().aux.chargeAh,291);
    assert.deepStrictEqual(sample().cabin,{climate:false,seats:false,wheel:false,lights:false,screens:false});
    assert.strictEqual(sample().seconds,1177);
    const count=calls.length;
    await step(4999);
    assert.strictEqual(count,calls.length);
    await step(1); await step(); await step();
    assert(Math.abs(sample().rate.minutes-60)<1e-6);
    preview('main');
    let labels=displayed();
    for(const text of ['Discharging','16.40 A','Power out','1 h','Accessory timer','All off','In since reset','Out since reset'])
        assert(labels.includes(text),text);
    assert(!labels.includes('Battery current'),'converter current is not the auxiliary battery current');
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
    cabin={climate:true,seats:false,screens:true};
    replies['40:d542']='62d54200000001'+'00'.repeat(28);
    replies['2e:e2d8']='62e2d801';
    replies['40:db2e']='62db2efffe';
    await step();
    assert.strictEqual(sample().rate.direction,-1);
    assert.strictEqual(sample().rate.minutes,null);
    assert.strictEqual(sample().seconds,null);
    preview('charge');
    labels=displayed();
    for(const text of ['Charging','10.20 A','Power in','Not draining','3 on','Battery current'])
        assert(labels.includes(text),text);
    assert(!labels.includes('Accessory timer'),'unknown timer must not appear as a countdown');
    replies['12:40c6']='6240c62e8401480401';
    replies['12:40b6']='6240b6033406680a00010001';
    await step();
    assert.strictEqual(sample().rate.avg,null);
    assert.strictEqual(sample().margin,null);
    replies['12:40b6']='6240b60334fff50a00010101';
    await step();
    assert.strictEqual(sample().rate.minutes,0);
    assert(displayed().includes('0.11 Ah below start reserve'));
    await step(13000);
    assert.strictEqual(sample().rate.avg,null);
    replies['12:40b6']='6240b6033406680a00010101';
    delete replies['40:d542'];
    replies['40:d074']='62d0740101500201';
    cabin={climate:null,seats:true,screens:false};
    await step();
    assert.deepStrictEqual(sample().cabin,{climate:null,seats:true,screens:false,wheel:true,lights:null});
    assert.strictEqual(sample().main.soc,81);
    preview('partial');
    readTime=870;
    await step();
    readTime=0;
    assert(sample() && !monitor.state().reason);
    assert.strictEqual(sample().cabin.lights,null);
    // A busy first request must not blank the whole page, advance an old
    // countdown or present old currents as fresh. Repeat every two minutes.
    replies['40:db2e']='62db2e0499';
    for (let cycle=0;cycle<6;cycle++) {
        for(let i=0;i<24;i++) await step();
        const prior=sample(), before=calls.length;
        refused='12:40c6';
        await step();
        assert.strictEqual(calls.length,before+1);
        assert.strictEqual(sample(),prior);
        assert(monitor.state().historical && monitor.state().retry===2);
        labels=displayed();
        assert(labels.includes('Last reading 5 s ago') && labels.includes('Vehicle diagnostics busy'));
        assert(labels.includes('Last known status') && !labels.includes('Accessory timer'));
        assert(!labels.includes('Estimated time to start reserve'));
        if(!cycle) preview('interrupted');
        await step(1999);
        assert.strictEqual(calls.length,before+1);
        refused=null;
        await step(1);
        assert.strictEqual(sample().at,prior.at+7000);
        assert(!monitor.state().historical && !monitor.state().retry);
        assert(displayed().includes('Accessory timer'));
    }
    assert(messages.some(msg=>/40c6/i.test(msg) && /busy/i.test(msg)), 'log the failed read and its cause');
    // Longer failures expire the snapshot and retain the capped backoff.
    const last=sample();
    refused='12:40c6';
    await step();
    for (const seconds of [2,10,20,30,30]) {
        const failed=monitor.state(), before=calls.length;
        assert.strictEqual(failed.sample,now-last.at<30000 ? last : null);
        assert.strictEqual(failed.reason,'');
        assert.strictEqual(failed.retry,seconds);
        if(seconds===30) preview('retry');
        await step(seconds*1000-1);
        assert.strictEqual(calls.length,before,'no early retry');
        assert(monitor.state().retry>0);
        if(now-last.at>=30000) assert(!sample() && displayed().includes('Waiting for the car'));
        await step(1);
        assert.strictEqual(calls.length,before+1,'one request at each retry deadline');
    }
    refused=null;
    await step(30000);
    assert.strictEqual(sample().main.soc,81);
    assert(!monitor.state().retry);
    assert(messages.some(msg=>/recovered/i.test(msg)));
    refused='12:40b5';
    await step();
    assert.strictEqual(sample().main.soh,null,'do not reuse old health');
    assert.strictEqual(sample().main.soc,81,'a failed health read must not discard the battery sample');
    refused='12:40c6';
    await step();
    assert.strictEqual(monitor.state().retry,2,'successful reads reset the delay');
    assert(monitor.state().historical);
    visible=false; monitor.reset();
    const hidden=calls.length;
    refused=null;
    await step(60000);
    assert.strictEqual(calls.length,hidden);
    assert.strictEqual(sample(),null);
    assert(!monitor.state().retry);
    visible=true;
    await step(0);
    assert(sample());
    // This car returns 0x31 for its unsupported timer while supplying battery data.
    replies['40:db2e']='7f2231';
    await step();
    assert(sample().main.soc===81 && sample().seconds===null);
    labels=displayed();
    assert(labels.includes('At least 2 on') && !labels.includes('All off'));
    assert(!labels.includes('Accessory timer'));
    assert(messages.some(msg=>/db2e NRC 0x31/i.test(msg)));
    const logCount=messages.length;
    await step();
    assert.strictEqual(messages.length,logCount,'suppress repeated unsupported timer responses');
    // Slow or failing optional cabin reads must not lose the battery data.
    const late=createMonitor({diag,log,readBatteries,readAux,redraw(){},clock:()=>now,
        visible:()=>visible,readPark:async()=>park,readCabin:async()=>{
            now+=9050;
            throw Error('Read timed out');
        }});
    await late.poll();
    assert.strictEqual(late.state().sample.main.soc,81);
    assert(!late.state().retry && late.state().sample.cabin.seats==null);
    // An explicit BMW stop must stay latched even after the signal clears.
    refused='12:40c6';
    await step();
    assert(monitor.state().historical);
    refused=null;
    replies['40:db2e']='62db2e0000';
    await step();
    assert.strictEqual(sample(),null);
    assert.strictEqual(monitor.state().reason,'Accessory power is off');
    const stopped=calls.length;
    replies['40:db2e']='62db2e0499';
    await step(60000);
    assert.strictEqual(calls.length,stopped);
    monitor.reset();
    park={controlParkConsumer:'VORANKUENDIGUNG_ABSCHALTUNG_STANDVERBRAUCHER'};
    const n=calls.length;
    await step();
    park={};
    await step(60000);
    assert.strictEqual(calls.length,n);
    assert.strictEqual(sample(),null);
    assert(monitor.state().reason.includes('pending'));
    preview('warning');
    monitor.reset();
    let finish;
    delay=new Promise(resolve=>{finish=resolve;});
    const pending=monitor.poll();
    await new Promise(resolve=>setImmediate(resolve));
    const anotherTick=step(5500);
    await new Promise(resolve=>setImmediate(resolve));
    assert.strictEqual(calls.length,n+1,'a second tick must not overlap a pending read');
    visible=false; monitor.reset(); finish();
    await Promise.all([pending,anotherTick]);
    await step();
    assert.strictEqual(calls.length,n+1);
    assert.strictEqual(sample(),null);
    assert(calls.every(c=>c.sid===0x22 && c.opt.maxRetries===0));
    console.log('Power monitor: battery readings, recovery, logging, warnings, interruption and serial sampling passed.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
