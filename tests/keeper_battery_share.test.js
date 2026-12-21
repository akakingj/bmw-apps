'use strict';
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const {Recorder} = require('../kit/runtime/record');
const {createMonitor} = require('../apps/cluster_light_keeper/power-monitor');
const {render} = require('../apps/cluster_light_keeper/power-view');
const cards = require('../components/cluster-light-keeper-helper/files/cluster-cards');
const share = require('../components/cluster-light-keeper-helper/files/battery-share');

async function run(file) {
    let now = 10000, rpm, reads = 0, independent = 0, amps = -5.45, miss = false;
    const clock = () => now;
    const monitor = createMonitor({
        clock, visible:()=>true, redraw(){}, readPark:async()=>({}), diag:{physical:async()=>null},
        publish:(state,t)=>share.publish(state,t,file),
        readBatteries:async()=>{
            reads++;
            if (miss) throw Error('No response');
            return {main:{soc:87,volts:13.30,amps},aux:{volts:14.29,amps:1.33}};
        }, readCabin:async()=>({}), readAux:async()=>({})
    });
    const cluster = cards.create({clock, settings:()=>({enabled:true,health:true}),
        shared:t=>share.read(t,file),
        health:async()=>{independent++;return {main:{amps:-9}};}
    });
    cluster.signals({watch(i,id,fields){rpm=fields.statusEngineSpeed2;}})
        .watch('de.bmw.infotainment.vehicle.CDS','1',{statusEngineSpeed2(){}});
    function labels(draw) {
        const cv = new Recorder(1600,520), out = {};
        cv.text=(text,x,y,size,color)=>{out[text]=color;};
        draw(cv);
        return out;
    }
    function card() {
        rpm({actualValueRPMEngineCrankshaft:3200});
        return labels(cluster.widget('keeperHealth',{available:true},()=>true).data.keeperDraw);
    }
    function match(flow, value, color) {
        const hud = card(), center = labels(cv=>render(cv,monitor.state(),()=>{}));
        for (const view of [hud,center]) {
            for (const v of ['87%','13.30 V','14.29 V','+1.33 A',flow,value]) assert(v in view,v);
            if (color) for (const v of [flow,value]) assert.strictEqual(view[v],color);
        }
    }
    assert.strictEqual(share.publish(null,now,file),false); // app cannot create slot
    fs.writeFileSync(file,'');
    const first = monitor.poll();
    assert('Waiting for monitor' in card());
    await first;
    async function advance(ms) {
        for(let i=0;i<ms;i+=250) {now+=250;await monitor.poll();card();}
    }
    await advance(4750);
    match('Charging','5.45 A','#8fd9ac');
    assert.strictEqual(reads,1);
    amps=5.45;
    await advance(250);
    match('Discharging','5.45 A','#ffbc68');
    amps=-0.05;
    await advance(5000);
    match('Balanced','0.05 A');
    miss=true;
    await advance(5000);
    assert('12 V - LAST READING' in card());
    assert.strictEqual(independent,0);
    assert.strictEqual(reads,4);
    now+=4000;card();
    assert.strictEqual(independent,1); // no more heartbeat
    await Promise.resolve();
    now+=4999;card();
    assert.strictEqual(independent,1);
    now++;card();
    assert.strictEqual(independent,2);
    miss=false;
    await monitor.poll();
    now+=300;match('Balanced','0.05 A');
    monitor.reset();
    assert.strictEqual(share.read(now,file),null);
    fs.writeFileSync(file,'incomplete');
    assert.strictEqual(share.read(now,file),null);
    console.log('Shared display: matching samples, signs, colors, retry, expiry and standalone cadence passed');
}
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'keeper-test-'));
const file=path.join(dir,'sample');
run(file).catch(e=>{console.error(e);process.exitCode=1;}).then(()=>{
    if(fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
});
