'use strict';

// THE 7's real app entry point and IPC client, with an in-memory helper.
// The read-only Park guard has its own transport-level tests.
const assert=require('assert');
const fs=require('fs');
const vm=require('vm');
const {EventEmitter}=require('events');
const {Recorder}=require('../kit/runtime/record');
const root='../apps/cluster_light_keeper/';
const source=name=>fs.readFileSync(require.resolve(root+name),'utf8');
const restartCode=source('green-restart.js'), mainCode=source('main.js');
const serviceCode=fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/restart-service'),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

function attachService(socket,clock) {
    const stdin=new EventEmitter(), ticket={}, sequence=[];
    stdin.setEncoding=encoding=>assert.strictEqual(encoding,'utf8');
    const guard={
        prepare(){sequence.push('prepare');return ticket;},
        restart(t,live){
            assert.strictEqual(t,ticket);
            assert(live());
            sequence.push('restart');
            return 'LOADED';
        }
    };
    const output={writeSync(fd,text){
        assert.strictEqual(fd,1);
        sequence.push(text);
        socket.emit('data',Buffer.from(text));
        return text.length;
    }};
    vm.runInNewContext(serviceCode,Object.assign({},clock,{
        process:{stdin,getuid:()=>0,exit:code=>sequence.push(code)},
        require:k=>k==='fs'?output:k==='./restart-guard'?guard:assert.fail('unexpected service import '+k)
    }));
    return {stdin,sequence};
}

function fixture(opts={}) {
    let active=true,time=10000,connections=0,checks=0,release;
    const status={version:'0.18.4',gong:'ready',greenInstance:'a'.repeat(24),
        greenEvent:{result:'pending'},alertsOff:true,phase:'watching',mini:true};
    const timers=new Map(),writes=[],socket=new EventEmitter();
    const clock={
        Date:{now:()=>time},
        setTimeout(fn,ms){timers.set(fn,time+ms);return fn;},
        clearTimeout(fn){timers.delete(fn);}
    };
    const service=opts.integrated && attachService(socket,clock);
    socket.destroy=()=>{socket.destroyed=true;};
    socket.write=data=>{
        assert(!socket.destroyed);
        writes.push(data);
        if (service) service.stdin.emit('data',data);
        return true;
    };
    const net={createConnection(path) {
        assert.strictEqual(path,'/run/mgu-cluster-light-keeper-restart/restart.sock');
        connections++;
        return socket;
    }};
    const parked={create:()=>async here=>{
        assert(here());
        checks++;
        if (opts.hold) await new Promise(resolve=>{release=resolve;});
        return {ok:!opts.moving,message:'Not in Park.',valid:()=>here()&&!opts.expired};
    }};
    const mod={exports:{}};
    vm.runInNewContext(restartCode,Object.assign({},clock,{
        module:mod,
        require:k=>k==='net'?net:k==='./restart-parked'?parked:assert.fail('unexpected import '+k),
    }));
    const api=mod.exports;
    const focused=()=>active;
    return {
        api,socket,status,writes,focused,dropFocus:()=>{active=false;},
        press:()=>api.restart({},()=>status,focused),
        ready:()=>{socket.emit('connect');if (!service) socket.emit('data',Buffer.from('READY\n'));},
        data:s=>socket.emit('data',Buffer.from(s)),release:()=>release(),
        advance(ms) {
            time+=ms;
            for(const [fn,at] of timers) if(at<=time) fn();
        },
        check(expected,verified=1) {
            assert.deepStrictEqual(writes,expected);
            assert.strictEqual(checks,verified);
            assert.strictEqual(connections,expected.length?1:0);
            assert.strictEqual(timers.size,0);
            if (connections) assert(socket.destroyed);
            if (service) assert.deepStrictEqual(service.sequence,['prepare','READY\n','restart','LOADED\n',0]);
        }
    };
}
const checked=['CHECK\n'],sent=checked.concat('RESTART\n');

