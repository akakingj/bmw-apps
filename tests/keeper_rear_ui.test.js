'use strict';

// Exercise the real app shell, targets, artwork and fallback bar. The controller
// is replaced at the vehicle boundary; its requests are tested separately.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const { Recorder, play } = require('../kit/runtime/record');
const { Canvas } = require('../kit/runtime/canvas');
const root = path.resolve(__dirname, '../apps/cluster_light_keeper');
const spec = require(root + '/app.json');
const buttons = spec.screens[0].buttons.map(([name]) => name);
if (process.argv[2]) fs.mkdirSync(process.argv[2],{recursive:true});

async function simulate(own) {
    const calls = [], events = {}, keys = {}, shown = {};
    let frame, tick, touch, focused = true, live = false, client, labels = [], now = 1000;
    const ctx = {
        spec, app: {on(key, fn) {events[key] = fn;}},
        settings: {get() {}}, log: {info() {}, warn() {}},
        loop(name, fps, fn) {tick = fn;}, hideButton() {},
        onTouch(fn) {touch=fn;}, onLayout(fn) {events.layout=fn;},
        ui: {
            isVisible: () => true, hasFocus: () => focused,
            onVisible(fn) {events.visible = fn;}, onFocus(fn) {events.focus = fn;},
            visible(id,on) {shown[id]=on;}, text() {}, enabled() {},
            image(id,cv) {frame=cv;},
            onClick(key,fn) {assert(buttons.includes(key)); keys[key]=fn;}
        },
        canvas(w,h) {
            const c=new Recorder(w,h);
            c.own=own;
            labels=[];
            const text=c.text.bind(c);
            c.text=(label,...args)=>{labels.push(label);return text(label,...args);};
            return c;
        }
    };
    class FakeRear {
        constructor() {
            client = this;
            this.state = {
                climate:{left:21.5,right:23,blower:4,on:true,auto:false,sync:true},
                left:{program:2,massage:1,heat:2,vent:0},right:{program:3,massage:2,heat:0,vent:1},
                shades:{frontRoof:'Partly open',rearRoof:'Closed'},
                lights:{left:false,right:true,cabin:null,ambient:true},
                lighting:{flexLight:'Online',ambientLight:'No service',comfort:'Online'},
                seatMotion:{active:false}, loungeSlot:null, screens:{right:'FULL_ON',focus:'RSE_SELECTION_RIGHT'}
            };
            for(const cmd of ['moveSeat','stopSeatMovement','setBlower','setClimateTemperature',
                'remote','setMassage','shade','roofShade','changeAmbient','setLight','setSeatClimate','recallSeatMemory','storeSeatMemory']) {
                this[cmd]=async (...args) => {assert(live);calls.push([cmd,...args]);};
            }
        }
        async loungeMode(...args) {
            assert(live);
            calls.push(['loungeMode',...args]);
            if (this.pending) return this.pending;
            const [on, slot] = args;
            this.state.loungeSlot = on && slot || null;
            return !on ? 'Returned to the passenger preset.' : slot ? 'Passenger M'+slot+' saved.' : 'Lounge without return.';
        }
        forgetLounge() {
            assert(live);
            calls.push(['forgetLounge']);
            if (this.refuseForget) throw Error('Cannot forget while moving');
            this.state.loungeSlot=null;
        }
        cancelLighting() {}
        async setActive(on) {live=on;}
    }
    const imports = {
        './kit/mgu':{run:app=>app.start(ctx)}, './interface':require(root+'/interface'),
        './kit/canvas':require('../kit/runtime/canvas'),
        './kit/pack':require('../kit/runtime/pack'), './kit/record':require('../kit/runtime/record'),
        './mini-preview':{}, './rear-control':{RearControl:FakeRear}, path, fs:{statSync(){throw Error('offline');}}
    };
    for(const file of ['rear-page','main']){
        const m = {exports:{}};
        vm.runInNewContext(fs.readFileSync(path.join(root,file+'.js'),'utf8'),{
            require:k=>imports[k], module:m, __dirname:root, Buffer, Date:class extends Date {static now(){return now;}}
        });
        imports['./'+file]=m.exports;
    }
    function draw(label) {
        tick();
        if (!own) return;
        const seen=new Set(), rects=[];
        for(const t of frame.targets){
            assert(!seen.has(t.key),t.key); seen.add(t.key);
            assert(t.x>=0 && t.x+t.w<=1600 && t.y>=0 && t.y+t.h<=520, t.key);
            assert(t.w>=56 && t.h>=56, 'Small touch area: '+t.key);
            for(const r of rects) {
                assert(t.x+t.w<=r.x || r.x+r.w<=t.x || t.y+t.h<=r.y || r.y+r.h<=t.y,
                    'Touch targets overlap: '+t.key+' and '+r.key);
            }
            rects.push(t);
        }
        if (!label || !process.argv[2]) return;
        const cv = new Canvas(frame.w,frame.h);
        play(frame.words(),cv);
        const prefix = label.startsWith('lounge-') ? '' : 'rear-';
        fs.writeFileSync(path.join(process.argv[2],prefix+label+'.png'),cv.png());
    }
    const find = id => {
        const t=frame.targets.find(v=>v.key===id);
        assert(t,id);
        return t;
    };
    const click=async (id, label)=>{now+=600;await (own?find(id).run:keys['BTN_'+id])();draw(label);};
    const loungeCalls=()=>calls.filter(([cmd])=>cmd==='loungeMode'||cmd==='forgetLounge');
    draw();
    assert(!client, 'rear services opened before navigation');
    await click('REAR','overview');
    assert(live && !calls.length);
    if(!own){
        assert(shown.BTN_NEXT && !shown.BTN_CHECK && !shown.BTN_GONG);
        await click('NEXT');
        await click('CHANGE');
        assert(shown.BTN_STOP && shown.BTN_CABIN);
        for(let i=0;i<4;i++) await click('NEXT');
        await click('CHANGE'); // Lounge on
        assert(labels.includes('Start without saving'));
        await click('NEXT');
        await click('CHANGE'); // M1
        assert(labels.includes('Overwrite M1 and start'));
        await click('CABIN'); // Back to picker
        assert(labels.includes('Start without saving'));
        await click('NEXT');
        await click('CHANGE');
        await click('CHANGE'); // Cancel is the initial focus on confirmation.
        assert(labels.includes('Lounge on'));
        assert.deepStrictEqual(loungeCalls(),[]);
        await click('CABIN');
        assert(!shown.BTN_STOP);
        // The last two targets after Lighting are the direct seat shortcuts.
        for (let i=0;i<3;i++) await click('PREV');
        await click('CHANGE');
        assert(labels.includes('Left reading light'));
        await click('NEXT');
        await click('CHANGE');
        assert.deepStrictEqual(calls.pop(), ['setLight','left',true]);
        await click('CABIN');
        await click('REAR');
        assert(!live);
        return;
    }
    const item = (id,label)=>click('REAR:'+id,label);
    await item('seat-left');
    assert(!frame.targets.some(t=>t.key==='REAR:part8'||t.key==='REAR:lounge0'));
    await item('page0');
    await item('seat-right');
    assert(frame.targets.some(t=>t.key==='REAR:part8'));
    await item('page1','climate');
    await item('right+');
    assert.deepStrictEqual(calls.pop(),['setClimateTemperature','right',24]);
    await item('blower7');
    assert.deepStrictEqual(calls.pop(),['setBlower',7]);
    await item('page2','seats');
    const rightHead = find('REAR:marker6');
    const rightArtwork = [...frame.images];
    assert.strictEqual(rightArtwork.length,1);
    const beforeMarker = calls.filter(([name])=>name==='moveSeat').length;
    await item('marker7','lumbar');
    assert(labels.includes('Firmer') && labels.includes('Softer'));
    assert.strictEqual(calls.filter(([name])=>name==='moveSeat').length,beforeMarker);
    await item('left','left');
    assert(!frame.targets.some(t=>t.key==='REAR:part8'));
    assert.strictEqual(frame.images.size,1,'Draw only the selected seat');
    assert(!frame.images.has(rightArtwork[0]),'Do not reuse the right seat on the left');
    assert(find('REAR:marker6').x<rightHead.x, 'Left seat must use mirrored controls');
    await item('marker6','head');
    assert(labels.includes('Raise') && labels.includes('Lower'));
    await item('move0');
    assert.deepStrictEqual(calls.pop(),['moveSeat','left','SEAT_ADJUSTMENT_HEADREST_UP',850,undefined]);
    await item('Recall2');
    assert.deepStrictEqual(calls.pop(),['recallSeatMemory','left',2]);
    await item('right');
    await item('lounge0','lounge-pick');
    assert(!frame.targets.some(t=>t.key==='REAR:move0'||t.key==='REAR:Save1'));
    const cancel=find('REAR:loungeCancel');
    const cancelX=cancel.x+44,cancelY=cancel.y+38;
    assert(!touch(1,cancelX,cancelY));
    await item('loungeM1');
    await item('loungeBack');
    await item('loungeM3');
    const staleConfirm=find('REAR:loungeConfirm');
    await item('loungeCancel');
    staleConfirm.run();
    const afterCancel=calls.length;
    const forward=find('REAR:move0');
    assert(cancelX>=forward.x && cancelX<forward.x+forward.w && cancelY>=forward.y && cancelY<forward.y+forward.h);
    touch(1,cancelX,cancelY); // Immediate second tap at Cancel now lies on Forward.
    await find('REAR:move0').run();
    assert.strictEqual(calls.length,afterCancel);
    assert.deepStrictEqual(loungeCalls(),[]);
    await item('lounge0');
    await item('loungeM2','lounge-confirm');
    const confirm=find('REAR:loungeConfirm');
    assert(labels.includes('Overwrite front passenger M2?'));
    await confirm.run(); // Immediate second tap must not overwrite.
    assert.deepStrictEqual(loungeCalls(),[]);
    now+=600;
    const first=confirm.run();
    await confirm.run();
    await first;
    draw('lounge-saved');
    assert.deepStrictEqual(loungeCalls(),[['loungeMode',true,2]]);
    assert(labels.includes('Passenger M2 saved.'));
    assert(labels.includes('Lounge off (M2)'));
    await item('page3');
    await item('page2');
    assert(labels.some(label=>label.includes('restores front passenger M2')));
    await item('lounge0','lounge-forget');
    assert(!frame.targets.some(t=>t.key==='REAR:loungeSkip'||t.key==='REAR:loungeM2'));
    await item('loungeCancel');
    await item('lounge1');
    assert.deepStrictEqual(calls.pop(),['loungeMode',false]);
    assert(labels.includes('Returned to the passenger preset.'));

    await item('lounge0');
    await item('loungeM3');
    await item('loungeConfirm');
    await item('lounge0');
    client.refuseForget=true;
    await item('loungeForget');
    assert(labels.includes('Cannot forget while moving'));
    assert.strictEqual(client.state.loungeSlot,3);
    client.refuseForget=false;
    await item('lounge0');
    await item('loungeForget');
    assert.strictEqual(client.state.loungeSlot,null);
    assert.deepStrictEqual(loungeCalls(),[['loungeMode',true,2],['loungeMode',true,3],['forgetLounge'],['forgetLounge']]);
    await item('lounge0');
    await item('loungeSkip');
    assert.deepStrictEqual(calls.pop(),['loungeMode',true]);
    assert(labels.includes('Lounge without return.'));

    await item('lounge0');
    await item('loungeM1');
    const lost=find('REAR:loungeConfirm');
    const beforeLoss=calls.length;
    focused=false;events.focus('MAIN',false);
    now+=1000;
    focused=true;events.focus('MAIN',true);draw();
    await lost.run();
    assert.strictEqual(calls.length,beforeLoss);
    assert(labels.includes('Lounge on'));

    let finish;
    client.pending=new Promise(resolve=>{finish=resolve;});
    await item('lounge0');
    const pending=item('loungeSkip');
    draw(); // pending command has returned the user to the seat screen
    await item('page1');
    assert(labels.includes('Rear blower'));
    finish('Late response');
    await pending;
    assert(!labels.includes('Late response'));
    client.pending=null;
    await item('page2');
    await item('part8');
    const t=find('REAR:move0'), x=t.x+5, y=t.y+5;
    assert(touch(1,x,y));
    assert.deepStrictEqual(calls.pop(),['moveSeat','right','SEAT_ADJUSTMENT_FOOTREST_SWING_OUT',30000,undefined]);
    draw();
    assert(touch(3,x,y));
    assert.deepStrictEqual(calls.pop(),['stopSeatMovement']);
    draw();
    assert(touch(1,x,y));
    assert(touch(2,x-20,y));
    assert.deepStrictEqual(calls.pop(),['stopSeatMovement']);
    draw();
    const before = calls.length;
    focused=false;events.focus('MAIN',false);
    assert(!live);
    t.run();
    focused=true;events.focus('MAIN',true);draw();
    assert(live && calls.length===before);
    await item('page3','massage');
    await item('intensity3');
    assert.deepStrictEqual(calls.pop(),['setMassage','right',3,3]);
    await item('page4','heating');
    await item('heat2');
    assert.deepStrictEqual(calls.pop(),['setSeatClimate','right','heat',2]);
    await item('page5','shades');
    await item('rear');
    assert.deepStrictEqual(calls.pop(),['shade','rear','toggle']);
    assert(labels.includes('Partly open') && labels.includes('Closed'));
    for (const end of ['front','rear']) {
        await item(end+'Roof');
        assert.deepStrictEqual(calls.pop(),['roofShade',end]);
    }
    await item('all0');
    assert.deepStrictEqual(calls.pop(),['shade','all','open']);
    await item('page7','lighting');
    assert(labels.includes('No data'));
    for (const which of ['left','right','cabin']) {
        await item(which+'On');
        assert.deepStrictEqual(calls.pop(),['setLight',which,true]);
        await item(which+'Off');
        assert.deepStrictEqual(calls.pop(),['setLight',which,false]);
    }
    client.state.lights = {left:null, right:null, cabin:null, ambient:true};
    Object.assign(client.state.lighting,{interior:true,brightness:127,colour:6});
    client.state.lighting.flexLight = 'No service';
    await item('page7','lighting-unavailable');
    assert(labels.includes('Roof switches') && labels.includes('50%'));
    assert(!frame.targets.some(t=>/^REAR:(left|right|cabin)(On|Off)$/.test(t.key)));
    await item('brightness1');
    assert.deepStrictEqual(calls.pop(), ['changeAmbient','brightness',1]);
    await item('colour0');
    assert.deepStrictEqual(calls.pop(), ['changeAmbient','colour',-1]);
    await item('ambientOff');
    assert.deepStrictEqual(calls.pop(),['setLight','ambient',false]);
    client.state.lights.ambient=false;
    await item('page7');
    assert(!frame.targets.some(t=>/^REAR:(brightness|colour)/.test(t.key)));
    await item('ambientOn');
    assert.deepStrictEqual(calls.pop(),['setLight','ambient',true]);
    client.state.lights.ambient=true;
    await item('page7');
    const oldAction=find('REAR:colour1').run;
    client.state.lighting.flexLight='Online';
    await item('page7');
    assert(labels.includes('Left reading light'));
    assert(!frame.targets.some(t=>t.key==='REAR:colour1'));
    const count=calls.length;
    await oldAction();
    assert.strictEqual(calls.length,count);
    await item('page6','screens');
    await item('left');
    await item('remoteUp');
    assert.deepStrictEqual(calls.pop(),['remote','direction','UP','left']);
    await item('page0');
    await click('DISPLAY');
    assert(!live);
    assert(!touch(1,x,y));
}
Promise.all([simulate(true),simulate(false)]).then(()=>{
    console.log('Cockpit Tools: seven rear sections, hit areas, seat markers, Lounge confirmation, hold, resume and native bar passed.');
}).catch(e=>{console.error(e);process.exitCode=1;});
