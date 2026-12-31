'use strict';

// Replay the root-owned handoff in an isolated tree. Only UID/GID and POSIX
// mode bits are simulated, so this also exercises real links and atomic writes.
const fs = require('fs'), os = require('os'), path = require('path');
const vm = require('vm'), assert = require('assert');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seven-dpf-')));
const code = fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/keeper'), 'utf8');
const target = {exports:{}};
const owners = new Map(), io = Object.create(fs);
const owner = (st) => Object.assign(st, owners.get(st.ino));
io.lstatSync = file => owner(fs.lstatSync(file));
io.fstatSync = fd => owner(fs.fstatSync(fd));
// A 0440 Windows file carries the DOS read-only flag, which blocks rename.
// Simulate that POSIX mode solely in fchmodSync below.
io.openSync = (file, flags) => fs.openSync(file, flags, 0o600);
io.fchownSync = (fd, uid, gid) => {
    owners.set(fs.fstatSync(fd).ino, {uid, gid});
};
io.fchmodSync = (fd, mode) => {
    const st = fs.fstatSync(fd);
    owners.get(st.ino).mode = (st.mode & ~0o7777) | mode;
};
vm.runInNewContext(code, {require:id => id === 'fs' ? io : require(id),
    module:target, process:{platform:'linux', pid:process.pid}, Buffer});
const keeper = target.exports, p = keeper.locations(root);
const src = path.join(p.oap, 'oap_12223'), dst = path.join(p.oap, 'oap_12222');
const registry = id => path.join(path.dirname(p.registry), id+'.json');
const sourceFile = path.join(src, 'data', 'settings.json');
const local = path.join(dst, 'data', 'settings.json');
const output = path.join(p.tool, 'dpf-preferences.json');
const offer = () => keeper.stageDpfPreferences(p, keeper.keeperPackage(p));
const read = () => JSON.parse(fs.readFileSync(output, 'utf8'));
const none = () => { offer(); assert(!fs.existsSync(output)); };
function put(file, value, uid = 12201) {
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, JSON.stringify(value));
    owners.set(fs.statSync(file).ino, {uid});
}
const install = (home, name, version) => put(path.join(home,'source','package.json'), {name,version});
try {
    fs.mkdirSync(p.tool);
    install(dst, 'cluster_light_keeper', '0.7.3');
    put(registry('cluster_light_keeper'), {userId:12222});
    none();
    put(registry('dpf_monitor'), {userId:12223});
    install(src, 'dpf_monitor', '0.5.0');
    const prefs = {liveInterval:3, regenTarget:7, tempUnit:'F', theme:'ice'};
    const old = Object.assign({demo:'on',variantPolicy:'compatible',history:['private']},prefs);
    put(sourceFile, old, 12223);
    put(p.deployLock, {});
    none();
    fs.unlinkSync(p.deployLock);
    offer();
    assert.deepStrictEqual(read(), {schema:1,uid:12222,settings:prefs});
    const st = io.lstatSync(output);
    assert.deepStrictEqual([st.uid,st.gid,st.mode & 0o777,st.nlink], [0,12222,0o440,1]);
    for (const version of ['0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22','0.8.23','0.9.0','0.9.1','0.9.2','0.9.3']) {
        install(dst, 'cluster_light_keeper', version);
        offer();
        assert.strictEqual(fs.statSync(output).ino, st.ino, 'no repeat rewrite on ' + version);
    }
    assert.strictEqual(fs.readFileSync(sourceFile,'utf8'), JSON.stringify(old));
    put(sourceFile, {liveInterval:'2',regenTarget:9,tempUnit:'F',theme:'other'}, 12223);
    offer();
    assert.deepStrictEqual(read().settings, {tempUnit:'F'});
    put(sourceFile, old, 12224);
    none();
    put(sourceFile, old, 12223);
    fs.linkSync(sourceFile, path.join(src, 'alias'));
    none();
    fs.unlinkSync(path.join(src, 'alias'));
    install(src, 'other_app', '0.5.0');
    none();
    install(src, 'dpf_monitor', '0.5.2');
    none();
    for (const version of ['0.4.2','0.5.1']) {
        install(src, 'dpf_monitor', version);
        offer();
        assert.deepStrictEqual(read().settings, prefs);
    }
    put(local, {dpfPreferences:{imported:true,theme:'amber'}}, 12222);
    none();
    put(sourceFile, {theme:'ice'}, 12223);
    none();
    assert.strictEqual(JSON.parse(fs.readFileSync(local,'utf8')).dpfPreferences.theme,'amber');
    console.log('THE 7 DPF preferences: staged upgrade, field allowlist, ownership, deployment and acknowledgement passed');
} finally {
    fs.rmSync(root,{recursive:true,force:true});
}
