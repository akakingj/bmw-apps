'use strict';

// Use a disposable installation tree; emulate POSIX ownership and directory
// descriptors so the same checks run without root on Windows and Linux.
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const assert = require('assert');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seven-pair-')));
const io = Object.create(fs), rights = new Map(), writes = [];
const stat = s => Object.assign(s, rights.get(s.ino));
const mode = (f,uid,access) => {
    const s = fs.lstatSync(f);
    rights.set(s.ino,{uid,mode:(s.mode & ~0o7777)|access});
};
io.lstatSync = f => stat(fs.lstatSync(f));
const directory = Symbol('directory');
let opened, denyRename = false, wrongFd = false;
io.mkdirSync = (f,bits) => { fs.mkdirSync(f); mode(f,0,bits); };
io.openSync = (f,flags,bits) => {
    if (fs.existsSync(f) && fs.lstatSync(f).isDirectory()) {
        opened=f;
        return directory;
    }
    return fs.openSync(f,flags,bits);
};
io.fstatSync = fd => {
    if (fd !== directory) return stat(fs.fstatSync(fd));
    const st = io.lstatSync(opened);
    if (wrongFd) st.ino=-1;
    return st;
};
io.fchownSync = (fd,uid,gid) => {
    const s = io.fstatSync(fd);
    writes.push([uid,gid]);
    rights.set(s.ino,{uid,gid,mode:s.mode});
};
io.fchmodSync = (fd,bits) => {
    const s = io.fstatSync(fd);
    rights.set(s.ino,{uid:s.uid,mode:(s.mode & ~0o7777)|bits});
};
io.closeSync = fd => fd === directory ? opened=null : fs.closeSync(fd);
io.renameSync = (a,b) => {
    if (denyRename) throw Error('disk');
    fs.renameSync(a,b);
};
const keeper = {exports:{}};
vm.runInNewContext(fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/keeper'),'utf8'),
    {require:k=>k==='fs'?io:require(k),module:keeper,process:{platform:'linux',pid:process.pid},Buffer});
const k = keeper.exports, p = k.locations(root);
const reg = path.join(path.dirname(p.registry),'cluster_light_keeper.json');
const manifest = path.join(p.oap,'oap_12222','source','package.json');
const dir = path.join(p.tool,'phone-12222'), phone = path.join(dir,'upload.token');
const legacy = path.join(p.tool,'upload.token');
const pair = () => k.ensurePhoneDirectory(p,k.keeperPackage(p));
function put(f,s,uid,bits=0o600) {
    fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,s);
    mode(f,uid,bits);
}
function install(version) {
    put(manifest, JSON.stringify({name:'cluster_light_keeper',version}),12201);
}
// Replay the embedded SSH script locally with no network or live credentials.
const source = fs.readFileSync(path.resolve(__dirname,'../tools/pair_connecteddrive.py'),'utf8')
    .split('REMOTE = r"""')[1].split('"""')[0];
function remote(action) {
    const sandbox=Object.create(io);
    const resolve=f=>path.join(p.tool,path.relative('/var/opt/mgu-cluster-light-keeper',f));
    for (const name of ['lstatSync','readdirSync','unlinkSync','openSync'])
        sandbox[name]=(f,...args)=>io[name](resolve(f),...args);
    sandbox.renameSync=(a,b)=>io.renameSync(resolve(a),resolve(b));
    sandbox.realpathSync=f=>io.realpathSync(resolve(f))===resolve(f)?f:'different';
    sandbox.existsSync=f=>f.endsWith('/current/send-reports.js')||io.existsSync(resolve(f));
    sandbox.readFileSync=fd=>{assert.strictEqual(fd,0);return 'github_pat_'+'x'.repeat(48);};
    const stop = {};
    try {
        vm.runInNewContext(source,{require:id=>id==='fs'?sandbox:{
            locations:()=>p,keeperPackage:()=>k.keeperPackage(p)
        },process:{pid:process.pid,argv:['node',action],exit:n=>{assert.strictEqual(n,0);throw stop;}}});
    } catch (e) { if(e!==stop)throw e; }
}
try {
    io.mkdirSync(p.tool,0o755);
    assert(!pair());
    put(reg,'{"userId":12222}',12201);
    install('0.8.3');
    assert(!pair());
    install('0.8.11');
    mode(reg,12299,0o600);
    assert(!pair());
    mode(reg,12201,0o600);
    mode(p.tool,0,0o775);
    assert(!pair());
    mode(p.tool,0,0o755);
    put(p.deployLock,'',0);
    assert(!pair());
    fs.unlinkSync(p.deployLock);
    assert(!fs.existsSync(dir));
    const unrelated = path.join(root,'unrelated');
    io.mkdirSync(unrelated,0o700);
    fs.symlinkSync(unrelated,dir,'junction');
    assert(!pair());
    assert.throws(()=>remote('remove'),/Unexpected phone directory/);
    fs.unlinkSync(dir);
    io.mkdirSync(dir,0o700);
    assert(!pair(),'do not grant an existing directory');
    mode(dir,12222,0o755);
    assert(!pair());
    fs.rmdirSync(dir);
    wrongFd=true;
    assert(!pair());
    wrongFd=false;
    assert(!fs.existsSync(dir));
    assert.strictEqual(writes.length,0);
    assert(pair());
    assert(pair());
    assert.deepStrictEqual(writes,[[12222,12222]]);
    assert.strictEqual(io.lstatSync(dir).mode & 0o7777,0o700);
    fs.symlinkSync(unrelated,phone,'junction');
    assert.throws(()=>remote('install'),/Unexpected phone credential/);
    fs.unlinkSync(phone);
    put(phone,'old',12222);
    fs.linkSync(phone,path.join(dir,'alias'));
    assert.throws(()=>remote('remove'),/Unexpected phone credential/);
    fs.unlinkSync(path.join(dir,'alias'));
    denyRename=true;
    assert.throws(()=>remote('install'),/disk/);
    assert.strictEqual(fs.readFileSync(phone,'utf8'),'old');
    assert(!fs.existsSync(legacy));
    denyRename=false;
    remote('install');
    assert(!fs.existsSync(phone) && fs.existsSync(legacy));
    put(phone,'new',12222);
    fs.unlinkSync(reg);
    remote('remove');
    assert(!fs.existsSync(phone) && !fs.existsSync(legacy));
    assert(fs.existsSync(unrelated));
    console.log('THE 7: protected pairing directory, failed replacement, token precedence and unpair passed');
} finally { fs.rmSync(root,{recursive:true,force:true}); }
