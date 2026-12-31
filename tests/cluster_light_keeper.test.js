'use strict';

// Runs under the MGU's Node 8. Pass the built upstream spec path to test the
// actual release schema and optional green_light.js source. On Windows only
// POSIX ownership and ACLs are stubbed.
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
const GONG_SCHEMA = 'de_bmw_infotainment_gp_gongplayer_IGPCommand.json';
const OLD_GONG = 'const GONG_CALL = { location: 0, identifier: 208, duration: 0, type: 16, distance: 0, angle: 0 };';
const SAMPLE_GONG = "const GONG_CALL = { location: 0, identifier: 208, duration: 'SINGLE', type: 'SAMPLE_GONG', distance: 0, angle: 0 };";
const NEW_GONG = SAMPLE_GONG.replace("'SAMPLE_GONG'", "'POC'");
const INPUT = process.argv[3] ? fs.readFileSync(process.argv[3], 'utf8') : OLD_GONG + "\n" +
    "function call() { return Promise.resolve(this.signals.call(this.gong, 'requestGong', Object.assign({ handle: this.gongHandle }, GONG_CALL), 2500)); }\n";
// Exercise the legacy repair with the old declaration, and the untouched
// current declaration in the already-repaired and automatic playback paths.
const SOURCE = INPUT.replace(SAMPLE_GONG,OLD_GONG);
const FIXED_SOURCE = SOURCE.replace(OLD_GONG,NEW_GONG);
if(INPUT.includes(SAMPLE_GONG))assert.strictEqual(FIXED_SOURCE,INPUT.replace(SAMPLE_GONG,NEW_GONG));
const INTERFACE = {methods:{requestGong:{schema:{e:[
    {n:'duration',t:'Enum',e:{SINGLE:0}},
    {n:'type',t:'Enum',e:{SAMPLE_GONG:16,POC:12}},
]}}}};
const originalUid = 12322;
const tempBase = fs.realpathSync(os.tmpdir());
const root = fs.realpathSync(fs.mkdtempSync(path.join(tempBase, 'cluster-light-keeper-')));
assert.strictEqual(path.dirname(root), tempBase);
assert.ok(path.basename(root).indexOf('cluster-light-keeper-') === 0);
const p = keeper.locations(root);
// Optional fixture root on the car's app volume, distinct from keeper state.
if (process.argv[4]) {
    const appRoot = fs.realpathSync(process.argv[4]);
    assert.notStrictEqual(fs.statSync(root).dev, fs.statSync(appRoot).dev);
    const appPaths = keeper.locations(appRoot);
    p.oap = appPaths.oap;
    p.registry = appPaths.registry;
}
let checks = 0;

