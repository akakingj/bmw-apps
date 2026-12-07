'use strict';

// Runs under the MGU's Node 8. Pass the built upstream spec path to test the
// actual release schema. On Windows only POSIX ownership and ACLs are stubbed.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const keeper = require('../components/cluster-light-keeper-helper/files/keeper');

const ID = 'robertn_waze_cluster';
const LEARNED = '{"green":2,"red":[0],"yellow":[]}';
const SPEC = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : {
    settings: [{key:'greenLightCodes', type:'choice', default:'auto',
        options:[['auto','Camera codes: learned on the car'],['b','Camera codes: green 2, red 0']]}],
};
const originalUid = 12322;
const tempBase = fs.realpathSync(os.tmpdir());
const root = fs.realpathSync(fs.mkdtempSync(path.join(tempBase, 'cluster-light-keeper-')));
assert.strictEqual(path.dirname(root), tempBase);
assert.ok(path.basename(root).indexOf('cluster-light-keeper-') === 0);
const p = keeper.locations(root);
let checks = 0;

function mkdir(dir) {
    if (fs.existsSync(dir)) return;
    mkdir(path.dirname(dir));
    fs.mkdirSync(dir);
}
function put(file, value) {
    mkdir(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(value));
}
function get(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function install(uid, version, spec, alternate) {
    const home = path.join(p.oap, 'oap_' + uid);
    const src = path.join(home, 'source');
    const data = path.join(home, 'data');
    mkdir(data);
    put(path.join(src, 'package.json'), {name:ID, version});
    put(path.join(src, 'javascript', 'kit', alternate ? 'app-spec.json' : 'spec.json'), spec);
    put(p.registry, {userId:String(uid)});
    return path.join(data, 'settings.json');
}
function expect(phase, corrected) {
    const result = keeper.run(p);
    assert.strictEqual(result.phase, phase);
    assert.strictEqual(!!result.corrected, !!corrected);
    checks++;
    return result;
}
function removeFixture(dir) {
    assert.ok(dir === root || dir.indexOf(root + path.sep) === 0);
    for (const n of fs.readdirSync(dir)) {
        const f = path.join(dir, n);
        if (fs.lstatSync(f).isDirectory()) removeFixture(f);
        else fs.unlinkSync(f);
    }
    fs.rmdirSync(dir);
}

const originalChown = fs.fchownSync;
const originalExec = cp.execFileSync;
if (process.platform === 'win32') {
    fs.fchownSync = () => {};
    cp.execFileSync = (file, args) => {
        if (file === '/usr/bin/getfacl') return args.includes('-d') ? '' : 'user::rw-\ngroup::r--\nother::r--\n';
        if (file === '/usr/bin/setfacl') return Buffer.alloc(0);
        throw new Error('Unexpected subprocess');
    };
}
try {
    mkdir(p.tool);
    expect('not_installed');
    const prefs = install(originalUid,'0.9.125',SPEC);
    put(prefs, {greenLightCodes:'a',greenLightLearned:LEARNED});
    expect('waiting_confirmation');
    assert.strictEqual(fs.existsSync(p.pin), false);
    assert.strictEqual(get(prefs).greenLightCodes, 'a');

    const confirmed = {greenLightCodes:'b',greenLightLearned:LEARNED, mapZoom:10, greenLightHud:false};
    put(prefs, confirmed);
    expect('watching');
    assert.strictEqual(get(p.pin).profile, 'b');
    expect('watching');
    assert.deepStrictEqual(get(prefs), confirmed);

    const migrated = install(12340,'0.9.126',SPEC,true);
    const reset = JSON.parse('{"greenLightCodes":"auto","mapZoom":12,"greenLightHud":false,"__proto__":{"custom":true}}');
    put(migrated, reset);
    put(p.deployLock, {fixture:true});
    expect('deploying');
    assert.deepStrictEqual(get(migrated), reset);
    fs.unlinkSync(p.deployLock);

    const result = expect('watching', true);
    assert.strictEqual(result.lastRestored,'0.9.126');
    reset.greenLightCodes = 'b';
    assert.deepStrictEqual(get(migrated), reset);
    assert.deepStrictEqual(get(prefs), confirmed);
    expect('watching');
    assert.strictEqual(get(p.status).restored,1);

    // Check an update with an explicit old selection and a competing writer.
    put(migrated, {greenLightCodes:'a', mapZoom:7});
    assert.strictEqual(keeper.run(p, {replace(paths, target, old, next, stable) {
        put(migrated, {greenLightCodes:'auto', mapZoom:20});
        return keeper.replaceSetting(paths,target,old,next,stable);
    }}).phase, 'retry');
    assert.deepStrictEqual(get(migrated), {greenLightCodes:'auto',mapZoom:20});
    expect('watching',true);
    assert.deepStrictEqual(get(migrated), {greenLightCodes:'b',mapZoom:20});

    // If Store removed the settings file entirely, restore only the profile.
    fs.unlinkSync(migrated);
    expect('watching',true);
    assert.deepStrictEqual(get(migrated),{greenLightCodes:'b'});
    assert.strictEqual(get(p.status).restored,3);

    const different = {greenLightCodes:'auto', greenLightLearned:'{"green":3,"red":[0]}'};
    put(migrated, different);
    expect('different_mapping');
    assert.deepStrictEqual(get(migrated),different);
    fs.writeFileSync(migrated,'{');
    expect('settings_unreadable');
    assert.strictEqual(fs.readFileSync(migrated,'utf8'),'{');

    const incompatible = {settings:[{key:'greenLightCodes',type:'choice',
        options:[['b','Camera codes: green 2, red 0 no longer applies']]}]};
    const later = install(12341,'0.9.127',incompatible);
    put(later,{greenLightCodes:'auto'});
    expect('unsupported');
    assert.deepStrictEqual(get(later),{greenLightCodes:'auto'});
    assert.strictEqual(get(p.pin).restored,3);
    console.log(checks + ' keeper checks passed (Node ' + process.version + ')');
} finally {
    fs.fchownSync = originalChown;
    cp.execFileSync = originalExec;
    removeFixture(root);
}
