'use strict';

// Two isolated app contexts. The only IPC is the two in-memory 64-byte
// slots. Run the shipped UI handlers and the real patched GreenLight class.
const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const path=require('path');
const {Recorder}=require('../kit/runtime/record');
const patch=require('../components/cluster-light-keeper-helper/files/green-patch');
const app='../apps/cluster_light_keeper/';
const read=name=>fs.readFileSync(require.resolve(app+name),'utf8');
const version='0.18.4', token='0123456789abcdef01234567', other='a'.repeat(24);
const original=path.resolve(__dirname,process.argv[2]||'../work/green-0823/robertn_waze_cluster@'+version,'javascript/green_light.js');
const request='/run/mgu-cluster-light-keeper-green', reply=request+'-reply';
const record=(id,at)=>'G:'+id+':'+at+':'+at;
const restartCode=read('green-restart.js'), mainCode=read('main.js');
function load(code,env) {
    const mod={exports:{}};
    vm.runInNewContext(code,Object.assign({module:mod,Buffer},env));
    return mod.exports;
}

async function fixture(code,o={}) {
    const slots={[request]:'',[reply]:''}, writes=[], forbidden=[], intervals=new Set();
    const status={gong:'ready',mini:true,greenInstance:token,version,phase:'watching',pinned:true};
    let time=1700000000000, installed=!!o.install, watcher, watches=0, notifications=0, speed=0;
    let starts=0, stops=0, checks=0, cameras=0, responses=0, focused=true;
    const DateMock=class extends Date {static now(){return time;}};
    const deny=key=>{forbidden.push(key);throw Error('Not available: '+key);};
    function files(owner) {
        return {
            constants:fs.constants,
            openSync(file,flags) {
                if (!(file in slots) || ((flags&fs.constants.O_WRONLY) && file!==owner)) return deny(file);
                assert(flags&fs.constants.O_NOFOLLOW || !fs.constants.O_NOFOLLOW);
                return file;
            },
            fstatSync(){return {isFile:()=>true,nlink:1,mode:o.badMode?0o666:0o644};},
            writeSync(file,data,off,len,pos) {
                assert.strictEqual(file,owner);
                assert.deepStrictEqual([off,len,pos],[0,64,0]);
                const text=data.toString('ascii').trim();
                if (text) writes.push({file,text});
                if (!o.dropAck || file!==reply) slots[file]=text;
                return len;
            },
            readSync(file,data) { return data.write(slots[file].padEnd(64)); },
            closeSync(){},
            lstatSync(file) {
                if (file!=='/var/opt/mgu-deploy/lock') return deny(file);
                if (!installed) throw Object.assign(Error('no lock'),{code:'ENOENT'});
                return {};
            },
            watchFile(file,opts,fn) {
                if (owner!==reply || file!==request) return deny(file);
                watcher=fn; watches++;
            },
            writeFileSync(file) {
                if (owner!==reply || !file.endsWith('/the7-green.json')) deny(file);
            }
        };
    }
    const {GreenLight}=load(code,{
        Date:DateMock,__dirname:'/cluster/javascript',
        require:k=>k==='events'?require(k):k==='fs'?files(reply):deny(k),
        setInterval(fn){const id={fn}; intervals.add(id); starts++;return id;},
        clearInterval(id){assert(intervals.delete(id));stops++;}
    });
    const host=new GreenLight({
        signals:{
            async watch(){responses++;return {available:true};},
            async proxy(name){return {name};},
            async on(){cameras++;},
            async call(){deny('no sound or vehicle actions during reload');}
        },
        now:DateMock.now,speed:()=>speed,log:{info(){},warn(){}}
    });
    await host.start();
    const first=host.timer;
    time+=500;
    async function notify() {
        notifications++;
        if (o.installLate) installed=true;
        if (o.moving) speed=1;
        if (o.noSpeed) speed=null;
        if (o.busy) host.state={go:true};
        if (o.delayed) time+=500;
        if (!o.dropped) {
            await watcher();
            await watcher(); // duplicate filesystem event must not restart twice
        }
    }
    const guard={create:()=>async active=>{
        checks++;
        if (o.changed) status.greenInstance=other;
        if (o.leave) focused=false;
        return {ok:!o.denied,message:'Not parked.',valid:()=>active()&&!o.expired};
    }};
    const restart=load(restartCode,{
        Date:DateMock,require:k=>k==='fs'?files(request):k==='./restart-parked'?guard:deny(k),
        setTimeout(resolve,ms) {
            time+=ms;
            if (!notifications && time>=1700000000700) notify().then(resolve);
            else resolve();
        }
    });
    function check(expected) {
        assert.deepStrictEqual(forbidden,[]);
        assert.strictEqual(stops,expected);
        assert.strictEqual(starts,1+expected);
        assert.strictEqual(host.timer!==first,!!expected);
        assert(intervals.has(host.timer));
        assert.deepStrictEqual([intervals.size,watches,cameras,responses],[1,1,1,1]);
    }
    const active=()=>focused;
    return {slots,status,writes,host,check,active,notify,now:DateMock.now,checks:()=>checks,restart,
        press:()=>restart.restart({},()=>Object.assign({},status),active)};
}

