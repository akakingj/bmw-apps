'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const {EventEmitter} = require('events');
const target = '../components/cluster-light-keeper-helper/files/dns-repair';
const {repair, validRequest} = require(target);
const LOCAL='nameserver 127.0.0.1\n';
const BAD='nameserver 94.140.14.14\nnameserver 94.140.15.15\n';
const BMW='nameserver 160.48.199.226\n';
const SYS='/etc/resolv.conf', LEASE='/var/volatile/resolv.conf';
const DIR='/run/mgu-cluster-light-keeper-dns';
const now = Date.now();
const legacy='fix '+now+'\n';
for (const version of ['0.6.16','0.6.17','0.6.18','0.6.19']) {
    assert(validRequest(legacy, now, version));
    assert(!validRequest('fix '+(now-3000)+'\n',now,version));
}
for (const command of ['check','fix override','fix missing','fix both'])
    assert(validRequest(command+' '+now+'\n',now));
for (const s of [legacy, 'check '+(now-3000)+'\n','fix both '+(now+3000)+'\n',
    'fix missing '+now+' 8.8.8.8\n','check '+now+'\nfix both '+now+'\n',
    'check '+now+'\r\n','check '+now,'fix unknown '+now+'\n','fix  both '+now+'\n'])
    assert(!validRequest(s,now));

// Run the production file and rollback paths against an isolated in-memory MGU.
async function replay(system,lease,options={}) {
    const files = { [SYS]:system, [LEASE]:lease };
    let overlay=false, original, changes=0, checks=0;
    const mocks = {
        net:{isIPv4:require('net').isIPv4,createConnection({host,port}){
            const socket=new EventEmitter();
            socket.destroy=()=>{socket.closed=true;};
            options.connections.push({host,port,socket});
            setImmediate(()=>{
                const code=options.tcp && options.tcp[port];
                if (code) socket.emit('error',{code});
                else socket.emit('connect');
            });
            return socket;
        }},
        './keeper':{locations:()=>({}),keeperPackage:()=>({version:options.version || '0.6.24',uid:42})},
        fs:{
            constants:fs.constants,
            lstatSync(file) {
                if (file===DIR) return {isDirectory:()=>true,uid:0,mode:0o755};
                if (file===DIR+'/fix.sock') return {isSocket:()=>true,uid:options.wrongOwner?43:42,mode:0o600};
                assert(file in files);
                return {isFile:()=>true,ino:file===SYS&&!overlay?1:file===LEASE?2:3,
                    mode:0o644,uid:0,nlink:1,dev:1,size:files[file].length};
            },
            statSync(f){return this.lstatSync(f);},
            realpathSync:f=>f,
            existsSync:f=>f in files || ['/bin/mount','/bin/umount'].includes(f),
            readFileSync(f) {
                if (f==='/proc/self/mountinfo') return '';
                return files[f];
            },
            writeFileSync(f,data){ files[f]=data; },
            openSync(f){assert.strictEqual(f,LEASE);return f;},
            fstatSync(f){return this.lstatSync(f);},
            writeSync(f,data){ files[f]=data.toString();changes++;return data.length; },
            ftruncateSync(f,n){files[f]=files[f].slice(0,n);},
            closeSync(){}
        },
        os:{networkInterfaces:()=>options.noLink?{}:{vlan77:[
            {family:'IPv4',address:options.address || '160.48.199.225'}]}},
        dns:{Resolver:class {
            setServers([ip]) { this.server=ip; }
            resolve4(host,cb) {
                checks++;
                if (this.server==='160.48.199.226') {
                    if(options.weatherOnly && host!=='cdp.prod.cd-emea.bmw') return cb(null,['192.0.2.8']);
                    const code = options.transient && checks===1 ? 'ETIMEOUT' : options.down;
                    return cb(code ? {code} : null,['192.0.2.7']);
                }
                assert.strictEqual(this.server,'127.0.0.1');
                if (files[LEASE]===BMW && !options.silent) return cb(null,['192.0.2.7']);
                cb({code:'EREFUSED'});
            }
        }},
        child_process:{execFile(exe,args,opts,cb) {
            const weather=args[2]==='cdp.prod.cd-emea.bmw';
            if (!weather) assert.strictEqual(args[2],'rtti.prod.cd-emea.bmw.cloud');
            cb(null,weather ? options.weatherIP || '192.0.2.7' : options.rttiIP || '192.0.2.8');
        },execFileSync(tool,args) {
            assert.strictEqual(args[args.length-1],SYS);
            if(tool==='/bin/mount') {
                assert.deepStrictEqual(Array.from(args.slice(0,2)),['-o','bind']);
                original=files[SYS]; files[SYS]=files[args[2]]; overlay=true;
            } else {
                assert.strictEqual(tool,'/bin/umount');
                files[SYS]=original; overlay=false;
            }
            changes++;
        }}
    };
    const mod={}, stdin=new EventEmitter(), stdout=new EventEmitter();
    stdin.setEncoding=()=>{};
    const reply = new Promise(resolve=>{stdout.write=(s,cb)=>{resolve(s.trim());cb();};});
    const fakeRequire=k=>mocks[k];
    fakeRequire.main=mod;
    vm.runInNewContext(fs.readFileSync(require.resolve(target),'utf8')+'\nmodule.exports.io=io;',{
        module:mod,Buffer,setTimeout,clearTimeout,require:fakeRequire,console:{error:()=>{}},
        process:{platform:'linux',getuid:()=>0,stdin,stdout,exit:code=>assert.strictEqual(code,0)}
    });
    const io=mod.exports.io;
    io.log = ()=>{};
    io.wait = async () => { if (options.race && changes) files[LEASE]='nameserver 192.0.2.1\n'; };
    io.lookup = async () => !options.fail && files[SYS]===LOCAL;
    // Deliver one character at a time, including a separate newline.
    const line=(options.command || 'check')+' '+Date.now()+'\n';
    for (const char of line) stdin.emit('data',char);
    const result = await reply;
    if (!changes) assert(!files[DIR+'/bmw.conf'], 'read-only path created a resolver file');
    return [result,files[SYS],files[LEASE],changes,checks];
}

