'use strict';
const assert=require('assert');
const {Recorder}=require('../kit/runtime/record');
const {create,state,pose}=require('../apps/cluster_light_keeper/wheel-motion');
const g12=require('./keeper_home_fixture')['./g12'];
const close=(a,b)=>assert(Math.abs(a-b)<1e-8,a+' vs '+b);

const model=state();
const s={displaySpeed:[{speed:8,direction:1},{speed:4},{speed:6,direction:2},null],front:5,rear:-2};
model.update(s,0);
model.update({...s,front:25,rear:0},50);
model.update({...s,front:25,rear:0},100);
close(model.angle.front,15);
close(model.angle.rear,-1);
close(model.turns[0],.1*8/(3.6*Math.PI*.7119));
close(model.turns[1],model.turns[0]/2);
close(model.turns[2],-.1*6/(3.6*Math.PI*.7104));
close(model.turns[3],0);
const continuous=state();
for(let i=0;i<9;i++)continuous.update({front:3*i,rear:-.5*i},33*i);
assert(continuous.angle.front>12 && continuous.angle.rear<-2,'continuous steering must advance each frame');
continuous.update({front:24,rear:-4},374);
close(continuous.angle.front,24);
close(continuous.angle.rear,-4);
const before=model.turns.slice();
const held={...s,held:{0:true,front:true}};
model.update(held,140);
assert.strictEqual(model.angle.front,null);
close(model.turns[0],before[0]);
assert.notStrictEqual(model.turns[2],before[2]);
model.update(s,160);
close(model.turns[0],before[0]);
close(model.angle.front,5); // no tween from invalid or held values
model.update({...s,displaySpeed:[{speed:16}]},210);
close(model.turns[0]-before[0],.05*12/(3.6*Math.PI*.7119)); // trapezoidal speed transition
const paused=model.turns.slice();
model.update(s,1500);
model.update(s,1400);
assert.deepStrictEqual(model.turns,paused); // no hidden-tab catch-up or reverse clock jump
assert(pose('040',0,19).scale<1 && pose('320',0,19).scale>1);
assert(pose('140',1,3).scale>1 && pose('140',1,-3).scale<1);
assert(pose('090',0,19).dx>0 && pose('090',1,-3).dx<0);

function record(paint){
    const c=new Recorder(1600,520);
    const lines=[],draw=c.line.bind(c);
    c.line=(...args)=>{if(args[5]==='#276295')lines.push(args);return draw(...args);};
    paint(c);
    return {brakes:lines,words:Array.from(c.words())};
}
const rim=m=>record(cv=>m.draw(cv,'090',5,-146,.45));
const map=state(),vehicle={speed:[{speed:9},{speed:9},{speed:9},{speed:9}],front:8,rear:-2};
const software=state();
software.update(vehicle,0);software.update(vehicle,262);
close(software.turns[0],.262*9/(3.6*Math.PI*.7119));
map.update(vehicle,0);
const a=rim(map);
map.update(vehicle,35);
const b=rim(map);
assert.strictEqual(b.brakes.length,2);
assert.deepStrictEqual(a.brakes,b.brakes,'blue calipers stay with the chassis');
assert.notDeepStrictEqual(a.words,b.words,'the spoke geometry must rotate');
assert(b.words.length<2200,'bounded primitive budget');
for(const view of ['map','wheels','dampers']){
    const screenshot=record(cv=>assert(g12.vehicle(cv,view,map),view+' art must exist'));
    assert.strictEqual(screenshot.brakes.length,2,view);
}

