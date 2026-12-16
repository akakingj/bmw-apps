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

async function simulate(own) {
    const calls = [], events = {}, keys = {}, shown = {};
    let frame, tick, touch, focused = true, live = false, client;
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
        canvas(w,h) {const c=new Recorder(w,h);c.own=own;return c;}
    };
    class FakeRear {
        constructor() {
            client = this;
            this.state = {
                climate:{left:21.5,right:23,blower:4,on:true,auto:false,sync:true},
                left:{program:2,massage:1,heat:2,vent:0},right:{program:3,massage:2,heat:0,vent:1},
                seatMotion:{active:false}, screens:{right:'FULL_ON',focus:'RSE_SELECTION_RIGHT'}
            };
            for(const cmd of ['moveSeat','stopSeatMovement','setBlower','setClimateTemperature',
                'remote','setMassage','shade','setSeatClimate','recallSeatMemory','storeSeatMemory']) {
                this[cmd]=async (...args) => {assert(live);calls.push([cmd,...args]);};
            }
        }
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
            require:k=>imports[k], module:m, __dirname:root, Buffer
        });
        imports['./'+file]=m.exports;
    }
    function draw(label) {
        tick();
        if (!own) return;
        const seen=new Set();
        for(const t of frame.targets){
            assert(!seen.has(t.key),t.key); seen.add(t.key);
            assert(t.x>=0 && t.x+t.w<=1600 && t.y>=0 && t.y+t.h<=520, t.key);
        }
        if (!label || !process.argv[2]) return;
        const cv = new Canvas(frame.w,frame.h);
        play(frame.words(),cv);
        fs.writeFileSync(path.join(process.argv[2],'rear-'+label+'.png'),cv.png());
    }
    const find = id => {
        const t=frame.targets.find(v=>v.key===id);
        assert(t,id);
        return t;
    };
    const click=async (id, label)=>{await (own?find(id).run:keys['BTN_'+id])();draw(label);};
    draw();
    assert(!client, 'rear services opened before navigation');
    await click('REAR','overview');
    assert(live && !calls.length);
    if(!own){
        assert(shown.BTN_NEXT && !shown.BTN_CHECK && !shown.BTN_GONG);
        await click('NEXT');
        await click('CHANGE');
        assert(shown.BTN_STOP && shown.BTN_CABIN);
        await click('CABIN');
        assert(!shown.BTN_STOP);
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
    await item('left','left');
    assert(!frame.targets.some(t=>t.key==='REAR:part8'));
    await item('Recall2');
    assert.deepStrictEqual(calls.pop(),['recallSeatMemory','left',2]);
    await item('right');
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
    console.log('Cockpit Tools: six rear sections, hold, slide-off, resume, touch and native bar passed.');
}).catch(e=>{console.error(e);process.exitCode=1;});