function mkdir(dir) {
    if (fs.existsSync(dir)) return;
    mkdir(path.dirname(dir));
    fs.mkdirSync(dir);
}
function put(file, value) {
    mkdir(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(value));
    if (process.platform !== 'win32' && path.basename(file) === 'settings.json') {
        const uid = Number(path.basename(path.dirname(path.dirname(file))).slice(4));
        assert(Number.isInteger(uid) && uid >= 12203 && uid <= 12450);
        fs.chownSync(file, uid, uid);
        fs.chmodSync(file, 0o660);
    }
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
function installGong(uid, source, schema) {
    const home=path.join(p.oap,'oap_'+uid);
    const file=path.join(home,'source','javascript','green_light.js');
    fs.writeFileSync(file,source);
    put(path.join(home,'someipInterfaces',GONG_SCHEMA),schema);
    return file;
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
    const originalGong=installGong(originalUid,SOURCE,INTERFACE);
    put(prefs, {greenLightCodes:'a',greenLightLearned:LEARNED});
    const first=expect('waiting_confirmation');
    assert.strictEqual(first.gong, 'ready');
    assert.strictEqual(first.gongPatched,true);
    assert.strictEqual(fs.readFileSync(originalGong,'utf8'),FIXED_SOURCE);
    assert.strictEqual(get(p.gongBackup).original,SOURCE);
    assert.strictEqual(get(p.gongBackup).version,'0.9.125');
    assert.strictEqual(fs.existsSync(p.pin), false);
    assert.strictEqual(get(prefs).greenLightCodes, 'a');

    const confirmed = {greenLightCodes:'b',greenLightLearned:LEARNED, mapZoom:10, greenLightHud:false};
    put(prefs, confirmed);
    expect('watching');
    assert.strictEqual(get(p.pin).profile, 'b');
    expect('watching');
    assert.deepStrictEqual(get(prefs), confirmed);

    const migrated = install(12340,'0.9.145',SPEC,true);
    const migratedGong=installGong(12340,SOURCE,INTERFACE);
    const reset = JSON.parse('{"greenLightCodes":"auto","mapZoom":12,"greenLightHud":false,"__proto__":{"custom":true}}');
    put(migrated, reset);
    put(p.deployLock, {fixture:true});
    expect('deploying');
    assert.deepStrictEqual(get(migrated), reset);
    assert.strictEqual(fs.readFileSync(migratedGong,'utf8'),SOURCE);
    fs.unlinkSync(p.deployLock);

    const result = expect('watching', true);
    assert.strictEqual(result.lastRestored,'0.9.145');
    assert.strictEqual(result.gongPatched,true);
    assert.strictEqual(get(p.status).gong,'ready');
    assert.strictEqual(fs.readFileSync(migratedGong,'utf8'),FIXED_SOURCE);
    assert.strictEqual(get(p.gongBackup).original,SOURCE);
    assert.strictEqual(get(p.gongBackup).version,'0.9.145');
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

    // A competing deployment can change the source after the initial read.
    const again = install(12342,'0.9.146',SPEC);
    put(again, confirmed);
    const race=installGong(12342,SOURCE,INTERFACE);
    const externalChange=SOURCE+"\n// Source changed concurrently.\n";
    const raced=keeper.run(p,{replaceGong(paths,target,old,next,stable){
        fs.writeFileSync(race,externalChange);
        return keeper.replaceGong(paths,target,old,next,stable);
    }});
    assert.strictEqual(raced.gong,'retry');
    assert.strictEqual(raced.gongPatched,undefined);
    assert.strictEqual(fs.readFileSync(race,'utf8'),externalChange);
    assert.strictEqual(expect('watching').gongPatched,true);
    assert.strictEqual(fs.readFileSync(race,'utf8'),FIXED_SOURCE+"\n// Source changed concurrently.\n");
    assert.strictEqual(expect('watching').gongPatched,undefined);

    // Unknown request or schema cannot stop colour protection, or be rewritten.
    const unknown=SOURCE.replace('identifier: 208','identifier: 209');
    installGong(12342,unknown,INTERFACE);
    put(again,{greenLightCodes:'a',mapZoom:12});
    assert.strictEqual(expect('watching',true).gong,'unsupported');
    assert.deepStrictEqual(get(again),{greenLightCodes:'b',mapZoom:12});
    assert.strictEqual(fs.readFileSync(race,'utf8'),unknown);
    installGong(12342,SOURCE,{methods:{requestGong:{schema:{e:[]}}}});
    assert.strictEqual(expect('watching').gong,'unsupported');
    assert.strictEqual(fs.readFileSync(race,'utf8'),SOURCE);

    // A changed or absent POC enum is not a verified target.
    const noPoc = JSON.parse(JSON.stringify(INTERFACE));
    delete noPoc.methods.requestGong.schema.e[1].e.POC;
    installGong(12342, SOURCE, noPoc);
    assert.strictEqual(expect('watching').gong,'unsupported');
    assert.strictEqual(fs.readFileSync(race,'utf8'),SOURCE);

    // Upstream's named SAMPLE_GONG must also become POC before socket startup.
    installGong(12342, SOURCE.replace(OLD_GONG,SAMPLE_GONG), INTERFACE);
    assert.strictEqual(expect('watching').gongPatched,true);
    assert.strictEqual(fs.readFileSync(race,'utf8'),FIXED_SOURCE);
    put(again, Object.assign({},confirmed,{greenLightCluster:false}));
    assert.strictEqual(expect('watching').alertsOff,true);
    put(again, confirmed);
    assert.strictEqual(expect('watching').alertsOff,false);

    // Already repaired: don't rewrite or take a new backup.
    const backupBefore=fs.readFileSync(p.gongBackup,'utf8');
    installGong(12342,FIXED_SOURCE,INTERFACE);
    const native=expect('watching');
    assert.strictEqual(native.gong,'ready');
    assert.strictEqual(native.gongPatched,undefined);
    assert.strictEqual(fs.readFileSync(race,'utf8'),FIXED_SOURCE);
    assert.strictEqual(fs.readFileSync(p.gongBackup,'utf8'),backupBefore);

    // Install over the previous Keeper fix, and reapply after a Store update.
    const opts = {authorizeMini:uid=>uid===12342};
    assert.strictEqual(keeper.run(p,opts).mini,true);
    const withMini = fs.readFileSync(race,'utf8');
    assert.ok(withMini.includes('mini-client.js') && withMini.includes('clip.play(fallback)'));
    assert.ok(withMini.includes(NEW_GONG), 'The fallback must use POC too');
    assert.strictEqual(keeper.run(p,opts).gongPatched,undefined);
    assert.strictEqual(keeper.run(p,{authorizeMini:()=>false}).mini,false);
    assert.strictEqual(fs.readFileSync(race,'utf8'),withMini);
    installGong(12342,SOURCE,INTERFACE);
    assert.strictEqual(keeper.run(p,opts).mini,true);
    assert.strictEqual(fs.readFileSync(race,'utf8'),withMini);
    console.log(checks + ' keeper checks passed (Node ' + process.version + ')');
} finally {
    fs.fchownSync = originalChown;
    cp.execFileSync = originalExec;
    removeFixture(root);
}