// Exercise the real renderer, including both camera views and the four
// steering glyphs. At road speed every repeating detail is below display
// resolution: a phase change must not strobe or appear to spin backwards.
function frame(speed,dt,fullPage=false){
    const m=state(),snapshot={...vehicle,speed:Array(4).fill({speed}),result:{reason:'Sampling',value:null}};
    m.update(snapshot,0);m.update(snapshot,dt);
    const render=()=>record(cv=>{
        if(fullPage)require('../apps/cluster_light_keeper/wheel-page').render(
            cv,g12.tour,0,()=>{},()=>{},snapshot,m.angle,m);
        else g12.vehicle(cv,'map',m);
    });
    const first=render(),turn=m.turns[0],dirty=m.update(snapshot,2*dt),last=render();
    assert.notStrictEqual(turn,m.turns[0],'phase remains accurate through a blurred interval');
    assert.deepStrictEqual(first.brakes,last.brakes);
    return {first,last,dirty};
}
for(const full of [false,true]){
    const slow=frame(2,34,full),fast=frame(85,34,full);
    assert.notDeepStrictEqual(slow.first.words,slow.last.words,'walking pace shows individual spokes');
    assert.deepStrictEqual(fast.first.words,fast.last.words,'no shutter alias at speed');
    assert(!fast.dirty && slow.dirty,'fully blurred phase alone needs no redraw');
}
const fallback=frame(9,256);
assert.deepStrictEqual(fallback.first.words,fallback.last.words,'software cadence also filters unresolved spokes');
const stop=state(),parked={speed:Array(4).fill({speed:0})},straight={speed:vehicle.speed};
stop.update(straight,0);stop.update(straight,33);
stop.update(parked,66);stop.update(parked,198);
const rest=rim(stop),phase=stop.turns.slice();
assert.strictEqual(rest.brakes.length,2,'stopping does not swap back to the original photograph');
stop.update(straight,236);
assert.deepStrictEqual(stop.turns,phase,'resume from parked phase');
assert.deepStrictEqual(rim(stop).brakes,rest.brakes);

async function passive(){
    let now=0,dirties=0,stops=0;
    const handlers={},links=[];
    const home=create({signals:{async watch(iface,instance,fields){
        assert.strictEqual(instance,'1');
        links.push(iface);
        Object.assign(handlers,fields);
        return {shutdown(){stops++;}};
    }}},()=>dirties++,()=>now);
    const settle=()=>new Promise(resolve=>setImmediate(resolve));
    const feed=(value,q=1)=>{
        const word=32767+value*64;
        handlers.ActualValueRPMWheel({actualValueRPMWheelFLH:(word&255)*256+(word>>8),
            qualifierActualValueRPMWheelFLH:q});
    };
    home.tick(true);await settle();
    assert.deepStrictEqual(Object.keys(handlers).sort(),
        ['ActualValueRPMWheel','SteeringAngleFrontAxleEffective','statusCarSpeed2']);
    feed(15);now=40;home.tick(true);
    assert.deepStrictEqual(rim(home).words,[],'no centre-speed corroboration');
    handlers.statusCarSpeed2({speedVehicleCentreOfGravity:75*64});
    now=80;home.tick(true);
    assert.deepStrictEqual(rim(home).words,[],'centre/actual disagreement');
    handlers.statusCarSpeed2({speedVehicleCentreOfGravity:15*64});
    feed(15,8);now=120;home.tick(true);
    assert.deepStrictEqual(rim(home).words,[],'invalid qualifier');
    feed(15);now=160;home.tick(true);
    const frame=rim(home);
    assert.strictEqual(frame.brakes.length,1,'no synthetic reading for missing wheel');
    now=200;home.tick(true);
    assert.notDeepStrictEqual(frame.words,rim(home).words);
    now=540;home.tick(true);
    const stale=rim(home),count=dirties;
    now=600;home.tick(true);
    assert.deepStrictEqual(rim(home),stale,'no animation from expired data');
    assert.strictEqual(dirties,count,'idle artwork should not schedule another frame');
    assert.strictEqual(links.length,3,'no resubscribe per frame');
    home.tick(false);await settle();
    assert.strictEqual(stops,3);
    feed(9);assert.deepStrictEqual(rim(home).words,[],'late callback after blur');
    home.tick(true);await Promise.resolve();home.stop();await settle();
    assert.strictEqual(stops,6,'late watcher setup should close once');
    console.log('Wheel motion: native speed, independent steering, braking hardware, G12 registration, freshness and focus teardown passed.');
}
passive().catch(e=>{console.error(e);process.exitCode=1;});