async function client(issue,report) {
    const socket=new EventEmitter();
    let sent;
    socket.destroy=()=>{};
    socket.write=s=>{sent=s;};
    const mod={};
    vm.runInNewContext(fs.readFileSync(require.resolve('../apps/cluster_light_keeper/dns-client'),'utf8'),{
        module:mod,require:()=>({createConnection:()=>socket}),setTimeout,clearTimeout
    });
    assert.strictEqual(await mod.exports.request('fix'),'failed');
    assert.strictEqual(await mod.exports.request('fix','refused'),'failed');
    const reply=issue ? mod.exports.request('fix',issue) : mod.exports.request();
    socket.emit('connect');
    assert(sent.startsWith(issue ? 'fix '+issue+' ' : 'services '));
    assert(validRequest(sent,Date.now()));
    if (report) {
        const text=JSON.stringify(report);
        socket.emit('data',text.slice(0,40));
        socket.emit('data',text.slice(40)+'\n');
        return reply;
    }
    socket.emit('data','off');
    socket.emit('data','line\n');
    assert.strictEqual(await reply,'offline');
}

(async()=>{
    await client();
    assert(!validRequest('services '+now+'\
',now,'0.6.24'));
    assert(!validRequest('services 1.2.3.4 '+now+'\
',now));
    async function check(options={},system=LOCAL,lease=BMW) {
        const connections=[];
        const [result,conf,upstream,changes]=await replay(system,lease,
            Object.assign({version:'0.6.25',command:'services',connections},options));
        assert.deepStrictEqual([conf,upstream,changes],[system,lease,0]);
        const report=JSON.parse(result);
        assert(!result.includes('192.0.2.'));
        assert(connections.every(c=>c.socket.closed));
        assert.strictEqual(JSON.stringify(await client(null,report)),result);
        return {report,connections:connections.map(c=>[c.host,c.port]).sort()};
    }
    const mixed=await check({down:'EREFUSED',weatherOnly:true,tcp:{5590:'ETIMEDOUT'}});
    assert.deepStrictEqual(mixed.connections,[['192.0.2.7',5590],['192.0.2.8',5560]]);
    assert.deepStrictEqual(mixed.report.weather,{remote:'refused',loopback:'ok',system:'ok',tcp:'timeout'});
    assert.deepStrictEqual(mixed.report.rtti,{remote:'ok',loopback:'ok',system:'ok',tcp:'ok'});
    assert.strictEqual(mixed.report.result,'localonly');
    const one=await check({rttiIP:'EAI_AGAIN',tcp:{5590:'ECONNREFUSED'}});
    assert.deepStrictEqual(one.connections,[['192.0.2.7',5590]]);
    assert.strictEqual(one.report.rtti.system,'temporary');
    assert.strictEqual(one.report.rtti.tcp,'skipped');
    assert.strictEqual(one.report.weather.tcp,'connrefused');
    assert.strictEqual(await client(null,{weather:{},result:'override'}),'failed');
    const bad=await check({},BAD,'\
');
    assert.strictEqual(bad.report.result,'both');
    assert.deepStrictEqual(bad.connections,[]);
    const restricted=await check({weatherIP:'127.0.0.1',rttiIP:'192.168.1.1'});
    assert.deepStrictEqual(restricted.connections,[]);
    for (const [options,code] of [[{noLink:true},'nolink'],[{address:'192.0.2.2'},'address'],
        [{down:'ETIMEOUT'},'timeout'],[{down:'EHOSTUNREACH'},'unreachable'],[{down:'ESERVFAIL'},'servfail'],
        [{down:'ENODATA'},'noanswer'],[{down:'ECONNREFUSED'},'connrefused']]) {
        const {report}=await check(options);
        assert.strictEqual(report.weather.remote,code);
        assert.strictEqual(report.rtti.remote,code);
        assert.strictEqual(report.weather.tcp,'ok');
    }
    for (const issue of ['override','missing','both']) await client(issue);
    const {mobile,modemLabel}=require('../apps/cluster_light_keeper/dns-client');
    let closed=false;
    const radio={proxy:async()=>({
        getValue:async()=>({device:0,status:2,technology:1}),
        shutdown:()=>{closed=true;}
    })};
    assert.strictEqual(await mobile(radio),'BMW mobile data: disconnected  /  GSM');
    assert(closed);
    assert.strictEqual(modemLabel({device:'BMW',status:'CONNECTED',technology:8}),'BMW mobile data: connected  /  LTE');
    assert.strictEqual(modemLabel({device:1,status:3}),'BMW mobile data: unknown');
    assert.strictEqual(await mobile({}),'BMW mobile data: unknown');
    assert.deepStrictEqual(await replay(LOCAL,BMW,{transient:true}),['healthy',LOCAL,BMW,0,4]);
    assert.deepStrictEqual(await replay(LOCAL,BMW,{down:'EREFUSED'}),['localonly',LOCAL,BMW,0,4]);
    assert.deepStrictEqual(await replay(LOCAL,BMW,{fail:true}),['system',LOCAL,BMW,0,2]);
    assert.deepStrictEqual(await replay(BAD,'\n',{noLink:true}),['nolink',BAD,'\n',0,2]);
    assert.deepStrictEqual(await replay(BAD,'\n',{address:'192.0.2.2'}),['address',BAD,'\n',0,2]);
    for (const [down,code] of [['ETIMEOUT','timeout'],['EHOSTUNREACH','unreachable'],['ENOTFOUND','noanswer']])
        assert.deepStrictEqual(await replay(BAD,'\n',{down}),[code,BAD,'\n',0,4]);
    assert.deepStrictEqual(await replay(LOCAL,BMW),['healthy',LOCAL,BMW,0,2]);
    assert.deepStrictEqual(await replay(BAD,BMW),['override',BAD,BMW,0,2]);
    assert.deepStrictEqual(await replay(LOCAL,'\n'),['missing',LOCAL,'\n',0,4]);
    assert.deepStrictEqual(await replay(BAD,'\n'),['both',BAD,'\n',0,4]);
    assert.deepStrictEqual(await replay(BAD,BMW,{command:'fix override'}),['fixed',LOCAL,BMW,1,2]);
    assert.deepStrictEqual(await replay(BAD,'\n',{command:'fix both'}),['fixed',LOCAL,BMW,2,5]);
    assert.deepStrictEqual(await replay(BAD,'\n',{command:'fix missing'}),['changed',BAD,'\n',0,4]);
    assert.deepStrictEqual(await replay(LOCAL,BMW,{command:'fix both'}),['healthy',LOCAL,BMW,0,2]);
    assert.deepStrictEqual(await replay(BAD,BMW,{command:'fix override',down:'ETIMEOUT'}),['timeout',BAD,BMW,0,4]);
    for (const options of [{command:'fix'}, {command:'fix',version:'0.6.15'},
        {command:'fix override',version:'99.0.0'}, {command:'fix override',wrongOwner:true}])
        assert.deepStrictEqual(await replay(BAD,BMW,options),['helper',BAD,BMW,0,0]);
    assert.deepStrictEqual(await replay(BAD,BMW,{command:'fix override',version:'0.6.20'}),['fixed',LOCAL,BMW,1,2]);
    assert.deepStrictEqual(await replay(BAD,BMW,{command:'fix',version:'0.6.19'}),['fixed',LOCAL,BMW,1,2]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{down:'ECONNREFUSED'}),['refused',LOCAL,'\n',0,4]);
    assert.deepStrictEqual(await replay(BAD,'\n',{down:'ECONNREFUSED'}),['refused',BAD,'\n',0,4]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{command:'fix missing'}),['fixed',LOCAL,BMW,1,5]);
    assert.deepStrictEqual(await replay(BAD,'\n',{command:'fix both',fail:true}),['reverted',BAD,'\n',4,5]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{command:'fix missing',silent:true}),['reverted',LOCAL,'\n',2,7]);
    const other='nameserver 192.0.2.1\n';
    assert.deepStrictEqual(await replay(other,BMW),['unknown',other,BMW,0,0]);
    assert.deepStrictEqual(await replay(LOCAL,other),['local',LOCAL,other,0,4]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{command:'fix missing',race:true}),['uncertain',LOCAL,other,1,7]);
    assert.strictEqual(await repair({busy:()=>true}),'busy');
    console.log('ConnectedDrive: separate Weather/RTTI DNS and TCP, protocol, offline, repairs and rollback passed.');
})().catch(err=>{console.error(err);process.exitCode=1;});
