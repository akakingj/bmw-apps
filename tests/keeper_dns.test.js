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
const now = Date.now();
assert(validRequest('fix '+now+'\n', now));
for (const s of ['fix '+(now-9000)+'\n', 'fix '+now+' 8.8.8.8\n','fix '+now+'\nfix '+now+'\n'])
    assert(!validRequest(s,now));

// Run the production file and rollback paths against an isolated in-memory MGU.
async function replay(system,lease,options={}) {
    const files = { [SYS]:system, [LEASE]:lease };
    let overlay=false, original, changes=0, checks=0;
    const mocks = {
        fs:{
            constants:fs.constants,
            lstatSync(file) {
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
                    const code = options.transient && checks===1 ? 'ETIMEOUT' : options.down;
                    return cb(code ? {code} : null,['192.0.2.7']);
                }
                assert.strictEqual(this.server,'127.0.0.1');
                if (files[LEASE]===BMW && !options.silent) return cb(null,['192.0.2.7']);
                cb({code:'EREFUSED'});
            }
        }},
        child_process:{execFileSync(tool,args) {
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
    const mod={};
    vm.runInNewContext(fs.readFileSync(require.resolve(target),'utf8')+'\nmodule.exports.io=io;',{
        module:mod,Buffer,setTimeout,clearTimeout,require:k=>mocks[k]
    });
    const io=mod.exports.io;
    io.log = ()=>{};
    io.wait = async () => { if (options.race && changes) files[LEASE]='nameserver 192.0.2.1\n'; };
    io.lookup = async () => !options.fail && files[SYS]===LOCAL;
    const result = await mod.exports.repair(io);
    return [result,files[SYS],files[LEASE],changes,checks];
}

async function client() {
    const socket=new EventEmitter();
    let sent;
    socket.destroy=()=>{};
    socket.write=s=>{sent=s;};
    const mod={};
    vm.runInNewContext(fs.readFileSync(require.resolve('../apps/cluster_light_keeper/dns-client'),'utf8'),{
        module:mod,require:()=>({createConnection:()=>socket}),setTimeout,clearTimeout
    });
    const reply=mod.exports.request();
    socket.emit('connect');
    assert(validRequest(sent,Date.now()));
    socket.emit('data','off');
    socket.emit('data','line\n');
    assert.strictEqual(await reply,'offline');
}

(async()=>{
    await client();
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
    assert.deepStrictEqual(await replay(BAD,BMW),['fixed',LOCAL,BMW,1,2]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{down:'ECONNREFUSED'}),['refused',LOCAL,'\n',0,4]);
    assert.deepStrictEqual(await replay(BAD,'\n',{down:'ECONNREFUSED'}),['refused',BAD,'\n',0,4]);
    assert.deepStrictEqual(await replay(LOCAL,'\n'),['fixed',LOCAL,BMW,1,5]);
    assert.deepStrictEqual(await replay(BAD,'\n',{fail:true}),['reverted',BAD,'\n',4,5]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{silent:true}),['reverted',LOCAL,'\n',2,7]);
    const other='nameserver 192.0.2.1\n';
    assert.deepStrictEqual(await replay(other,BMW),['unknown',other,BMW,0,0]);
    assert.deepStrictEqual(await replay(LOCAL,other),['local',LOCAL,other,0,4]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{race:true}),['uncertain',LOCAL,other,1,7]);
    assert.strictEqual(await repair({busy:()=>true}),'busy');
    console.log('ConnectedDrive: client, healthy, override, empty lease, offline, rollback and concurrent changes passed.');
})().catch(err=>{console.error(err);process.exitCode=1;});