async function button(source,own) {
    const f=await fixture(source);
    const buttons={},enabled={},texts={},visible={};
    let tick,frame;
    const ctx={
        app:{on(){}},settings:{get(){}},hideButton(){},onLayout(){},onTouch(){},loop(id,fnRate,fn){tick=fn;},
        canvas(w,h){
            const cv=new Recorder(w,h);
            cv.own=own;
            cv.labels=[];
            const draw=cv.text.bind(cv);
            cv.text=(v,...a)=>{cv.labels.push(v);return draw(v,...a);};
            return cv;
        },
        ui:{
            isVisible:f.active,hasFocus:f.active,onFocus(){},onVisible(){},
            onClick(k,fn){buttons[k]=fn;},image(k,v){frame=v;},
            visible(k,v){visible[k]=v;},enabled(k,v){enabled[k]=v;},text(k,v){texts[k]=v;}
        }
    };
    const imports=Object.assign({},require('./keeper_home_fixture'),{
        fs:{statSync:()=>({size:300}),readFileSync:()=>JSON.stringify(f.status)},
        './kit/mgu':{run:app=>app.start(ctx)},'./green-restart':f.restart,
        './interface':require(app+'interface'),'./mini-preview':{},
        './wheel-motion':{create:()=>({tick(){},stop(){},draw(){}})}
    });
    load(mainCode,{require:k=>imports[k]});
    buttons.BTN_VIEW();buttons.BTN_VIEW();tick();
    assert(visible.BTN_CHANGE && enabled.BTN_CHANGE && /restart/i.test(texts.BTN_CHANGE));
    const press=own?frame.targets.find(t=>t.key==='RESTART_GREEN').run:buttons.BTN_CHANGE;
    const pending=press();
    buttons.BTN_CHANGE(); // user pressed twice before receiving a reply
    tick();
    assert(!enabled.BTN_CHANGE && !enabled.BTN_TEST);
    await pending;
    tick();
    assert(enabled.BTN_CHANGE && frame.labels.some(v=>/restarted/i.test(v)),frame.labels.join(' '));
    assert.strictEqual(f.checks(),1);
    assert.deepStrictEqual(f.writes.map(w=>w.file),[request,reply]);
    assert.strictEqual(f.writes[1].text,f.writes[0].text+':ok');
    assert.strictEqual(f.slots[request],'');
    f.check(1);
}

(async()=>{
    if (!fs.existsSync(original)) return console.log('SKIP: supply an unpacked Cluster Functions '+version+' directory.');
    const built=patch.build(version,fs.readFileSync(original,'utf8'),token);
    assert(built && built.token===token);
    const code=built.next;
    await button(code,true);
    await button(code,false);
    for (const opts of [{denied:true},{expired:true},{changed:true},{leave:true},{install:true},{badMode:true}]) {
        const f=await fixture(code,opts);
        assert(!/restarted/i.test(await f.press()));
        assert.deepStrictEqual(f.writes,[]);
        f.check(0);
    }
    for (const opts of [{moving:true},{noSpeed:true},{busy:true},{installLate:true}]) {
        const f=await fixture(code,opts);
        assert.match(await f.press(),/busy/i);
        assert.strictEqual(f.slots[request],'');
        f.check(0);
    }
    for (const opts of [{dropped:true},{delayed:true},{dropAck:true}]) {
        const f=await fixture(code,opts);
        f.slots[reply]=record(other,f.now())+':ok';
        assert.match(await f.press(),/no reply/i);
        assert.strictEqual(f.slots[request],'');
        f.check(opts.dropAck?1:0);
    }
    const x=await fixture(code);
    for (const invalid of ['G:invalid',record(other,x.now()),record(token,x.now()-480),
        record(token,x.now()+1),record(token,x.now()).slice(0,-1)+'1']) {
        x.slots[request]=invalid;
        await x.notify();
        x.check(0);
        assert.deepStrictEqual(x.writes,[]);
    }
    console.log('Green light: THE 7 touch and native button, real patched Cluster Functions '+version+
        ', one restart, matching acknowledgement, blocked/stale/dropped requests passed.');
})().catch(err=>{console.error(err);process.exitCode=1;});
