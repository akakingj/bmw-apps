'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {Recorder} = require('../kit/runtime/record');
const dir = path.join(__dirname,'../apps/cluster_light_keeper');
function load(name, deps, clock=Date) {
    const mod = {exports:{}};
    const source = fs.readFileSync(path.join(dir,name+'.js'),'utf8');
    vm.runInNewContext(source,{module:mod,Date:clock,__dirname:dir, require:id => {
        if (!(id in deps)) throw new Error('Unexpected dependency '+id);
        return deps[id];
    }});
    return mod.exports;
}

async function exercise(own) {
    let tick,frame,onFocus,touch,bookmark,layout,release,started=0,restored=0;
    const settings={}, buttons={}, labels={}, writes=[];
    const ctx = {
        spec:{config:{nightPanel:true}}, // Exercise the dormant module without enabling it in production.
        app:{on(){}},
        ui:{
            isVisible:()=>true, hasFocus:()=>true, onVisible(){}, onFocus(fn){onFocus=fn;},
            enabled(){}, visible(){}, text(k,v){labels[k]=v;}, onClick(k,f){buttons[k]=f;},
            image(k,cv){frame=cv;}
        },
        settings:{get:k=>settings[k], set:(k,v)=>settings[k]=v},
        onLayout(fn){layout=fn;},onTouch(fn){touch=fn;},onBookmark(fn){bookmark=fn;},
        hideButton(){}, loop(k,fps,fn){tick=fn;},
        canvas(w,h){return Object.assign(new Recorder(w,h),{own,chrome:{}});}
    };
    const art = require('../kit/runtime/artwork');
    const page=load('night-page',{
        './night-share':{publish:on=>{writes.push(on);return true;},feedback:k=>k==='cluster'?'map':'dim'},
        './night-view':load('night-view',{'./kit/artwork':art}),
        './night-control':{create:()=>({
            valid:()=>true,pending:()=>started>restored,report:()=>[],clusterSkipped:()=>false,
            applied:()=>[],status:()=>({}),
            start:(canWrite,custom)=>new Promise(resolve=>{
                assert(custom,'let Ambient Config handle the scene');
                started++;
                release=()=>{assert(!canWrite(),'wake cancels queued writes');resolve(true);};
            }),
            restore:async()=>{restored++;return true;}
        })}
    });
    load('main',{
        fs:{statSync:()=>({size:100}),readFileSync:()=>JSON.stringify({
            display:{phase:'ready',night:!!settings.nightCluster},ambient:{phase:'ready'}})},
        './kit/mgu':{run:app=>app.start(ctx)},
        './interface':require(path.join(dir,'interface')), './mini-preview':{},
        './green-restart':require(path.join(dir,'green-restart')),
        ...require('./keeper_home_fixture'), './night-page':page
    });
    const hit=(key,button)=>{
        if (own) frame.targets.find(t=>t.key===key).run();
        else buttons['BTN_NIGHT'+button]();
        tick();
    };
    tick();
    bookmark();tick();
    assert.strictEqual(started,0,'favorite behavior requires opt-in');
    assert.deepStrictEqual(writes,[]);
    buttons.BTN_NIGHT();tick();
    assert.strictEqual(labels.BTN_NIGHT_TOGGLE,'Connect apps');
    hit('NIGHT:activate','_TOGGLE');
    assert.strictEqual(settings.nightCluster,true);
    assert.strictEqual(settings.keeperExtras,undefined,'must not opt the driver into DPF cards');
    assert.strictEqual(started,0,'setup does not blank or write');
    hit('NIGHT:shortcut','_SHORTCUT');
    hit('NIGHT:favorite','_TOGGLE');
    assert.strictEqual(settings.nightFavorite,true);
    assert.strictEqual(started,0);
    hit('NIGHT:back','_SHORTCUT');
    hit('NIGHT:back','');
    for (const reason of ['bookmark','wake','blur']) {
        bookmark(); tick();
        layout(); tick();
        assert.strictEqual(writes[writes.length-1],true);
        assert.strictEqual(started,restored+1);
        assert.strictEqual(!!frame.chrome.dark,own);
        if (!own) assert.strictEqual(labels.BTN_NIGHT_TOGGLE,'Wake');
        if (reason==='bookmark') bookmark();
        else if (reason==='blur') onFocus('MAIN',false);
        else if (own) { assert(touch(1,33,250));assert(touch(3,33,250)); }
        else buttons.BTN_NIGHT_TOGGLE();
        tick();
        assert(!frame.chrome.dark);
        assert.strictEqual(writes[writes.length-1],false,'restore map before delayed cabin readback');
        assert.strictEqual(restored,started-1,'wait for in-flight changes');
        release();
        await new Promise(resolve=>setImmediate(resolve));
        assert.strictEqual(restored,started);
        onFocus('MAIN',true);tick();
        assert.strictEqual(labels.BTN_NIGHT_TOGGLE,'Activate');
    }
    hit('NIGHT:shortcut','_SHORTCUT');
    hit('NIGHT:disconnect','');
    assert.strictEqual(settings.nightCluster,false);
    assert.strictEqual(labels.BTN_NIGHT_TOGGLE,'Connect apps');
}
async function checkFeedback() {
    let now=1800000000000;
    for (const [map,scene,applied,expected] of [
        ['','',['hud','rear'],false],['quiet','stock',[],false],
        ['warning','error',['ambient'],false],['waiting','dim',[],true],
        ['map','',[],true],['','',['cluster'],true],['','stock',['ambient'],true]
    ]) {
        let sent=false,restores=0,model,drop=false;
        const page=load('night-page',{
            './night-share':{publish:on=>{sent=on;return true;},feedback:k=>drop?'':k==='cluster'?map:scene},
            './night-control':{create:()=>({
                valid:()=>true,pending:()=>false,applied:()=>applied,status:()=>({cluster:'Layout protected'}),
                start:async()=>true,restore:async()=>{restores++;return true;}
            })},
            './night-view':{draw:(cv,m)=>{model=m;}}
        },{now:()=>now}).createNightPage({settings:{get:()=>true}},()=>true,()=>{},()=>{},
            ()=>({ambient:{phase:'ready'},display:{phase:'ready',night:true}}));
        page.toggle();
        assert.strictEqual(page.bar()[0],'Cancel','never start by hiding the CID');
        now+=1250;page.tick();
        await new Promise(resolve=>setImmediate(resolve));
        now+=3500;page.tick();
        assert.strictEqual(sent,expected);
        assert.strictEqual(page.bar()[0]==='Wake',expected);
        if (expected) {
            if (scene==='dim'||map==='map') {
                drop=true;
                now+=2600;page.tick();
                assert(!sent,'stale host acknowledgements cannot sustain a black CID');
            } else page.toggle();
        }
        await new Promise(resolve=>setImmediate(resolve));
        assert.strictEqual(restores,1);
        page.render({});
        assert.strictEqual(model.heading,'Last activation');
        if (!expected) assert.strictEqual(model.lines[0],'Night Panel stopped.');
        assert(model.values.some(x=>x[1]==='Layout protected'));
    }
}
exercise(true).then(()=>exercise(false)).then(checkFeedback).then(()=>console.log('Night Panel: opt-in, wake, fallback, confirmation gate and failed activation recovery passed.'))
    .catch(e=>{ console.error(e);process.exitCode=1; });
