'use strict';
const assert=require('assert');
const {reads,feeds}=require('../apps/cluster_light_keeper/wheel-data');
const estimate=require('../apps/cluster_light_keeper/wheel-estimate');
const speed=[0,1,2,3].map(()=>({speed:100,direction:1}));
const straight={speed,ticks:[5000,5000,5000,5000],front:0,rear:0,yaw:0,acc:0,lateral:0,pedal:0};
const stationary={speed:speed.map(()=>({speed:0,direction:0})),ticks:[0,0,0,0]};
function simulate(patch,zero=true){
    const e=estimate.create();
    if(zero)e.add(stationary,0);
    for(let i=1;i<=150;i++)e.add({...straight,...patch},400*i);
    return e;
}
assert(Math.abs(estimate.nominal+.2107)<.001);
assert.strictEqual(simulate({}).result(60000).value,0);
assert.strictEqual(simulate({},false).result(60000).value,null);
// Give the DSC opposite axle bias: only rotation may decide the sign.
const biased=speed.map((w,i)=>({...w,speed:i<2?67.3:67}));
const ratio=simulate({speed:biased,ticks:[500,500,501,501].map(n=>n*2*Math.PI/60*64)}).result(60000);
assert.strictEqual(ratio.value.toFixed(2),'-0.20');
assert.strictEqual(simulate({speed:biased,ticks:null}).result(60000).value,null);
assert.strictEqual(simulate({speed:biased,ticks:Array(4).fill(3351)}).result(60000).value,0);
const interrupted=estimate.create();
interrupted.add(stationary,0);
for(let i=1;i<=40;i++){
    if(i%5===0)interrupted.reject(estimate.interruption('rear',-.7));
    interrupted.add(straight,i*400);
}
assert.strictEqual(interrupted.result(16000).n,0);
const larger=simulate({ticks:[5050,5050,5000,5000]}).result(60000);
assert(larger.advice && Math.abs(larger.value-1)<.001);
const smaller=simulate({ticks:[4990,4989,5000,5000]});
assert(Math.abs(smaller.result(60000).value+.21)<.001 && !smaller.result(60000).advice);
assert(simulate({}).result(62000).reason.includes('fresh'));
assert.strictEqual(simulate({}).result(250000).value,null);
for(const patch of [{front:2},{rear:-1},{yaw:1},{acc:1},{lateral:1},{pedal:2},{pedal:1},{pedal:null},{ticks:[500,500,500,500]},
    {ticks:[5000,5026,5000,5000]},{ticks:[5300,5300,5000,5000]},{rear:null},
    {speed:[...speed.slice(0,3),null]},{ticks:null},{yaw:null},{speed:stationary.speed}]){
    assert.strictEqual(simulate(patch).result(60000).n,0,JSON.stringify(patch));
}
let clock=0;
const data={},stamps={},signals=Object.assign({},...Object.values(feeds((k,v,t)=>{data[k]=v;stamps[k]=t;},()=>clock)));
const rpm={},pressure={},temp={};
const swap=n=>(n&255)<<8 | n>>8;
const steer=(raw,q=1)=>({steeringAngleFrontAxleEffective:raw,qualifierSteeringAngleFrontAxleEffective:q});
['FLH','FRH','RLH','RRH'].forEach(c=>{
    rpm['actualValueRPM'+(c==='FRH'?'wheel':'Wheel')+c]=65407;
    rpm['qualifierActualValueRPMWheel'+c]=1;
    pressure['actualValuePressureTyre'+c]=440;temp['actualValueTemperatureTyre'+c]=104;
});
signals.ActualValueRPMWheel(rpm);
assert.deepStrictEqual(data.road,[0,0,0,0]);
signals.ActualValueRPMWheel({...rpm,actualValueRPMwheelFRH:swap(32767+64*84),qualifierActualValueRPMWheelFLH:8});
assert.deepStrictEqual(data.road,[null,84,0,0]);
assert.strictEqual(data.ticks,undefined);
signals.ActualValueRPMWheel({...rpm,dummy:1});
assert.strictEqual(data.road,null);
signals.SteeringAngleFrontAxleEffective(steer(0x2380));
assert.strictEqual(data.front.toFixed(1),'0.1');
signals.SteeringAngleFrontAxleEffective(steer(0xcbad,9));
assert.strictEqual(data.front.toFixed(1),'32.2');
signals.SteeringAngleFrontAxleEffective(steer(0xcbad,8));
assert.strictEqual(data.front,null);
const rate=Buffer.alloc(8);
[3358,3359,3351,3352].forEach((n,i)=>rate.writeUInt16BE(n+32768,i*2));
assert.deepStrictEqual(reads.ticks[2](rate),[3351,3352,3358,3359]);
assert.strictEqual(reads.ticks[2](rate.slice(1)),null);
assert.strictEqual(reads.ticks[2](Buffer.alloc(8,255)),null);
for(const n of [0,1,2,255])assert.strictEqual(reads.pedal[2]([n]),n<2?n:null);
signals.statusTyreTemperature(temp);signals.statusTyrePressure(pressure);
clock=3500;
assert.strictEqual(data.bar,null);
signals.statusNewCurrentUnitsStatusExt({unitOfMeasurementAirPressure:'PSI',unitOfMeasurementTemperature:'F'});
assert.strictEqual(stamps.bar,0);
assert(Math.abs(data.bar[0]-3.034)<.001 && Math.abs(data.temp[0]-17.78)<.01);
signals.statusNewCurrentUnitsStatusExt({unitOfMeasurementAirPressure:1,unitOfMeasurementTemperature:1});
assert.strictEqual(data.temp,null);
signals.statusTyrePressure({actualValuePressureTyreFLH:65532});
assert.deepStrictEqual(data.bar,[null,null,null,null]);

