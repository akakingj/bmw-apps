'use strict';
// Entirely synthetic /proc, filesystem, Store and process. Never send a real
// signal, invoke a checker on this computer, or start a vehicle connection.
const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path').posix;
const source=fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/restart-guard'),'utf8');
const manager='/usr/lib/oap-mainapp/src/main.js', management='/usr/lib/oap-mainapp/src/AppManagement/AppManagement.js';
const home='/var/opt/public/oap/oap_12212', script=home+'/source/javascript/app.js';
const caller=12224, token='a'.repeat(24), version='0.18.4';
const checker='a6b398dc22455aa0953b9f7662101f382bb24c69f3b20eee2bf6ceed7da2d40d';

function setup(o) {
    const signals=[],actions=[],mod={exports:{}};
    const p={registry:'registry',status:'status',deployLock:'install',oap:'/var/opt/public/oap'};
    let time=1700000000000,uid=0,cooling=!!o.cool,blocked=false;
    const run={
        44:[12201,manager,2000],66:[caller,'/another.js',4000],
        77:[12212,script,8000]
    };
    if(o.multiple)run[78]=run[77];
    if(o.other)run[77][0]=12223;
    if(o.script)run[77][1]+='.other';
    if(o.noManager)delete run[44];
    const payload={version:'1.8.1',unit:'ID7',command:'check',state:'patched',restartNeeded:false,
        mainapp:'8.3.2',mainappVersion:'8.3.2-pr-793.1',changed:false,
        files:[manager,management].map(file=>({path:file,state:'patched'})),
        edits:['helper:CorruptAppsHandler','crash-gate','crash-count'].map(id=>({
            id,file:'main',required:true,found:1,expected:1,result:'applied'}))};
    const pkg={name:'robertn_waze_cluster',main:'javascript/app.js',mguLocalOnly:true,mguAppStartType:'autostart',version};
    const state={greenInstance:token,gong:'ready',version};
    const stat={isFile:()=>true,isDirectory:()=>true,isSocket:()=>true,nlink:1,mode:0o644,size:120,
        mtimeMs:time-(o.stale?100:380000),uid:0};
    const fail=()=>{throw Object.assign(Error('missing'),{code:'ENOENT'});};
    const files={
        realpathSync:x=>x,statSync(file) {
            if(file===p.oap)return {gid:7000};
            if(file.startsWith('/proc/'))return {uid:run[file.split('/')[2]][0]};
            return stat;
        },
        lstatSync(file) {
            if(o.mount && file==='/var/opt/mgu-deploy/main.js') return Object.assign({},stat,{ino:22});
            if(file==='install')return blocked?stat:fail();
            if(file.endsWith('restart.sock'))return {isSocket:()=>true,uid:caller,mode:0o600};
            return stat;
        },
        readdirSync:()=>Object.keys(run),
        readFileSync(file) {
            if(file==='/proc/uptime')return '200 400';
            if(file==='/etc/group')return 'mgu_persist:x:7000:\n';
            const [, ,pid,name]=file.split('/'),[id,cmd,ticks]=run[pid]||fail();
            if(name==='stat')return pid+' (node) S '+'0 '.repeat(18)+ticks;
            if(name==='status')return 'Uid:\t'+[id,id,id,id].join('\t')+'\n';
            if(name==='cmdline')return '/usr/bin/node\0'+cmd+'\0';
            throw Error(file);
        },
        writeFileSync(file,value,opts) {
            assert.strictEqual(uid,0); assert.strictEqual(opts.flag,'wx');
            assert.strictEqual(file,'/run/mgu-cluster-light-keeper-restart/last.999');
        },
        renameSync(){cooling=true;}
    };
    const marker=()=>({pid:o.oldReceipt?77:85,token,at:Math.floor(time/1000)});
    const keeper={
        locations:()=>p,keeperPackage:()=>({uid:caller,version:'0.9.3'}),
        target:()=>({uid:12212,version,compatible:true,gongSource:home+'/source/javascript/green_light.js',
            settings:home+'/data/settings.json',gongSchema:'schema'}),
        fileSnapshot(file) {
            if(file.endsWith('/last'))return cooling?{st:stat,raw:Buffer.from(String(time-5000))}:null;
            const data=file.endsWith('mgu-deploy-inplace.json')?{pid:o.wrongPid?999:44,start:1700000000000-180000,state:o.busy?'running':'done'}:
                file==='registry'?{userId:12212}:file==='status'?state:file.endsWith('package.json')?pkg:
                file.endsWith('the7-green.json')?marker():file==='schema'?{}:null;
            return {st:file.endsWith('the7-green.json')?{uid:12212}:stat,raw:Buffer.from(data?JSON.stringify(data):'source')};
        },gongSchemaSupported:()=>true
    };
    const proc={
        pid:999,hrtime:()=>[Math.floor(time/1000),time%1000*1e6],getuid:()=>uid,geteuid:()=>uid,
        setgroups(g){actions.push('groups');},setgid(g){actions.push('gid:'+g);},
        setuid(id){uid=id;if(o.reuse)run[77][2]++;if(o.stall)time+=400;},
        kill(pid,signal) {
            signals.push([pid,uid,signal]);
            if(!o.kept)delete run[pid];
            if(!o.off && !o.kept)run[85]=[12212,script,18000];
        }
    };
    const deps={
        fs:files,path,'./keeper':keeper,'./green-patch':{build:()=>({token,next:'source'})},
        crypto:{createHash:()=>({update:()=>({digest:()=>o.unsigned?'unknown':checker})})},
        child_process:{execFileSync(binary,args) {
            assert.strictEqual(binary,'/usr/bin/node');
            assert.strictEqual(args[1],'check');
            return JSON.stringify(payload);
        }}
    };
    vm.runInNewContext(source,{module:mod,process:proc,Buffer,Date:{now:()=>time},
        setTimeout:(fn,ms)=>{time+=ms;fn();},require:name=>deps[name]});
    return {pkg,state,payload,run,signals,actions,install:()=>{blocked=true;},advance:()=>{time+=5100;},
        prepare:mod.exports.prepare,restart:mod.exports.restart};
}

