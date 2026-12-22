'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {Recorder} = require('../kit/runtime/record');
const dir = path.join(__dirname,'../apps/cluster_light_keeper');
function load(name, deps) {
    const mod = {exports:{}};
    const source = fs.readFileSync(path.join(dir,name+'.js'),'utf8');
    vm.runInNewContext(source,{module:mod,__dirname:dir, require:id => {
        if (!(id in deps)) throw new Error('Unexpected dependency '+id);
        return deps[id];
    }});
    return mod.exports;
}

async function exercise(own) {
    let tick,frame,onFocus,touch,bookmark,layout,release,started=0,restored=0;
    const settings={}, buttons={}, labels={}, writes=[];
    const ctx = {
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
        './night-share':{publish:on=>writes.push(on)},
        './night-view':load('night-view',{'./kit/artwork':art}),
        './night-control':{create:()=>({
            valid:()=>true,pending:()=>started>restored,report:()=>[],clusterSkipped:()=>false,
            start:canWrite=>new Promise(resolve=>{
                started++;
                release=()=>{assert(!canWrite(),'wake cancels queued writes');resolve(true);};
            }),
            restore:async()=>{restored++;return true;}
        })}
    });
    load('main',{
        fs:{statSync(){throw Error('offline');}},'./kit/mgu':{run:app=>app.start(ctx)},
        './interface':require(path.join(dir,'interface')), './mini-preview':{},
        './g12':art.open(dir,'g12',0x435a000), './night-page':page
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
    hit('NIGHT','');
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
}
exercise(true).then(()=>exercise(false)).then(()=>console.log('Night Panel: favorite opt-in, wake, focus loss and fallback passed.'))
    .catch(e=>{ console.error(e);process.exitCode=1; });
