'use strict';
const assert=require('assert');
const {reads,feeds}=require('../apps/cluster_light_keeper/wheel-data');
const estimate=require('../apps/cluster_light_keeper/wheel-estimate');
const speed=[0,1,2,3].map(()=>({speed:70,direction:1}));
const straight={speed,rpm:[5000,5000,5000,5000],front:0,rear:0,yaw:0,acc:0,lateral:0,pedal:0};
const stationary={speed:speed.map(()=>({speed:0,direction:0})),rpm:[0,0,0,0]};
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
const biased=speed.map((w,i)=>({...w,speed:i<2?70.3:70}));
const ratio=simulate({speed:biased,rpm:[500,500,501,501]}).result(60000);
assert.strictEqual(ratio.value.toFixed(2),'-0.20');
assert.strictEqual(simulate({speed:biased,rpm:null}).result(60000).value,null);
assert.strictEqual(simulate({speed:biased}).result(60000).value,0);
const interrupted=estimate.create();
interrupted.add(stationary,0);
for(let i=1;i<=40;i++){
    if(i%5===0)interrupted.reject(estimate.interruption('rear',-.7));
    interrupted.add(straight,i*400);
}
assert.strictEqual(interrupted.result(16000).n,0);
const larger=simulate({rpm:[5050,5050,5000,5000]}).result(60000);
assert(larger.advice && Math.abs(larger.value-1)<.001);
const smaller=simulate({rpm:[4990,4989,5000,5000]});
assert(Math.abs(smaller.result(60000).value+.21)<.001 && !smaller.result(60000).advice);
assert(simulate({}).result(62000).reason.includes('fresh'));
assert.strictEqual(simulate({}).result(250000).value,null);
for(const patch of [{front:2},{rear:-1},{yaw:1},{acc:1},{lateral:1},{pedal:2},
    {rpm:[5000,5026,5000,5000]},{rpm:[5300,5300,5000,5000]},{rear:null},
    {speed:[...speed.slice(0,3),null]},{rpm:null},{yaw:null},{speed:stationary.speed}]){
    assert.strictEqual(simulate(patch).result(60000).n,0,JSON.stringify(patch));
}
const data={},signals=Object.assign({},...Object.values(feeds((k,v)=>{data[k]=v;})));
const rpm={dummy:0,aliveActualValueRPMWheel:3},pressure={},temp={};
['FLH','FRH','RLH','RRH'].forEach(c=>{
    rpm['actualValueRPM'+(c==='FRH'?'wheel':'Wheel')+c]=5000;
    rpm['qualifierActualValueRPMWheel'+c]=1;
    pressure['actualValuePressureTyre'+c]=440;temp['actualValueTemperatureTyre'+c]=104;
});
signals.ActualValueRPMWheel(rpm);
assert.deepStrictEqual(data.rpm,straight.rpm);
for(const dummy of [1,13,14,15,undefined]){
    signals.ActualValueRPMWheel({...rpm,dummy});
    assert.strictEqual(data.rpm,null);
}
signals.ActualValueRPMWheel({...rpm,qualifierActualValueRPMWheelFRH:8});
assert.strictEqual(data.rpm,null);
signals.statusTyreTemperature(temp);signals.statusTyrePressure(pressure);
assert.strictEqual(data.bar,null);
signals.statusNewCurrentUnitsStatusExt({unitOfMeasurementAirPressure:'PSI',unitOfMeasurementTemperature:'F'});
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
const front=Buffer.alloc(2),rear=Buffer.alloc(11),vdc=Buffer.alloc(56);
front.writeUInt16BE(Math.round((32.2+89.99725342)/.00274658));
rear.writeUInt16BE(Math.round((90-2.7)/.002747));
assert.strictEqual(reads.rear[2](rear),null);
rear[2]=1;
assert(Math.abs(reads.rear[2](rear)+2.7)<.002);
assert(Math.abs(reads.front[2](front)-32.2)<.002);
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
preview(2,'comparison',{result:smaller.result(60000)});
preview(2,'advisory',{result:larger});

preview(0,'wheels',{speed:reads.speed[2](speedFrame),front:.1,rear:-.1,
    result:smaller.result(60000),bar:[3,3.1,3,2.9],temp:[18,17,14,15]});
preview(1,'dampers',{damper:reads.damper[2](vdc),peak:.736});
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
    const fake={0xdbe4:speedFrame,0xdbf5:Buffer.alloc(8),0x400f:vdc,0x58c6:front,0xdb33:rear};
    let text=[],speedCount=0,received=0;
    const ctx={
        app:{on(){}},settings:{get(){}},log:{info(){},warn(x){console.log(x);}},
        ui:{text(){},isVisible:()=>true,hasFocus:()=>ctx.focus,onVisible(){},onFocus(fn){focus=fn;},
            onClick(k,f){actions[k]=f;},visible(){},enabled(){},
            image(id,cv){
                frame=cv;painted++;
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
                if(did===0x58c6 && times.length>5)payload.writeUInt16BE(Math.round((14+89.99725342)/.00274658));
                setTimeout(()=>{
                    if(did===0xdbe4){speedCount++;received=Date.now();}
                    reply({udsResponse:[0,0,0,0,0,0,ecu,0,0,0x62,...v.udsData,...payload]});
                },12);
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
        await wait(2250);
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
        console.log('Mock TASU, 12ms replies:',events.length,'reads;',speedCount,'speed updates;',
            'span',times[times.length-1]-times[0],'ms;',seen[0],'ms from first speed reply to draw;',painted,'draws');
        assert(!events.some(e=>e[1]===0x400f));
        tap('WHEEL:1');
        await wait(550);
        assert(text.includes('0.594 A') && text.includes('11.32 V'));
        const before=events.length;
        vdc.writeUInt16BE(1200,36);
        await wait(500);
        assert(text.includes('1.200 A') && events.slice(before).every(e=>e[1]===0x400f));
        actions.BTN_NEXT();tick();assert(text.includes('Rolling circumference'));
        actions.BTN_NEXT();tick();assert(text.includes('Front left'));
        tap('WHEEL:home');
        const n=events.length;
        await wait(260);
        assert(text.includes('Wheels & xDrive') && closed===5 && events.length===n);
        tap('HOME:wheels');await wait(65);
        ctx.focus=false;focus('MAIN',false);
        const m=events.length;await wait(250);
        assert.strictEqual(events.length,m);
        assert.strictEqual(closed,10);
        console.log('Packaged entry, dial, touch, tab navigation, home and focus teardown passed');
    }finally{clearInterval(clock);ctx.focus=false;focus('MAIN',false);}
}
if(process.argv[3])integration(process.argv[3]).catch(e=>{console.error(e);process.exitCode=1;});