async function button(own,loseFocus) {
    const f=fixture({hold:true,integrated:!loseFocus});
    const buttons={},enabled={},texts={},visible={};
    let tick,frame,onFocus;
    const ctx={
        app:{on(){}},settings:{get(){}},hideButton(){},onLayout(){},onTouch(){},loop(id,fps,fn){tick=fn;},
        canvas(w,h){
            const cv=new Recorder(w,h);
            cv.own=own;
            cv.labels=[];
            const draw=cv.text.bind(cv);
            cv.text=(v,...a)=>{cv.labels.push(v);return draw(v,...a);};
            return cv;
        },
        ui:{
            isVisible:f.focused,hasFocus:f.focused,onFocus(fn){onFocus=fn;},onVisible(){},
            onClick(k,fn){buttons[k]=fn;},image(k,v){frame=v;},
            visible(k,v){visible[k]=v;},enabled(k,v){enabled[k]=v;},text(k,v){texts[k]=v;}
        }
    };
    const imports=Object.assign({},require('./keeper_home_fixture'),{
        fs:{statSync:()=>({size:300}),readFileSync:()=>JSON.stringify(f.status)},
        './kit/mgu':{run:app=>app.start(ctx)},'./green-restart':f.api,
        './interface':require(root+'interface'),'./mini-preview':{},
        './wheel-motion':{create:()=>({tick(){},stop(){},draw(){}})}
    });
    vm.runInNewContext(mainCode,{require:k=>imports[k]});
    buttons.BTN_VIEW();buttons.BTN_VIEW();tick();
    assert(visible.BTN_CHANGE && enabled.BTN_CHANGE);
    assert.strictEqual(texts.BTN_CHANGE,'Restart Cluster Functions');
    const press=own?frame.targets.find(t=>t.key==='RESTART_CLUSTER_FUNCTIONS').run:buttons.BTN_CHANGE;
    const pending=press();
    buttons.BTN_CHANGE(); // duplicate press during the precheck
    tick();
    assert(!enabled.BTN_CHANGE && !enabled.BTN_TEST);
    f.ready();
    assert.deepStrictEqual(f.writes,checked);
    if (loseFocus) {
        f.dropFocus();
        onFocus('MAIN',false);
        assert(f.socket.destroyed,'focus loss must immediately close the precheck');
    }
    f.release();
    await flush();
    await pending;
    tick();
    if (!loseFocus) assert(enabled.BTN_CHANGE && frame.labels.some(v=>/POC loaded/.test(v)),frame.labels.join(' '));
    f.check(loseFocus?checked:sent);
}

(async()=>{
    for (const own of [true,false]) {
        await button(own,false);
        await button(own,true);
    }
    for (const change of [{gong:'unsupported'},{greenInstance:'old'},{greenInstance:null}]) {
        const f=fixture();
        Object.assign(f.status,change);
        assert.match(await f.press(),/compatible/i);
        f.check([],0);
    }
    for (const [code,expected] of Object.entries({
        BUSY:/progress/i,OFF:/not running/i,GUARD:/iDrive sleep/i,COOLDOWN:/10 minutes/,
        PATCH:/compatible/i,FAILED:/not confirmed/i,STOPPED:/stopped/i,
        RUNNING:/POC load not confirmed/i,LOADED:/POC loaded/i
    })) {
        const f=fixture(),pending=f.press();
        f.socket.emit('connect');
        const precheck=['BUSY','OFF','GUARD','COOLDOWN','PATCH'].includes(code);
        if (!precheck) {
            f.advance(5900);
            f.data('RE');f.data('ADY\n');
            f.advance(4400);
            await flush();
            f.advance(14900);
        }
        f.data(code);f.data('\n');
        assert.match(await pending,expected);
        f.check(precheck?checked:sent,precheck?0:1);
    }
    for (const opts of [{moving:true},{expired:true},{changed:true},{updated:true},{cancelled:true}]) {
        const f=fixture(opts),pending=f.press();
        f.ready();
        if(opts.changed) f.status.greenInstance='b'.repeat(24);
        if(opts.updated) f.status.version='0.18.5';
        if(opts.cancelled) f.dropFocus();
        assert(!/restarted/i.test(await pending));
        f.check(checked);
    }
    for (const data of ['RUNNING\n','LOADED\n','STOPPED\n','READY\nLOADED\n','READY\r\n','READY\n\n','X'.repeat(40)]) {
        const f=fixture(),pending=f.press();
        f.socket.emit('connect');
        f.data(data);
        assert.match(await pending,/failed/i);
        f.check(checked,0);
    }
    for (const condition of ['precheck timeout','Park timeout','duplicate READY','drop','error','timeout']) {
        const f=fixture({hold:true}),pending=f.press();
        if (condition==='precheck timeout') {
            f.socket.emit('connect');
            f.advance(6000);
            f.data('READY\n');
            assert.match(await pending,/failed/i);
            f.check(checked,0);
            continue;
        }
        f.ready();
        if (condition==='Park timeout') f.advance(5000);
        if (condition==='duplicate READY') f.data('READY\n');
        f.release();
        await flush();
        if (condition==='drop') f.socket.emit('close');
        if (condition==='error') f.socket.emit('error',Error('lost reply'));
        if (condition==='timeout') f.advance(15000);
        f.data('LOADED\n'); // a late success cannot change a failed result
        assert.match(await pending,/not confirmed|failed/i);
        f.check(['Park timeout','duplicate READY'].includes(condition)?checked:sent);
    }
    console.log('Cluster Functions restart: touch, native bar, foreground Park guard, protocol and deadlines passed.');
})().catch(err=>{console.error(err);process.exitCode=1;});