const speedFrame=Buffer.alloc(19);
[8121,8123,8140,8138].forEach((n,i)=>{
    speedFrame.writeInt16BE(n,i*2);
    speedFrame[10+i]=1;speedFrame[15+i]=100;
});
const rear=Buffer.alloc(11),vdc=Buffer.alloc(56);

rear.writeUInt16BE(Math.round((90-2.7)/.002747));
assert.strictEqual(reads.rear[2](rear),null);
rear[2]=1;
assert(Math.abs(reads.rear[2](rear)+2.7)<.002);

const weak=Buffer.from(speedFrame);weak[16]=50;
assert.strictEqual(reads.speed[2](weak)[1],null);
assert.strictEqual(reads.speed[2](weak)[2].speed,81.4);
for(let i=0;i<4;i++){
    vdc.writeUInt16BE(703+i*11,16+i*8);vdc.writeUInt16BE(11100+i*110,18+i*8);
    vdc.writeUInt16BE(552+i*21,20+i*8);vdc.writeUInt16BE(11300+i*140,22+i*8);
}
assert.deepStrictEqual(reads.damper[2](vdc)[2],{comp:{amps:.594,volts:11.58},reb:{amps:.725,volts:11.32}});
const fault=Buffer.from(vdc);fault[55]=1;
assert.strictEqual(reads.damper[2](fault)[3].comp,null);
assert.strictEqual(reads.damper[2](vdc.slice(1)),null);
const valves=Buffer.alloc(56);
valves.fill(4,48);
for(let i=0;i<4;i++){
    [510+i,690+i,200,880+i,902+i,500].forEach((n,j)=>valves.writeUInt16BE(n,i*12+j*2));
}
valves[49]=0;valves[55]=255;
assert.deepStrictEqual(reads.valves[2](valves)[1],{reb:{amps:.511,requested:null},comp:{amps:.881,requested:.903}});
assert.strictEqual(reads.valves[2](valves)[3].comp,null);
const fs=require('fs'),path=require('path');
const {Recorder,play}=require('../kit/runtime/record');
const {Canvas}=require('../kit/runtime/canvas');
function save(frame,name){
    if(!process.argv[2])return;
    const c=new Canvas(1600,520);
    play(frame.words(),c);
    fs.writeFileSync(path.join(process.argv[2],name+'.png'),c.png());
}
const art=require('./keeper_home_fixture')['./g12'].tour;
const page=require('../apps/cluster_light_keeper/wheel-page');
function preview(tab,name,s){
    const cv=new Recorder(1600,520).clear('#0b0d10');
    page.render(cv,art,tab,()=>{},()=>{},s,s);
    save(cv,name);
}
const slow=estimate.create('reported');
for(let i=0;i<150;i++)slow.add({...straight,ticks:null,speed:biased},i*400);
const report=slow.result(60000);
assert.strictEqual(report.value.toFixed(2),'-0.45');
assert.strictEqual(report.advice,false);
preview(2,'comparison',{result:smaller.result(60000),reported:report});
preview(2,'speedOnly',{result:{reason:'Rotation: Unsupported',value:null,confidence:'—',n:0,sec:0},reported:report});
for(const patch of [{yaw:null},{front:1},{rear:.8},{pedal:1},{speed:[...speed.slice(0,3),{speed:101,direction:1}]}]){
    const rejected=estimate.create('reported');
    for(let i=0;i<100;i++)rejected.add({...straight,...patch},i*400);
    assert.strictEqual(rejected.result(40000).n,0);
}
preview(2,'advisory',{result:larger});

