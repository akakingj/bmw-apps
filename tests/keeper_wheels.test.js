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
function save(frame,name,playFrame=play,Surface=Canvas){
    if(!process.argv[2])return;
    const c=new Surface(1600,520);
    playFrame(frame.words(),c);
    fs.writeFileSync(path.join(process.argv[2],name+'.png'),c.png());
}
const art=require('./keeper_home_fixture')['./g12'].tour;
const page=require('../apps/cluster_light_keeper/wheel-page');
function preview(tab,name,s){
    const cv=new Recorder(1600,520).clear('#0b0d10');
    let car=0;
    const draw=(...args)=>{car++;art(...args);};
    if(art.vehicle)draw.vehicle=(...args)=>{car++;art.vehicle(...args);};
    const model=require('../apps/cluster_light_keeper/wheel-motion').state();
    model.update(s,0);model.update(s,45);
    page.render(cv,draw,tab,()=>{},()=>{},s,model.angle,model);
    if(tab===1)assert.strictEqual(car,1);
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
const zero=Buffer.alloc(56);
zero.fill(4,48);
const observed=[[1,8690,5,8700],[1,8680,150,8660],[1,8670,3,8700],[0,8660,3,8680]];
const fixture={damper:observed.map(([c,v,r,w])=>({comp:{amps:c/1000,volts:v/1000},reb:{amps:r/1000,volts:w/1000}})),
    valves:reads.valves[2](zero)};
preview(1,'dampers',fixture);
preview(1,'held',{...fixture,held:{damper:true},age:1720});
// An accepted reported-speed result remains clearly distinct from unknown
// rolling circumference after travel ends, then ages out.
const recent=estimate.create('reported');
for(let i=0;i<76;i++)recent.add({...straight,ticks:null,
    speed:speed.map((w,j)=>({...w,speed:j<2?100:99.44}))},542*i);
recent.add(stationary,41500);
const stopped=recent.result(41500);
assert.strictEqual(stopped.n,71);
assert.strictEqual(stopped.sec.toFixed(1),'38.5');
assert.strictEqual(stopped.value.toFixed(2),'-0.56');
assert(stopped.reason.includes('40 km/h') && !stopped.advice);
preview(2,'stopped',{result:{reason:'Rotation: Nonzero at standstill',value:null,confidence:'—',n:0,sec:0},reported:stopped});
assert.strictEqual(recent.result(225000).value,null);
const variable=estimate.create('reported');
for(let i=0;i<47;i++)variable.add({...straight,speed:speed.map((w,j)=>({
    ...w,speed:j<2?100:100+(i%3-1)*.2}))},565*i);
const noisy=variable.result(46*565);
assert.strictEqual(noisy.n,42);
assert.strictEqual(noisy.value,null);
assert.strictEqual(noisy.detail,'Readings vary too much');
preview(2,'variable',{result:{reason:'Automatic rotation check at next stop',value:null,confidence:'—',n:0,sec:0},reported:noisy});
preview(0,'steering',{speed:[9.42,11.87,8.35,10.64].map(speed=>({speed})),front:32.2,rear:-2.7,
    result:{reason:'Turning',value:null},bar:[3,3.1,3,2.9],temp:[18,17,14,15]});
console.log('Wheel data, SI conversion, steering, valves and rolling checks passed');

// Optional integration: point argv[3] to the built source/javascript folder.
// Use the real packaged app and kit, replacing only the vehicle and UI boundary.
// Storage is display-only, bounded independently for each source family.
const histories=require('../apps/cluster_light_keeper/wheel-history');
const histDir=fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(),'the7-history-')));
const oldFile=path.join(histDir,'wheel-history.json');
const epoch=Date.now();
let wall=epoch-2*86400000;
function loadHistory(){return histories.create(histDir,null,()=>wall);}
let log=loadHistory();
log.record({...ratio,at:wall},'DA1D',wall);
for(let i=0;i<20;i++){
    wall+=181000;
    log.record({...report,at:wall},'DBE4',wall);
}
log.flush();
log=loadHistory();
assert.strictEqual(log.list(epoch).length,13);
assert.deepStrictEqual(log.list(epoch).slice(-1).map(r=>r.source),['DA1D']);
assert.strictEqual(log.list(epoch+90*86400000).length,0);
assert.strictEqual(log.list(epoch-5*86400000).length,0);
preview(2,'saved',{result:{reason:'Automatic rotation check at next stop',value:null,confidence:'—',n:0,sec:0},reported:stopped,history:log.list(epoch)});
preview(3,'history',{offset:0,canReset:true,history:log.list(epoch)});
const journal=JSON.parse(fs.readFileSync(oldFile));
journal.rows[0].source='single';
journal.rows[1].source='invalid';
journal.rows[2].n=0;
journal.rows[3].at=epoch+1;
fs.writeFileSync(oldFile,JSON.stringify(journal));
assert.strictEqual(loadHistory().list(epoch).length,9);
fs.writeFileSync(oldFile,JSON.stringify({...journal,tyre:'other'}));
assert.strictEqual(loadHistory().list(epoch).length,0);
fs.writeFileSync(oldFile,'bad');
assert.strictEqual(loadHistory().list(epoch).length,0);
fs.unlinkSync(oldFile);fs.rmdirSync(histDir);