async function scenario(opts,expected,before,after) {
    const x=setup(opts);
    if(before)before(x);
    const ticket=x.prepare();
    if(after)after(x);
    const actual=typeof ticket==='string'?ticket:await x.restart(ticket,()=>!opts.cancel);
    assert.strictEqual(actual,expected,JSON.stringify(opts)+': '+actual+' expected '+expected);
    if(opts.dispatch) {
        assert.deepStrictEqual(x.signals,[[77,12212,'SIGTERM']]);
        assert.deepStrictEqual(x.actions,['groups','gid:12212']);
        assert.strictEqual(x.prepare(),'COOLDOWN');
    } else assert.deepStrictEqual(x.signals,[]);
}
(async()=>{
    await scenario({dispatch:true},'LOADED');
    await scenario({dispatch:true,oldReceipt:true},'RUNNING');
    await scenario({dispatch:true,off:true},'STOPPED');
    await scenario({dispatch:true,kept:true},'FAILED');
    for(const opt of ['unsigned','wrongPid','mount','noManager','stale','reuse','stall','cancel'])
        await scenario({[opt]:true},'GUARD');
    for(const opt of ['multiple','other','script'])await scenario({[opt]:true},'OFF');
    await scenario({busy:true},'BUSY');
    await scenario({cool:true},'COOLDOWN');
    for(const change of [x=>x.pkg.mguLocalOnly=false,x=>x.pkg.name='another',x=>x.payload.state='unpatched',
        x=>x.payload.nextStart=true,x=>x.payload.restartNeeded=true,x=>x.payload.edits[1].found=0,
        x=>x.payload.edits[2].result='skipped',x=>x.payload.mainappVersion='9.0.0'])
        await scenario({},'GUARD',change);
    await scenario({},'PATCH',null,x=>x.state.greenInstance='b'.repeat(24));
    await scenario({},'GUARD',null,x=>x.run[44][2]++);
    await scenario({},'GUARD',null,x=>x.pkg.mguLocalOnly=false);
    await scenario({},'BUSY',null,x=>x.install());
    await scenario({},'GUARD',null,x=>x.advance());
    console.log('Isolated Cluster Functions supervisor: sole app identity, privilege drop, policy, races, cooldown, startup and playback marker passed');
})().catch(err=>{console.error(err);process.exitCode=1;});