preview(0,'wheels',{speed:reads.speed[2](speedFrame),front:.1,rear:-.1,
    result:smaller.result(60000),bar:[3,3.1,3,2.9],temp:[18,17,14,15]});
preview(1,'valves',{valves:reads.valves[2](valves),damper:reads.damper[2](vdc)});
preview(1,'dampers',{damper:reads.damper[2](vdc),valveStatus:'Unsupported'});
preview(0,'steering',{speed:[9.42,11.87,8.35,10.64].map(speed=>({speed})),front:32.2,rear:-2.7,
    result:{reason:'Turning',value:null},bar:[3,3.1,3,2.9],temp:[18,17,14,15]});
console.log('Wheel data, SI conversion, steering, valves and rolling checks passed');

// Optional integration: point argv[3] to the built source/javascript folder.
// Use the real packaged app and kit, replacing only the vehicle and UI boundary.
async function integration(dir){
    const from=require('module').createRequire(path.resolve(dir,'app.js'));
    const {Recorder,play}=from('./kit/record'),{Canvas}=from('./kit/canvas');
    const {Display,HMI}=from('./kit/display');
    const spec=require('../apps/cluster_light_keeper/app.json');
    let t0=Date.now(),tick,focus,frame,reply,closed=0,painted=0,last,steeringFrames=0;
    const actions={},subs={},events=[],seen=[],times=[];
    const fake={0xdbe4:speedFrame,0xd9ef:Buffer.alloc(1),0x400f:vdc,0xdc75:valves,0xdb33:rear};
    let text=[],speedCount=0,received=0;
    const native=new Map(),latencies=[];
    let stalled=false;
    const ctx={
        app:{on(){}},settings:{get(){}},log:{info(){},warn(x){console.log(x);}},
        ui:{text(){},isVisible:()=>true,hasFocus:()=>ctx.focus,onVisible(){},onFocus(fn){focus=fn;},
            onClick(k,f){actions[k]=f;},visible(){},enabled(){},
            image(id,cv){
                frame=cv;painted++;
                for(const label of text)if(native.has(label) && native.get(label)!==null){
                    latencies.push(Date.now()-native.get(label));native.set(label,null);
                }
                if(ctx.display)ctx.display.pageTargets=cv.targets;
                if(text.includes('81.21') && !seen.length)seen.push(Date.now()-received);
                if(last && last!==cv && text.includes('+14.0°'))steeringFrames++;
                last=cv;
            }},
        focus:true,loop(id,fps,f){tick=f;},onLayout(){},hideButton(){},onTouch(){},
        canvas(w,h){
            text=[];
            const c=new Recorder(w,h);c.own=true;
            const draw=c.text.bind(c);
            c.text=(v,...a)=>{text.push(v);return draw(v,...a);};
            return c;
        },
        signals:{
            async watch(iface,instance,group){Object.assign(subs,group);return {shutdown(){closed++;}};},
            async proxy(){return {shutdown(){closed++;}};},
            async on(p,name,f){reply=f;},async onAvailable(p,f){f(true);},
            async call(p,name,v){
                const did=v.udsData.readUInt16BE(),ecu=v.targetAddress;
                events.push([ecu,did,v.serviceID]);times.push(Date.now());
                const payload=Buffer.from(fake[did]);
                setTimeout(()=>{
                    if(did===0xdbe4){speedCount++;received=Date.now();}
                    reply({udsResponse:[0,0,0,0,0,0,ecu,0,0,0x62,...v.udsData,...payload]});
                },stalled && did===0xdbe4?320:12);
                return 'NO_ERROR';
            }
        }
    };
    require('vm').runInNewContext(fs.readFileSync(path.resolve(dir,'app.js'),'utf8'),{
        require:id=>id==='./kit/mgu'?{run:app=>app.start(ctx)}:from(id)
    });
    tick();
    const d=ctx.display=Object.assign(Object.create(Display.prototype),{
        gpu:{ready:true,screen:HMI.screen,place(){}},spec,screen:spec.screens[0],
        settings:ctx.settings,log:ctx.log,recorders:new Map(),own:()=>true,ownable:()=>true,
        buttons:()=>[],layoutHandlers:[],_grab(){},_hmiBar(){},_repaint(){},
        theme:from('./kit/themes').theme,pageTargets:frame.targets
    });
    d._place();tick();
    const knob=(n,p=0)=>d._ccu({frontRotaryEncoderOperation:n,
        frontRotaryEncoderPushButton:p,frontRotaryEncoderDeflection:0});
    for(let i=0;i<=5;i++)knob(i);
    assert.strictEqual(d.focusKey,'tgt:HOME:wheels');
    knob(5,1);tick();

    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    const clock=setInterval(tick,16);
    try{
        await wait(50);
        subs.statusNewCurrentUnitsStatusExt({unitOfMeasurementAirPressure:3,unitOfMeasurementTemperature:2});
        subs.statusTyreTemperature(temp);subs.statusTyrePressure(pressure);
        await wait(350);
        stalled=true;
        const first=Date.now(),frames=painted;
        for(let i=0;i<24;i++){
            const word=5152+i;
            const label=(word/64).toFixed(2);
            native.set(label,Date.now());
            subs.ActualValueRPMWheel({...rpm,actualValueRPMWheelFLH:swap(word+32767)});
            await wait(50);
        }
        stalled=false;
        console.log('Native speeds:',latencies.length,'of 24 unique inputs drawn in',Date.now()-first,
            'ms;',painted-frames,'frames; max first-draw latency',Math.max(...latencies),'ms with 320ms diagnostic delays');
        assert(latencies.length>=15 && Math.max(...latencies)<170);
        await wait(450);
        subs.SteeringAngleFrontAxleEffective(steer(0x2380));
        await wait(120);
        subs.SteeringAngleFrontAxleEffective(steer(swap(Math.round((14+89.99725342)/.00274658))));
        await wait(330);
        assert(!events.some(e=>e[1]===0xda1d),'no initial gearbox check while moving');
        const tap=key=>{
            const item=d._ring().find(r=>r.k==='tgt:'+key);
            assert(item,key);
            const rect=d._rectOf(item),p=d.place;
            for(const phase of [1,3])d._touch(phase,(rect.x+rect.w/2-p.ox)/p.scale,(rect.y+rect.h/2-p.oy)/p.scale);
            tick();
        };
        for(const str of ['+14.0°','-2.7°','81.21','3.0 bar','18 °C'])assert(text.includes(str),str+' missing: '+text);
        assert(steeringFrames>1);
        assert(events.every(([ecu,did,sid])=>sid===34 && Object.values(reads).some(r=>r[0]===ecu && r[1]===did)));
        for(let i=10;i<times.length;i++)assert(times[i]-times[i-10]>=990);
        assert(speedCount>=4 && seen[0]<180);
        console.log('Mock TASU, 12–320ms replies:',events.length,'reads;',speedCount,'speed updates;',
            'span',times[times.length-1]-times[0],'ms;',seen[0],'ms from first speed reply to draw;',painted,'draws');
        assert(!events.some(e=>e[1]===0x400f));
        tap('WHEEL:1');
        await wait(550);
        assert(text.includes('0.594 A') && text.includes('11.32 V'));
        assert(text.includes('0.881 / 0.903') && !text.join('').includes('Peak current'));
        const before=events.length;
        vdc.writeUInt16BE(1200,36);
        await wait(500);
        assert(text.includes('1.200 A') && events.slice(before).every(e=>[0x400f,0xdc75].includes(e[1])));
        actions.BTN_NEXT();tick();assert(text.includes('Rolling circumference'));
        actions.BTN_NEXT();tick();assert(text.includes('Front left'));
        tap('WHEEL:home');
        const n=events.length;
        await wait(260);
        assert(text.includes('Wheels & xDrive') && closed===6 && events.length===n);
        tap('HOME:wheels');await wait(65);
        ctx.focus=false;focus('MAIN',false);
        const m=events.length;await wait(250);
        assert.strictEqual(events.length,m);
        assert.strictEqual(closed,12);
        console.log('Packaged entry, dial, touch, tab navigation, home and focus teardown passed');
    }finally{clearInterval(clock);ctx.focus=false;focus('MAIN',false);}
}
// Simulate full in-focus sessions with a deterministic clock; no hardware.
async function session(mode){
    const from=require('module').createRequire(require.resolve('../apps/cluster_light_keeper/wheel-reader'));
    let now=0,id=0,probes=0,gets=0;
    const queue=new Map(),events={};
    const ctx={log:{warn(){}},signals:{
        async watch(iface,instance,group){
            Object.assign(events,group);
            return {proxy:{async getValue(field){
                gets++;
                if(field==='statusNewCurrentUnitsStatusExt')return {unitOfMeasurementAirPressure:3,unitOfMeasurementTemperature:2};
                if(field==='statusTyrePressure'){
                    // A newer event must beat a slow getter's obsolete reply.
                    events.statusTyrePressure(pressure);
                    return {...pressure,actualValuePressureTyreFRH:220};
                }
                return temp;
            }}};
        }
    }};
    class Diag {
        async init(){}
        async physical(ecu,sid,bytes){
            assert.strictEqual(sid,34);
            const did=bytes[0]*256+bytes[1],moving=now>=2000;
            const b=Buffer.alloc(19);
            for(let i=0;i<4;i++){
                b[15+i]=100;b[10+i]=moving?1:0;
                b.writeInt16BE(moving?6700:0,2*i);
            }
            const frame={0xdbe4:b,0xd9ef:[0],0xdb33:[128,0,1,0,0,0,0,0,0,0,0]};
            if(did===0xda1d){
                if(!probes)assert(!moving);
                probes++;
                if(mode==='unsupported' || mode==='lost')return [127,34,49];
                if(mode==='timeout')return null;
                if(mode==='malformed')return [98,...bytes,0];
                frame[did]=moving || mode==='badZero'?rate:[128,0,128,0,128,0,128,0];
            }
            return [98,...bytes,...frame[did]];
        }
    }
    const mod={};
    require('vm').runInNewContext(fs.readFileSync(require.resolve('../apps/cluster_light_keeper/wheel-reader'),'utf8'),{
        module:mod,require:key=>key==='./kit/diag'?{Diag}:from(key),
        setTimeout(fn,ms){queue.set(++id,{fn,t:now+ms});return id;},clearTimeout(i){queue.delete(i);}
    });
    const reader=mod.exports.create(ctx,()=>true,()=>{},()=>false,()=>now);
    reader.start();await new Promise(setImmediate);
    while(now<18000){
        const [i,task]=Array.from(queue).sort((a,b)=>a[1].t-b[1].t)[0];
        queue.delete(i);now=task.t;
        if(mode!=='lost' || now<3500)events.SteeringAngleFrontAxleEffective(steer(0xff7f));
        events.statusYawVelocityVehicle({yawVelocityVehicle:32768});
        events.statusLongitudinalAccelerationMassCenter({longitudinalAccelerationCentreOfGravity:32500});
        events.statusLateralAccelerationMassCenter({lateralAccelerationCentreOfGravity:32500});
        await task.fn();
    }
    const v=reader.snapshot(now);
    assert(v.temp[3]>17 && v.bar[1]>3 && gets===3);
    if(mode==='supported'){
        assert(v.result.n>=15 && v.result.value<-.19 && v.result.value>-.22,JSON.stringify(v.result));
        assert(reader.snapshot(now+1000).held.front);
        assert.strictEqual(reader.snapshot(now+5000).front,null);
    }else{
        assert.strictEqual(probes,1);
        assert.strictEqual(v.result.n,0);
        const failure={unsupported:'Unsupported',lost:'Unsupported',badZero:'Zero check failed',timeout:'Timed out',malformed:'Invalid response'};
        assert.strictEqual(v.result.reason,'Rotation: '+failure[mode]);
    }
    if(mode==='lost')assert.strictEqual(v.reported.n,0);
    else assert.strictEqual(v.reported.value,0);
    reader.stop();
    assert.strictEqual(queue.size,0);
    console.log(mode,probes,'rate reads,',v.result.n,'accepted samples;',v.result.reason);
}
async function run(){
    for(const mode of ['supported','unsupported','badZero','timeout','malformed','lost'])await session(mode);
    if(process.argv[3])await integration(process.argv[3]);
}
run().catch(e=>{console.error(e);process.exitCode=1;});
