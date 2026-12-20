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
        os:{networkInterfaces:()=>({vlan77:[{address:'160.48.199.225'}]})},
        dns:{},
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
        module:mod,Buffer,require:k=>mocks[k]
    });
    const io=mod.exports.io;
    io.query = async server => {
        checks++;
        if (server==='160.48.199.226') return !options.down;
        assert.strictEqual(server,'127.0.0.1');
        return files[LEASE]===BMW && !options.silent;
    };
    io.wait = async () => { if (options.race) files[LEASE]='nameserver 192.0.2.1\n'; };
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
    assert.deepStrictEqual(await replay(LOCAL,BMW),['healthy',LOCAL,BMW,0,2]);
    assert.deepStrictEqual(await replay(BAD,BMW),['fixed',LOCAL,BMW,1,2]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{down:true}),['offline',LOCAL,'\n',0,2]);
    assert.deepStrictEqual(await replay(BAD,'\n',{down:true}),['offline',BAD,'\n',0,2]);
    assert.deepStrictEqual(await replay(LOCAL,'\n'),['fixed',LOCAL,BMW,1,3]);
    assert.deepStrictEqual(await replay(BAD,'\n',{fail:true}),['reverted',BAD,'\n',4,3]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{silent:true}),['reverted',LOCAL,'\n',2,5]);
    const other='nameserver 192.0.2.1\n';
    assert.deepStrictEqual(await replay(other,BMW),['unknown',other,BMW,0,0]);
    assert.deepStrictEqual(await replay(LOCAL,other),['local',LOCAL,other,0,2]);
    assert.deepStrictEqual(await replay(LOCAL,'\n',{race:true}),['uncertain',LOCAL,other,1,5]);
    assert.strictEqual(await repair({busy:()=>true}),'busy');
    console.log('ConnectedDrive: client, healthy, override, empty lease, offline, rollback and concurrent changes passed.');
})().catch(err=>{console.error(err);process.exitCode=1;});
