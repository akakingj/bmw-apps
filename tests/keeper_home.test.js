'use strict';
const assert=require('assert');
const fs=require('fs');
const path=require('path');
const {Recorder,play}=require('../kit/runtime/record');
const {Canvas}=require('../kit/runtime/canvas');
const {'./home':home,'./g12':g12}=require('./keeper_home_fixture');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

async function run(){
    let reads=0,closed=0,release,screen,dirty;
    const display={own:()=>true,_focus(p){this.focusKey=p.k;}};
    const ctx={display,signals:{async proxy(iface){
        assert(iface.endsWith('climate.Climate'));
        return {async getValue(field){
            reads++;
            if(reads===1)return new Promise(resolve=>{release=resolve;});
            if(field==='statusACFond2')throw Error('legacy');
            return {statusDisplayTemperatureLeftHandAirConditioningRearCompartment:21.5,
                statusDisplayTemperatureRightHandAirConditioningRearCompartment:23};
        },shutdown(){closed++;}};
    }}};
    const cfg={speed:'compact',feather:128,health:true,dpf:true,regen:true};
    const nav=home.create(ctx,g12.tour,()=>{},()=>{dirty=true;});
    function render(time){
        nav.tick(time,true);
        dirty=false;
        const cv=new Recorder(1600,520);
        cv.own=true;
        const words=[],text=cv.text.bind(cv);
        cv.text=(v,...args)=>{words.push(v);return text(v,...args);};
        nav.render(cv,cfg,{gong:'ready',mini:true});
        assert.strictEqual(cv.targets.length,6);
        assert.strictEqual(cv.images.size,1);
        screen=cv;
        return words;
    }
    function preview(name){
        if(!process.argv[2])return;
        const c=new Canvas(1600,520);
        play(screen.words(),c);
        fs.writeFileSync(path.join(process.argv[2],name+'.png'),c.png());
    }
    render(0);
    const targets=screen.targets;
    assert.strictEqual(new Set(targets.map(t=>t.key)).size,6);
    for(const [i,t] of targets.entries()){
        assert(t.x >= 0 && t.y >= 0 && t.x+t.w <= 1600 && t.y+t.h <= 520, t.key+' outside frame');
        for(const other of targets.slice(i+1)){
            assert(t.x+t.w<=other.x || other.x+other.w<=t.x || t.y+t.h<=other.y || other.y+other.h<=t.y,
                t.key+' overlaps '+other.key);
        }
    }
    preview('driver');
    display.focusKey='tgt:HOME:climate';
    render(100);
    render(310);
    assert.strictEqual(reads,0);
    render(460);
    await flush();
    assert.strictEqual(reads,1);
    display.focusKey='tgt:HOME:wheels';
    render(520);
    release({statusTemperatureTarget2TierDR:50,statusTemperatureTarget2TierPS:48});
    await flush();
    assert(!dirty && closed===1,'late read should close without repaint');
    display.focusKey='tgt:HOME:climate';
    assert(!render(600).includes('25°C'));
    render(1000);
    await flush();
    const words=render(1100);
    assert(words.includes('21.5°C') && words.includes('23°C') && closed===2);
    preview('rear');
    display.focusKey='tgt:HOME:batteries';
    for(let n=0;n<4;n++)render(1200+n*100);
    preview('vehicle');
    const shortcuts=[];
    const taps=home.create(ctx,g12.tour,route=>shortcuts.push(route[0]),()=>{});
    taps.touch(1,453,336);
    taps.touch(3,188,336);
    assert.deepStrictEqual(shortcuts,[]);
    taps.touch(1,453,336);
    taps.touch(3,453,337);
    assert.deepStrictEqual(shortcuts,['wheels']);
    nav.stop();
    display.focusKey=null;
    render(1700);
    assert.strictEqual(display.focusKey,'tgt:HOME:batteries');
    console.log('Home: dial, artwork, climate fallback, stale results and focus restoration passed.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