async function integration(dir,archive,restart){
    const from=require('module').createRequire(path.resolve(dir,'app.js'));
    const {Recorder,play}=from('./kit/record'),{Canvas}=from('./kit/canvas');
    const {Display,HMI}=from('./kit/display');
    const spec=require('../apps/cluster_light_keeper/app.json');
    let t0=Date.now(),tick,focus,frame,reply,closed=0,painted=0,last,steeringFrames=0;
    const actions={},subs={},events=[],seen=[],times=[];
    const fake={0xdbe4:speedFrame,0xd9ef:Buffer.alloc(1),0x400f:vdc,0xdc75:valves,0xdb33:rear};
    let text=[],speedCount=0,received=0;
    const native=new Map(),latencies=[];
    let stalled=false,drive=!!restart,status=10,drop=false,shutdown;
    const ctx={dataDir:archive,
        app:{on(name,fn){if(name==='shutdown')shutdown=fn;}},settings:{get(){}},log:{info(){},warn(x){console.log(x);}},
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
            const line=c.line.bind(c);
            c.line=(x,y,u,v,width,ink)=>{
                // On the 090 map the rear caliper is right of the midpoint.
                if(ink==='#276295' && x>800)c.rearCaliper=x;
                return line(x,y,u,v,width,ink);
            };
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
                if(did===0x6021)assert.deepStrictEqual(Array.from(v.udsData),[96,33,96,34,96,35,96,36]);
                const payload=did===0x6021?Buffer.from(drop?[0]:drive?[92,96,34,92,96,35,93,96,36,93]:[40,96,34,40,96,35,40,96,36,40]):Buffer.from(fake[did]);
                setTimeout(()=>{
                    if(did===0xdbe4){speedCount++;received=Date.now();}
                    reply({udsResponse:[0,0,0,0,0,0,ecu,0,0,0x62,...v.udsData.slice(0,2),...payload]});
                },did===0xda1d?294:stalled && did===0xdbe4?320:12);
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
    for(let i=0;i<=4;i++)knob(i);
    assert.strictEqual(d.focusKey,'tgt:HOME:wheels');
    knob(4,1);tick();

    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    const clock=setInterval(tick,16);
    const pulse=setInterval(()=>{
        if(subs.VehicleCondition)subs.VehicleCondition({statusConditionVehicle:status,qualifierStatusConditionVehicle:2});
        if(!drive)return;
        subs.SteeringAngleFrontAxleEffective(steer(0xff7f));
        subs.statusYawVelocityVehicle({yawVelocityVehicle:32768});
        subs.statusLongitudinalAccelerationMassCenter({longitudinalAccelerationCentreOfGravity:32500});
        subs.statusLateralAccelerationMassCenter({lateralAccelerationCentreOfGravity:32500});
    },80);
    try{
        const tap=key=>{
            const item=d._ring().find(r=>r.k==='tgt:'+key);
            assert(item,key);
            const rect=d._rectOf(item),p=d.place;
            for(const phase of [1,3])d._touch(phase,(rect.x+rect.w/2-p.ox)/p.scale,(rect.y+rect.h/2-p.oy)/p.scale);
            tick();
        };
        if(restart){
            await wait(800);
            tap('WHEEL:2');await wait(300);
            assert(text.some(x=>x.startsWith('Saved ·') && x.includes('Gearbox')));
            assert(text.some(x=>x.startsWith('Saved ·') && x.includes('Reported')));
            assert(text.some(x=>x.includes('at next stop')),text);
            assert(!events.some(e=>[0x6021,0xda1d].includes(e[1])));
            save(frame,'restart',play,Canvas);
            drive=false;
            fake[0xdbe4]=Buffer.alloc(19);fake[0xdbe4].fill(100,15);
            fake[0xda1d]=Buffer.from([128,0,128,0,128,0,128,0]);
            await wait(1250);
            tap('WHEEL:3');tap('WHEEL:reset');
            assert(text.includes('Clear history'));
            tap('WHEEL:clear');await wait(500);
            assert(!text.some(x=>x.includes('Saved ·')));
            assert.strictEqual(histories.create(archive).list(Date.now()).length,0);
            console.log('Packaged restart, historical values only, no moving zero, parked tyre change passed');
            return;
        }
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
        assert(text.includes('0.903 A') && text.includes('Target') && !text.includes('0.881 A'));
        tap('WHEEL:targets');assert(!text.includes('Target') && text.includes('0.594 A'));
        tap('WHEEL:targets');assert(text.includes('Target'));
        for(const pos of ['Front left','Front right','Rear left','Rear right'])
            assert.strictEqual(text.filter(t=>t===pos).length,1);
        assert(!text.join('').includes('Peak current'));
        valves.fill(0,0,48);
        const before=events.length;
        vdc.writeUInt16BE(1200,36);
        await wait(850);
        assert(!text.includes('Target'));
        assert(text.includes('1.200 A') && events.slice(before).every(e=>[0x400f,0xdc75].includes(e[1])));
        // Drive the actual bundled screen with slow stopped DBE4 samples
        // bracketing the reported DA1D latency. No movement or UI requests.
        fake[0xdbe4]=Buffer.alloc(19);
        fake[0xdbe4].fill(100,15);
        fake[0xda1d]=Buffer.alloc(8);
        subs.statusCarSpeed2({speedVehicleCentreOfGravity:0});
        subs.ActualValueRPMWheel(rpm);
        stalled=true;
        actions.BTN_NEXT();tick();assert(text.includes('Rolling circumference'));
        for(let i=0;i<60 && !text.includes('Gearbox zero verified. Waiting for steady travel');i++)await wait(100);
        const probe=events.findIndex(e=>e[1]===0xda1d);
        assert(probe>0 && events.filter(e=>e[1]===0xda1d).length===1);
        assert.deepStrictEqual(events.slice(probe-1,probe+2).map(e=>e[1]),[0xdbe4,0xda1d,0xdbe4]);
        assert(text.includes('Gearbox zero verified. Waiting for steady travel'),text);
        const second=events.findIndex(e=>e[1]===0x6021);
        assert(second>probe);
        assert.deepStrictEqual(events.slice(second-1,second+2).map(e=>e[1]),[0xdbe4,0x6021,0xdbe4]);
        assert(text.includes('Waiting for steady travel above 40 km/h'));
        assert(!text.includes('Turning'));
        assert.strictEqual(text.filter(t=>t==='No estimate yet').length,2);
        console.log('Packaged stopped check: all-zero DA1D then 6021-24, both bracketed by 320ms stopped frames');
        // Keep a qualified witness active through Home and MAIN focus
        // changes. The wheel reader itself must stay completely shut down.
        stalled=false;
        drive=true;
        const moving=Buffer.alloc(19);moving.fill(100,15);
        for(let i=0;i<4;i++){moving.writeInt16BE(6700,i*2);moving[10+i]=1;}
        fake[0xdbe4]=moving;
        rear.writeUInt16BE(Math.round(90/.002747));
        for(let i=0;i<165 && !text.some(x=>x.includes('% to '));i++)await wait(100);
        assert(text.some(x=>x.includes('% to ')),text.join(' | '));
        assert(text.includes('0.00%'),text.join(' | '));
        actions.BTN_NEXT();tick();assert(text.includes('Saved comparisons'));
        actions.BTN_NEXT();tick();assert(text.includes('Front left'));
        const closedWhileDriving=closed;
        tap('WHEEL:home');
        const n=events.length;
        await wait(260);
        assert(text.includes('Wheels & xDrive') && closed-closedWhileDriving===7 && events.length===n);
        // A real Home frame can use HSR without starting the other readers.
        // Leave the front straight, and put the target on the opposite side.
        const hsr=deg=>Math.round((90+deg)/.002747);
        const speedPulse=setInterval(()=>subs.statusCarSpeed2({speedVehicleCentreOfGravity:67*64}),60);
        try{
            rear.writeUInt16BE(hsr(-2.7));rear.writeUInt16BE(hsr(2.7),3);
            await wait(600);
            const left=frame.rearCaliper;
            assert(Number.isFinite(left),'no rear steering drawn on Home');
            save(frame,'home-countersteer',play,Canvas);
            rear.writeUInt16BE(hsr(2.7));rear.writeUInt16BE(hsr(-2.7),3);
            await wait(440);
            assert(frame.rearCaliper>left+2,'measured angle should steer the rear rim independently');
            rear[2]=6;
            await wait(450);
            assert.strictEqual(frame.rearCaliper,undefined,'bad HSR quality must release the overlay');
            const reads=events.slice(n);
            assert(reads.length>=3 && reads.length<=6);
            for(const read of reads)assert.deepStrictEqual(read,[0x2b,0xdb33,0x22]);
            console.log('Packaged Home: independent signed HSR angle, target ignored, invalid quality and single-read scope passed');
        }finally{
            clearInterval(speedPulse);
            rear[2]=1;rear.writeUInt16BE(hsr(0));rear.writeUInt16BE(0,3);
        }
        tap('HOME:wheels');await wait(800);
        assert(events.slice(n).some(e=>e[1]===0x6021),'same drive resumes rotation');
        assert(!events.slice(n).some(e=>e[1]===0xda1d));
        const closedBeforeBlur=closed;
        ctx.focus=false;focus('MAIN',false);
        const m=events.length;await wait(250);
        assert.strictEqual(events.length,m);
        assert.strictEqual(closed-closedBeforeBlur,7);
        ctx.focus=true;focus('MAIN',true);await wait(800);
        assert(events.slice(m).some(e=>e[1]===0x6021));
        tap('WHEEL:2');tick();
        tap('WHEEL:3');assert(text.includes('Saved comparisons'));
        assert(text.includes('Gearbox · grouped') && text.includes('DSC · km/h'));
        save(frame,'saved-list',play,Canvas);
        tap('WHEEL:return');
        // Real source disappears while travelling; no unverified fallback.
        drop=true;
        await wait(1300);
        const cutoff=events.length;
        await wait(900);
        assert(!events.slice(cutoff).some(e=>[0x6021,0xda1d].includes(e[1])));
        assert(text.some(x=>x.includes('Saved ·')) && text.some(x=>x.includes('at next stop')),text);
        drive=drop=false;
        fake[0xdbe4]=Buffer.alloc(19);fake[0xdbe4].fill(100,15);
        fake[0xda1d]=Buffer.from([128,0,128,0,128,0,128,0]);
        await wait(1400);
        assert(text.some(x=>x.includes('Zero verified.')),text);
        assert(text.some(x=>x.includes('Gearbox · grouped')),'old data remains identified');
        tap('WHEEL:home');
        status=12;await wait(230);
        status=10;drive=true;fake[0xdbe4]=moving;
        const cut=events.length;
        tap('HOME:wheels');await wait(1100);tap('WHEEL:2');
        assert(!events.slice(cut).some(e=>[0x6021,0xda1d].includes(e[1])));
        assert(text.some(x=>x.includes('at next stop')),text);
        console.log('Packaged entry, real meter, Home, focus, history, source loss, recheck and ignition change passed');
    }finally{clearInterval(pulse);clearInterval(clock);ctx.focus=false;focus('MAIN',false);shutdown();}
}
// The speed references here are identical on both axles. Only independent
// angular observations change; varying the km/h split must not move the band.
const gearbox=require('../apps/cluster_light_keeper/wheel-rotation');
const wire=[98,96,33,40,96,34,41,96,35,42,96,36,43];
assert.deepStrictEqual(gearbox.decode(wire,'batch'),[0,1,2,3]);
for(const bad of [wire.slice(0,-1),[...wire,0],wire.map((x,i)=>i===8?34:x),
    wire.map((x,i)=>i===3?0:x),wire.map((x,i)=>i===6?255:x)])
    assert.strictEqual(gearbox.decode(bad,'batch'),null);
function sweeps(pct,quantize,bias=0,patch={}){
    const meter=estimate.create('gear');
    let t=1;
    for(let i=0;i<34;i++){
        const v=69+i*1.372,f=v/3.6/.347,r=f/(1+pct/100);
        const speed=[v-bias,v-bias,v+bias,v+bias].map(speed=>({speed,direction:1}));
        for(let n=0;n<11;n++){
            meter.add({...straight,speed,ticks:[f,f,r,r].map(quantize),...patch},t);
            meter.confirm(speed,t+145);
            t+=400;
        }
        meter.reject('Turning');
    }
    return meter.result(t);
}
for(const percent of [-2,-.56,-.21,0,.9,1.8]){
    for(const quantize of [Math.floor,Math.round,Math.ceil]){
        const result=sweeps(percent,quantize);
        const [low,high]=result.range;
        assert(low<=percent && percent<=high && high-low<1.2);
        assert.strictEqual(result.value,null);
        assert.deepStrictEqual(sweeps(percent,quantize,.4).range,result.range);
    }
}
for(const bad of [{rear:.5},{front:-1},{pedal:1},{yaw:1},{acc:1},{ticks:[0,0,0,0]},
    {ticks:[60,64,61,62]},{speed:null},{ticks:null}]){
    assert.strictEqual(sweeps(0,Math.round,0,bad).n,0);
}
// Even the broad range must discard a sequential set if any of
// the four post-rate speed checks is missing, shifting or late.
for(const after of [null,120.4,120.12,120]){
    const m=estimate.create('gear');
    const wheels=v=>Array(4).fill({direction:1,speed:v});
    for(let i=0;i<140;i++){
        const t=i*450,idx=i%4;
        m.add({...straight,speed:wheels(120),ticks:[idx<2?98:95]},t,idx);
        if(idx!==3)m.confirm(wheels(after===120.12?119.88:120),t+200);
        else m.confirm(after===null?null:wheels(after),t+(after===120?900:200));
    }
    const invalid=m.result(63000);
    assert.strictEqual(invalid.n,0);
    assert.strictEqual(invalid.range,undefined);
}
preview(2,'gearbox',{result:sweeps(-.21,Math.round),reported:report});
console.log('EGS records, refusal, quantization and 18 signed range sweeps passed');
// Simulate full in-focus sessions with a deterministic clock; no hardware.
async function session(mode){
    const from=require('module').createRequire(require.resolve('../apps/cluster_light_keeper/wheel-reader'));
    let now=0,id=0,probes=0,gets=0,pending=false;
    const verified=['supported','carTiming','maxTime','retry'].includes(mode);
    const motion=['native','corner','direction','roll'].includes(mode);
    const slow=mode.startsWith('slow');
    if(slow)mode=mode.slice(4);
    const coarse=mode==='empty' || mode==='serial',extra=[];
    const trace=[],attemptTimes=[];
    const travelAt=(coarse || mode==='unsupported' || mode==='lost')?11000:mode==='retry' || mode==='drop' || mode==='clock'?7000:2000;
    const queue=new Map(),events={};
    const dir=fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(),'the7-stop-')));
    const ctx={dataDir:dir,log:{warn(){}},signals:{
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
            const did=bytes[0]*256+bytes[1],moving=now>=travelAt;
            trace.push([did,now]);
            if(slow && moving)now+=294;
            if(did===0xdbe4 && !moving){
                now+=mode==='carTiming'?297:mode==='maxTime'?400:250;
                if(pending){
                    pending=false;
                    if(mode==='drop' || mode==='retry' && probes===1)return null;
                }
            }
            const b=Buffer.alloc(19);
            for(let i=0;i<4;i++){
                b[15+i]=100;b[10+i]=moving?1:0;
                b.writeInt16BE(moving?6700:0,2*i);
            }
            if(did===0xdbe4 && probes && !moving){
                if(mode==='direction')b[11]=2;
                if(mode==='roll')b.writeInt16BE(1,6);
                if(mode==='weak')b[18]=50;
            }
            const frame={0xdbe4:b,0xd9ef:[0],0xdb33:[128,0,1,0,0,0,0,0,0,0,0]};
            if(did>=0x6021 && did<=0x6024){
                extra.push([did,bytes.length,moving]);
                if(!moving)now+=295;
                if(!coarse)return [127,34,49];
                if(bytes.length>2 && mode==='serial')return [127,34,19];
                const reply=[98];
                for(let j=0;j<bytes.length;j+=2)
                    reply.push(bytes[j],bytes[j+1],moving?(bytes[j+1]<35?92:93):40);
                return reply;
            }
            if(did===0xda1d){
                if(!probes)assert(!moving);
                probes++;
                if(!moving){
                    attemptTimes.push(now);
                    pending=true;
                    now+=mode==='carTiming'?294:mode==='maxTime'?400:250;
                    if(mode==='native'){
                        events.statusCarSpeed2({speedVehicleCentreOfGravity:1});
                        events.statusCarSpeed2({speedVehicleCentreOfGravity:0});
                    }
                    if(mode==='corner'){
                        events.ActualValueRPMWheel({...rpm,actualValueRPMWheelRRH:swap(32767-1)});
                        events.ActualValueRPMWheel(rpm);
                    }
                    if(mode==='clock'){
                        events.statusCarSpeed2({speedVehicleCentreOfGravity:0});
                        now-=100;
                    }
                }
                if(mode==='unsupported' || mode==='lost')return [127,34,49];
                if(mode==='timeout')return null;
                if(coarse)return [98,...bytes,...Buffer.alloc(8)];
                if(mode==='invalid')return [98,...bytes,...Buffer.alloc(8,255)];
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
    while(now<(slow?106000:coarse?55000:travelAt+16000)){
        const [i,task]=Array.from(queue).sort((a,b)=>a[1].t-b[1].t)[0];
        queue.delete(i);now=Math.max(now,task.t);
        if(mode!=='lost' || now<3500)events.SteeringAngleFrontAxleEffective(steer(0xff7f));
        events.statusYawVelocityVehicle({yawVelocityVehicle:32768});
        events.statusLongitudinalAccelerationMassCenter({longitudinalAccelerationCentreOfGravity:32500});
        events.statusLateralAccelerationMassCenter({lateralAccelerationCentreOfGravity:32500});
        await task.fn();
    }
    const v=reader.snapshot(now);
    assert(v.temp[3]>17 && v.bar[1]>3 && gets===(slow?6:3));
    const retries=['retry','drop','clock'].includes(mode);
    assert.strictEqual(attemptTimes.length,retries?2:1,mode);
    if(retries)assert(attemptTimes[1]-attemptTimes[0]>2000);
    for(let i=1;i<trace.length;i++){
        assert(trace[i][1]-trace[i-1][1]>=100,'serialized budget');
        if((trace[i][0]===0xda1d || (trace[i][0]>=0x6021 && trace[i][0]<=0x6024)) && trace[i][1]<travelAt){
            assert.strictEqual(trace[i-1][0],0xdbe4);
            assert.strictEqual(trace[i+1][0],0xdbe4);
        }
    }
    if(coarse){
        assert.strictEqual(probes,1);
        assert.strictEqual(extra.filter(x=>!x[2]).length,mode==='empty'?1:5);
        assert(v.result.range && v.result.range[0]<-1.88 && v.result.range[1]>-1.88,JSON.stringify(v.result));
        assert.strictEqual(v.result.value,null);
        assert.strictEqual(v.result.advice,undefined);
        assert.strictEqual(reader.snapshot(now+190000).result.range,undefined);
        preview(2,mode,v);
    }else if(verified){
        assert(v.result.n>=15 && v.result.value<-.19 && v.result.value>-.22,JSON.stringify(v.result));
        assert(reader.snapshot(now+1000).held.front);
        assert.strictEqual(reader.snapshot(now+5000).front,null);
    }else{
        assert.strictEqual(probes,retries?2:1);
        assert.strictEqual(v.result.n,0);
        const failure={unsupported:'Unsupported',lost:'Unsupported',badZero:'Nonzero at standstill',empty:'All-zero raw words',invalid:'Invalid rotation word',malformed:'Unexpected reply length',timeout:'Timed out'};
        assert.strictEqual(v.result.reason,'Rotation: '+(motion?'Motion detected':failure[mode] || 'Stop check stale'));
    }
    const reports=from('./connection-log');
    const read=()=>JSON.parse(reports.payload(dir,dir,'manual',{apps:[],events:[]}).body.split('\n')[1]).rotationZero;
    const record=read();
    assert.strictEqual(record.outcome,verified || coarse?'Verified':v.result.reason.slice(10));
    assert.strictEqual(record.attempt,retries?2:1);
    assert.deepStrictEqual(record.beforeQuality,[100,100,100,100]);
    if(mode==='carTiming'){
        assert.strictEqual(record.replyMs,294);
        assert.strictEqual(record.beforeMs+record.beforeGapMs+record.replyMs,606);
        assert.strictEqual(record.speedAgeMs,297);
    }
    if(mode==='maxTime')assert.strictEqual(record.bracketMs,1230);
    if(motion || ['drop','weak','clock'].includes(mode)){
        assert.strictEqual(record.raw,null);
        assert.strictEqual(record.stopped,false);
    }else{
        assert.deepStrictEqual(record.quality,[100,100,100,100]);
        assert.strictEqual(record.stopped,true);
    }
    if(mode==='badZero')assert.deepStrictEqual(record.raw,[36126,36127,36119,36120]);
    else if(verified)assert.deepStrictEqual(record.raw,Array(4).fill(32768));
    else if(coarse){
        assert.strictEqual(record.source,mode==='empty'?'batch':'single');
        assert.deepStrictEqual(record.raw,mode==='empty'?[40,40,40,40]:[40]);
    }
    else if(mode==='invalid')assert.deepStrictEqual(record.raw,Array(4).fill(65535));
    else assert.strictEqual(record.raw,null);
    if(mode==='unsupported')assert.strictEqual(record.nrc,49);
    if(mode==='malformed')assert.strictEqual(record.bytes,1);
    // A changed file cannot inject raw text or unqualified words.
    const file=path.join(dir,'rotation-zero.json');
    fs.writeFileSync(file,JSON.stringify({...record,quality:[50,92,93,94],private:'omit',raw:[123,0,0,1]}));
    assert.strictEqual(read().raw,null);
    assert(!JSON.stringify(read()).includes('omit'));
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
    if(mode==='lost')assert.strictEqual(v.reported.n,0);
    else assert.strictEqual(v.reported.value,0);
    reader.stop();
    assert.strictEqual(queue.size,0);
    console.log(mode,probes,'rate reads,',v.result.n,'accepted samples;',v.result.reason);
}
async function continuity(){
    let now=0,lost=0,event,closed=0;
    const witness=require('../apps/cluster_light_keeper/wheel-drive').create({signals:{
        async watch(iface,instance,group){
            event=group.VehicleCondition;
            return {shutdown(){closed++;}};
        }
    }},()=>now,()=>lost++);
    witness.enter();await new Promise(setImmediate);
    const ready={statusConditionVehicle:'FAHREN',qualifierStatusConditionVehicle:'SIGNALWERT_GUELTIG'};
    event(ready);
    assert(witness.fresh(now));assert(witness.idle());
    now+=3300;
    assert(!witness.fresh(now));
    event(ready);assert.strictEqual(lost,1);
    event({...ready,qualifierStatusConditionVehicle:3});
    assert.strictEqual(lost,2);
    assert(!witness.fresh(now));
    witness.leave();event(ready);
    await new Promise(setImmediate);assert.strictEqual(closed,1);
}
async function run(){
    await continuity();
    for(const mode of ['supported','carTiming','maxTime','retry','drop','weak','clock','native','corner','direction','roll','unsupported','badZero','empty','serial','slowempty','slowserial','slowunsupported','invalid','timeout','malformed','lost'])await session(mode);
    if(process.argv[3]){
        const dir=fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(),'the7-app-history-')));
        try{
            await integration(process.argv[3],dir,false);
            await integration(process.argv[3],dir,true);
        }finally{
            for(const f of ['rotation-zero.json','wheel-history.json'])if(fs.existsSync(path.join(dir,f)))fs.unlinkSync(path.join(dir,f));
            fs.rmdirSync(dir);
        }
    }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
