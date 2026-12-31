'use strict';

// Offline, using actual Cluster Functions archives. Pass unpacked release
// directories if they are not under work/. Only isolated hook functions run.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const zip = require('zlib');
const keeper = require('../components/cluster-light-keeper-helper/files/keeper');
const patch = require('../components/cluster-light-keeper-helper/files/cluster-patch');
const names = ['full_map.js', 'app.js'];
const pref = { enabled: true, speed: 'compact', feather: 128, x: -24, y: 16, health: true, dpf: true, regen: true };
const get = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const read = (f) => fs.readFileSync(f);
function put(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.isBuffer(value) ? value : JSON.stringify(value));
    if (process.platform !== 'win32' && path.basename(file) === 'settings.json') {
        const uid = Number(path.basename(path.dirname(path.dirname(file))).slice(4));
        fs.chownSync(file, uid, uid);
        fs.chmodSync(file, 0o660);
    }
}

function run(release) {
    const pkg = get(path.join(release, 'package.json'));
    assert.strictEqual(pkg.name, 'robertn_waze_cluster');
    assert(patch.hashesFor(pkg.version), 'Unrecognized release: ' + pkg.version);
    const input = (name) => read(path.join(release, 'javascript', name));
    const stock = names.map(input);
    const changed = names.map((name, i) => patch.build(name, stock[i], pkg.version));
    const quiet = changed[1].toString().match(/    function keeperQuiet\(\) \{[\s\S]*?\n    \}/);
    assert(quiet);
    const env = {
        keeperExtras:{night:()=>true}, car:{data:()=>({})}, full:{}, hud:{},
        camShows:()=>false,call:{busy:()=>false},
        more:{left:()=>false,checkControl:()=>false,gearbox:()=>50,lowTyre:()=>[]},
        HOT:{oil:130,coolant:110,gearbox:115}
    };
    const allow = new Function(...Object.keys(env),quiet[0]+';return keeperQuiet();');
    const eligible = overrides=>allow(...Object.values(Object.assign({},env,overrides)));
    assert(eligible({}));
    for (const reason of [
        {keeperExtras:null},{keeperExtras:{night:()=>false}},{camShows:()=>true},{call:{busy:()=>true}},
        {full:{alert:true}},{hud:{goWant:{cluster:true}}},{hud:{cr:{quarantine:true}}},
        {car:{data:()=>({oil:135})}},{car:{data:()=>({coolant:117})}},
        ...['left','checkControl','gearbox','lowTyre'].map((k,i)=>({
            more:Object.assign({},env.more,{[k]:()=>[true,true,130,['FL']][i]})
        }))
    ]) assert(!eligible(reason), 'night mode must yield: '+JSON.stringify(reason));
    const panel = changed[1].toString().match(/    const toPanel = \(\) => \{[\s\S]*?\n    \};/);
    assert(panel);
    const frame = (map, opts = {}) => {
        let feedback, shown;
        const scope = Object.assign({}, env, {
            keeperExtras:{night:()=>true,nightFeedback:s=>{feedback=s;}},
            full:{map}, toFull:()=>{}, panelOn:()=>true, barAlone:()=>false,
            hud:{panel:items=>{shown=items;}},
            panelWarn:()=>[],
            panelItems:()=>[{label:'TIME'},{label:'KM/H'},{label:'MPH'},{hot:true},{warn:true},{kind:'tyrewarn'}]
        },opts);
        new Function(...Object.keys(scope),quiet[0]+'\n'+panel[0]+'\ntoPanel();')(...Object.values(scope));
        return {feedback,shown};
    };
    const map = {hosted:'night',cr:{ready:true,hostLayers:true,hostHide:true}};
    assert.strictEqual(frame(null,{panelOn:()=>false}).feedback,'waiting');
    assert.strictEqual(frame(map).feedback,'quiet');
    map.keeperMapHidden = true;
    assert.strictEqual(frame(map).feedback,'map');
    assert.deepStrictEqual(frame(map).shown,[{label:'KM/H'},{label:'MPH'},{hot:true},{warn:true},{kind:'tyrewarn'}]);
    assert.strictEqual(frame({cr:{ready:true,hostLayers:true}}).feedback,'unsupported');
    assert.strictEqual(frame({...map,keeperHideRefused:true}).feedback,'unsupported');
    assert.strictEqual(frame(map,{camShows:()=>true}).feedback,'warning');
    assert.deepStrictEqual(frame(map,{panelWarn:()=>[{warn:true}]}).shown,[{warn:true}]);
    const day = frame(map,{keeperExtras:{night:()=>false,nightFeedback:()=>assert.fail()}});
    assert.strictEqual(day.shown[0].label,'TIME');
    const gong = input('green_light.js');
    const base = fs.realpathSync(os.tmpdir());
    const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'keeper-patch-')));
    assert.strictEqual(path.dirname(root), base);
    assert(path.basename(root).startsWith('keeper-patch-'));
    const p = keeper.locations(root);
    const home = path.join(p.oap, 'oap_12322');
    const src = path.join(home, 'source', 'javascript');
    const target = (name) => path.join(src, name);
    const original = (name) => path.join(p.tool, 'original-' + name + '.json');
    const clusterPkg = path.join(home, 'source', 'package.json');
    const clusterData = path.join(home, 'data', 'settings.json');
    const app = path.join(p.oap, 'oap_12323');
    const settings = path.join(app, 'data', 'settings.json');
    const choose = (choice) => put(settings, { keeperExtras: choice });
    const install = (files) => names.forEach((name, i) => put(target(name), files[i]));
    const expectFiles = (files) => names.forEach((name, i) =>
        assert(read(target(name)).equals(files[i]), name + ' differs'));
    const ops = { authorizeMini: (uid) => uid === 12322 };
    const check = () => keeper.run(p, ops);
    const green = { greenLightCodes: 'b', greenLightLearned: { green: 2, red: [0] }, mapZoom: 14 };
    let patchedGong;
    function expect(phase, files) {
        const s = check();
        assert.strictEqual(s.phase, 'watching');
        assert.strictEqual(s.display.phase, phase);
        assert.deepStrictEqual(get(p.status).display, s.display);
        assert.strictEqual(s.gong, 'ready');
        assert.strictEqual(s.mini, true);
        assert.strictEqual(get(p.pin).profile, 'b');
        assert.deepStrictEqual(get(clusterData), green);
        const current = read(target('green_light.js'));
        if (!patchedGong) {
            assert(!current.equals(gong));
            assert(current.includes('mini-client.js') && current.includes("type: 'POC'") && !current.includes("type: 'SAMPLE_GONG'"));
            assert.strictEqual(get(p.gongBackup).original, gong.toString());
            patchedGong = current;
            if (['0.18.0','0.18.1','0.18.2','0.18.3'].includes(pkg.version)) {
                const code=current.toString().match(/    _playGong\(\) \{[\s\S]*?\n    \}/)[0];
                let plays=0,native=0,pending;
                const declaration=current.toString().match(/^const GONG_CALL = .+;$/m)[0];
                const host=new Function('require',declaration+'return {'+code+'};')(
                    ()=>({play:fn=>{plays++;pending=fn;}}));
                host._slow=()=>true;
                host.gongHandle=80;
                host.gong={};host.signals={call:(proxy,method,params)=>{
                    assert.strictEqual(method,'requestGong');
                    assert.strictEqual(params.type,'POC');
                    assert.strictEqual(params.duration,'SINGLE');
                    native++;
                }};
                host.timer=null;
                host._playGong();
                assert.strictEqual(plays,0);
                host.timer={};
                host._playGong();
                assert.strictEqual(plays,1);
                host.timer={}; // stopped and restarted during socket wait
                pending();
                assert.strictEqual(native,0);
                host._playGong();
                pending();
                assert.strictEqual(native,1);
                host._slow=()=>false;
                host._playGong();
                pending();
                assert.strictEqual(native,1,'no late fallback after moving');
                host.gong=null;
                host._slow=()=>true;
                host._playGong();
                assert.strictEqual(plays,4,'missing startup proxy must not suppress the helper');
                pending();
                assert.strictEqual(native,1);
            }
        } else assert(current.equals(patchedGong));
        expectFiles(files);
        return s;
    }

    const chown = fs.fchownSync, exec = cp.execFileSync, rename = fs.renameSync;
    try {
        if (process.platform === 'win32') fs.fchownSync = () => {};
        cp.execFileSync = (command) => {
            if (command === '/usr/bin/getfacl') return 'user::rw-\ngroup::r--\nother::r--\n';
            if (command === '/usr/bin/setfacl') return Buffer.alloc(0);
            throw new Error('Unexpected subprocess');
        };
        fs.mkdirSync(p.tool, { mode: 0o700 });
        put(p.registry, { userId: 12322 });
        put(clusterPkg, pkg);
        put(clusterData, green);
        put(target('kit/spec.json'), input('kit/spec.json'));
        const hud = input('hud_overlay.js');
        put(target('hud_overlay.js'), hud);
        put(target('green_light.js'), gong);
        // The gong interface is supplied by the MGU, not the release tarball.
        put(path.join(home, 'someipInterfaces', 'de_bmw_infotainment_gp_gongplayer_IGPCommand.json'),
            { methods: { requestGong: { schema: { e: [
                { n: 'duration', t: 'Enum', e: { SINGLE: 0 } },
                { n: 'type', t: 'Enum', e: { SAMPLE_GONG: 16, POC: 12 } }
            ] } } } });
        install(stock);
        // No companion settings -> original profile and gong maintenance only.
        expect('off', stock);
        // Replay an update over the 0.8.18–21 wrapper with the wrong fallback.
        if (patchedGong.includes('this.timer === session')) {
            const previous=patchedGong.toString().replace("type: 'POC'", "type: 'SAMPLE_GONG'")
                .replace('if (!this.timer) return;', 'if (!this.gong || !this.signals.call) return;')
                .replace('this.timer === session && this.gong && this.signals.call && this._slow() && ', 'this.timer === session && ');
            put(target('green_light.js'), Buffer.from(previous));
            assert.strictEqual(expect('off', stock).gongPatched,true);
            assert.strictEqual(get(p.gongBackup).original, gong.toString());
            assert.strictEqual(expect('off', stock).gongPatched,undefined);
        }
        put(path.join(path.dirname(p.registry), 'cluster_light_keeper.json'), { userId: 12323 });
        put(path.join(app, 'source', 'package.json'), { name: 'cluster_light_keeper' });
        choose({ enabled: 'true' });
        expect('off', stock);
        choose(pref);
        put(clusterPkg, Object.assign({}, pkg, { version: '0.9.164' }));
        assert.strictEqual(expect('unsupported', stock).display.reason, 'version');
        // A known version with the wrong source pair must also be rejected.
        put(clusterPkg, Object.assign({}, pkg, { version: pkg.version === '0.9.166' ? '0.9.163' : '0.9.166' }));
        assert.strictEqual(expect('unsupported', stock).display.reason, 'files');
        put(clusterPkg, pkg);
        fs.unlinkSync(target(names[1]));
        assert.strictEqual(check().display.reason, 'missing');
        assert(read(target(names[0])).equals(stock[0]));
        // Even a single altered byte in the second file must block both writes.
        const altered = Buffer.concat([stock[1], Buffer.from('\n')]);
        put(target(names[1]), altered);
        expect('unsupported', [stock[0], altered]);
        for (const n of names) assert(!fs.existsSync(original(n)));
        install(stock);

        // A new release tag with the same renderer must survive both the
        // first patch and the next check with an already patched pair.
        put(clusterPkg, Object.assign({}, pkg, {version:'999.0.0-beta'}));
        expect('unsupported', stock);
        put(clusterPkg, Object.assign({}, pkg, {version:'999.0.0'}));
        put(target('hud_overlay.js'), Buffer.concat([hud, Buffer.from(' ')]));
        expect('unsupported', stock);
        put(target('hud_overlay.js'), hud);
        put(target(names[1]), altered);
        expect('unsupported', [stock[0], altered]);
        for (const n of names) assert(!fs.existsSync(original(n)));
        install(stock);
        assert.strictEqual(expect('ready', changed).version, '999.0.0');
        assert.deepStrictEqual(expect('ready', changed).display.config, pref);
        put(target(names[1]), altered);
        expect('unsupported', [changed[0], altered]);
        install(changed);
        choose({enabled:false});
        expect('off', stock);
        assert(read(target('hud_overlay.js')).equals(hud));
        choose(pref);
        put(clusterPkg, pkg);

        const priorStatus = read(p.status);
        put(p.deployLock, {});
        assert.deepStrictEqual(check(), { phase: 'deploying' });
        assert(read(p.status).equals(priorStatus));
        expectFiles(stock);
        fs.unlinkSync(p.deployLock);

        // Deployment begins just after the first atomic swap. The remaining
        // source must stay stock until the lock disappears.
        fs.renameSync = (from, to) => {
            rename(from, to);
            if (to === target(names[0])) put(p.deployLock, {});
        };
        try { expect('retry', [changed[0], stock[1]]); }
        finally { fs.renameSync = rename; }
        assert.strictEqual(check().phase, 'deploying');
        fs.unlinkSync(p.deployLock);
        assert.deepStrictEqual(expect('ready', changed).display.config, pref);
        if (stock[0].includes('const TITLE_RECT') && !stock[0].includes('const g = this.geomOf;')) {
            const helper = require.resolve('../components/cluster-light-keeper-helper/files/cluster-patch');
            const previousMap = new Function('module','require',read(helper).toString() +
                '\nreturn raw=>withHostFeedback(nightMap(transformMap(raw)));')(
                    {exports:{}},require('module').createRequire(helper));
            const oldMap = Buffer.from(previousMap(stock[0].toString()));
            assert(!oldMap.equals(changed[0]));
            install([oldMap, changed[1]]);
            expect('ready', changed);
        }
        // A 0.6.20 install keeps its original backup across an in-place upgrade.
        // Recreate the prior app and check it against the known deployed hash.
        if (pkg.version === '0.10.3') {
            // Pin both historical transforms to the actual 0.6.22 output.
            const helper = require.resolve('../components/cluster-light-keeper-helper/files/cluster-patch');
            const prev = new Function('module','require',read(helper).toString() +
                '\nreturn [raw=>nightMap(transformMap(raw)), raw=>nightApp(withRegen(transformApp(raw)))];')(
                    {exports:{}},require('module').createRequire(helper));
            const installed = prev.map((build,i)=>Buffer.from(build(stock[i].toString())));
            assert.deepStrictEqual(installed.map(patch.hash),[
                '9ae8a038a025e65e2a50228ad750c408ceb205c82733c2cb51d5bec0464400f0',
                '41f08177bb89712f0161261b160c5a95f0a1bcbbc41a094fdcfbed48b9b4c0f2'
            ]);
            install(installed);
            expect('ready',changed);
            const old = new Function('module','require',read(helper).toString() +
                '\nreturn [transformMap, raw=>withRegen(transformApp(raw))];')(
                    {exports:{}},require('module').createRequire(helper));
            const last = old.map((build,i)=>Buffer.from(build(stock[i].toString())));
            assert.deepStrictEqual(last.map(patch.hash),[
                '6d4c627cf62c5d846c0cc471d334c5b5ca4c011558dc376dbfda9106c7409f72',
                'ac44d897f2183f7acd4c16103f0f6c63e097fd40d09df6c3af7a1e856a6d057f'
            ]);
            install(last);
            expect('ready',changed);
            const prior = Buffer.from(last[1].toString().replace(/    let keeperRegen = null;[\s\S]+?(?=    let hudAt = 0, panelAt = 0;)/, '')
                .replace('        if (keeperRegen) keeperRegen.tick();\n', '')
                .replace(' || !!(keeperRegen && keeperRegen.enabled())', ''));
            assert.strictEqual(patch.hash(prior), '9da4b734366e526d4e8ecfac5fb715899b88be20bce92e61ec8fa1fce486a00f');
            const edited = Buffer.concat([prior, Buffer.from('\n')]);
            install([changed[0], edited]);
            expect('unsupported', [changed[0], edited]);
            install([changed[0], prior]);
            expect('ready', changed);
        }
        names.forEach((n, i) => {
            const saved = get(original(n));
            assert(zip.gunzipSync(Buffer.from(saved.gzip, 'base64')).equals(stock[i]));
            assert(!changed[i].equals(stock[i]));
        });
        const ino = names.map((n) => fs.statSync(target(n)).ino);
        choose({ enabled: true, feather: 999, speed: 'bogus', x: '24', y: 888 });
        assert.deepStrictEqual(expect('ready', changed).display.config,
            { enabled: true, feather: 40, speed: 'standard', x: 0, y: 0, health: false, dpf: false, regen: true });
        assert.deepStrictEqual(names.map((n) => fs.statSync(target(n)).ino), ino);

        // Never roll back unknown edits or restore a corrupted backup.
        choose({ enabled: false });
        const manual = Buffer.concat([changed[0], Buffer.from('// local edit\n')]);
        put(target(names[0]), manual);
        assert.strictEqual(expect('unsupported', [manual, changed[1]]).display.reason, 'files');
        install(changed);
        const backup = original(names[1]), saved = read(backup);
        fs.unlinkSync(backup);
        expect('unsupported', changed);
        put(backup, { gzip: zip.gzipSync(altered).toString('base64') });
        assert.strictEqual(expect('unsupported', changed).display.reason, 'backup');
        put(backup, saved);
        const order = [];
        fs.renameSync = (from, to) => {
            if (path.dirname(to) === src) order.push(path.basename(to));
            rename(from, to);
        };
        try { expect('off', stock); }
        finally { fs.renameSync = rename; }
        assert.deepStrictEqual(order, ['app.js', 'full_map.js']);
        expect('off', stock);

        // A Night-only install must leave card selection and diagnostic
        // sampling off. Switching the display option off must not remove it.
        put(settings,{nightCluster:true});
        const onlyNight = expect('ready',changed).display;
        assert.strictEqual(onlyNight.night,true);
        assert.strictEqual(onlyNight.config.enabled,false);
        put(settings,{nightCluster:true,keeperExtras:{enabled:false}});
        expect('ready',changed);
        put(settings,{nightCluster:false,keeperExtras:{enabled:false}});
        expect('off',stock);

        // A Store reinstall resets both the original sources and profile.
        choose(pref);
        expect('ready', changed);
        install(stock);
        put(clusterData, Object.assign({}, green, { greenLightCodes: 'auto' }));
        put(target('green_light.js'), gong);
        put(p.deployLock, {});
        assert.strictEqual(check().phase, 'deploying');
        assert.strictEqual(get(clusterData).greenLightCodes, 'auto');
        assert(read(target('green_light.js')).equals(gong));
        expectFiles(stock);
        fs.unlinkSync(p.deployLock);
        const restored = expect('ready', changed);
        assert(restored.corrected && restored.gongPatched);
        assert.strictEqual(restored.restored, 1);
        assert.strictEqual(restored.lastRestored, pkg.version);
        choose({ enabled: false });
        expect('off', stock);
        // A Store update keeps THE 7's settings and old backup files. A
        // partial install must not mix builds or restore the older originals.
        const from = pkg.version === '0.18.1' ? '0.18.0' : pkg.version === '0.18.0' ? '0.17.2' : pkg.version === '0.10.4' ? '0.10.3' : '0.10.4';
        const previous = path.join(path.dirname(release), 'robertn_waze_cluster@' + from);
        if (pkg.version !== '0.10.5' && fs.existsSync(path.join(previous,'javascript/kit/spec.json')) && (pkg.version === '0.10.4' || stock[0].includes('const TITLE_RECT'))) {
            const old = names.map(name => read(path.join(previous, 'javascript', name)));
            const previousBuild = patch.resolveVersion(from,{
                'full_map.js':patch.hash(old[0]), 'app.js':patch.hash(old[1]),
                'hud_overlay.js':patch.hash(read(path.join(previous,'javascript/hud_overlay.js')))
            });
            assert(previousBuild, 'Unverified previous set: '+from);
            const was = old.map((buf,i) => patch.build(names[i], buf, previousBuild));
            put(clusterPkg, get(path.join(previous,'package.json')));
            put(target('kit/spec.json'), read(path.join(previous,'javascript/kit/spec.json')));
            put(target('hud_overlay.js'), read(path.join(previous,'javascript/hud_overlay.js')));
            install(old);
            choose(pref);
            expect('ready', was);
            put(clusterPkg, pkg);
            put(target('kit/spec.json'), input('kit/spec.json'));
            // 0.18.1 changed only the HUD of the pinned trio. Reject
            // the old HUD, then accept the unchanged JS pair after the update.
            if (pkg.version === '0.18.1') {
                assert(old[0].equals(stock[0]) && old[1].equals(stock[1]));
                expect('unsupported', was);
            }
            put(target('hud_overlay.js'), hud);
            put(target(names[0]), stock[0]);
            if (pkg.version !== '0.18.1') expect('unsupported', [stock[0], was[1]]);
            put(target(names[1]), stock[1]);
            assert.deepStrictEqual(expect('ready', changed).display.config, pref);
            choose({enabled:false});
            expect('off', stock);
        }
        // Simulate an installation with no knowledge of this or any later
        // release. Compare the entire result with the independently pinned
        // lifecycle above, including a stale backup from a different build.
        if (/^0\.(13|14|15|16|17|18)\./.test(pkg.version) && pkg.version !== '0.13.0') {
            const pins = require('../components/cluster-light-keeper-helper/files/cluster-releases.json');
            const prior = Object.assign({},pins), proof = pins[pkg.version];
            const receipt = path.join(p.tool,'cluster-release.json');
            const companion = path.join(app,'source','package.json');
            put(companion,{name:'cluster_light_keeper',version:'0.8.22'});
            const pkg7 = keeper.keeperPackage(p);
            let calls = 0;
            const verify = (hashes) => keeper.verifyPending(p,pkg7,5050,(_,args)=>{
                assert.strictEqual(args[1],pkg.version);
                calls++;
                return JSON.stringify(hashes);
            });
            try {
                for (const v in pins) if (/^0\.(13|14|15|16|17|18)\./.test(v) && v !== '0.13.0') delete pins[v];
                assert(patch.candidate(pkg.version));
                choose(pref);
                if (proof['app.js'] !== pins['0.13.0']['app.js']) {
                    assert.strictEqual(expect('unsupported',stock).display.reason,'verify');
                    put(p.deployLock,{});
                    verify(proof);
                    assert.strictEqual(calls,0);
                    fs.unlinkSync(p.deployLock);
                    verify({});
                    assert.strictEqual(expect('unsupported',stock).display.reason,'offline');
                    verify(proof);
                    assert.strictEqual(calls,1);
                    choose({enabled:false});
                    expect('off',stock);
                    choose(pref);
                    assert.strictEqual(expect('unsupported',stock).display.reason,'verify');
                    verify(proof);
                    verify(proof);
                    assert.strictEqual(calls,2);
                    put(target('hud_overlay.js'),Buffer.concat([hud,Buffer.from(' ')]));
                    expect('unsupported',stock);
                    put(target('hud_overlay.js'),hud);
                    assert.strictEqual(expect('ready',changed).display.adapted,true);
                    install([changed[0],stock[1]]);
                    expect('ready',changed);
                    install([changed[0],altered]);
                    expect('unsupported',[changed[0],altered]);
                    install(changed);
                }
                expect('ready',changed);
                choose({enabled:false});
                expect('off',stock);
                if (pkg.version === '0.15.6') {
                    // Simulate a verified upstream change to just the style
                    // hook and HUD; neither should cost the user BC pages.
                    const map = Buffer.from(stock[0].toString().replace('let digitWidth = null;', 'let digitWidth=null;'));
                    const other = Buffer.from(hud.toString().replace('_drop(name) {','_drop(name){'));
                    const minimal = [map,stock[1]];
                    put(target('hud_overlay.js'),other);
                    install(minimal);
                    choose(pref);
                    function authenticate() {
                        fs.unlinkSync(receipt);
                        assert.strictEqual(expect('unsupported',minimal).display.reason,'verify');
                        verify({'app.js':patch.hash(minimal[1]),'full_map.js':patch.hash(map),'hud_overlay.js':patch.hash(other)});
                    }
                    authenticate();
                    const d = check().display;
                    assert(d.phase === 'ready' && !d.layout && !d.alerts);
                    assert(read(target('full_map.js')).includes('keeperDraw'));
                    assert(read(target('app.js')).includes('keeperExtras.pages()'));
                    assert(!read(target('app.js')).includes('keeperRegen'));
                    choose({enabled:false});
                    expect('off',minimal);
                    minimal[1] = Buffer.from(stock[1].toString().replace('function bcPress(from)', 'function anotherButton(from)'));
                    install(minimal);
                    choose(pref);
                    authenticate();
                    assert.strictEqual(expect('unsupported',minimal).display.reason,'interface');
                }
            } finally { Object.assign(pins,prior); }
        }
        console.log('Keeper patch lifecycle passed:', pkg.version);
    } finally {
        fs.fchownSync = chown;
        cp.execFileSync = exec;
        fs.renameSync = rename;
        fs.rmSync(root, { recursive: true, force: true });
    }
}
const explicit = process.argv.slice(2);
const releases = explicit.length ? explicit.map((f) => path.resolve(f)) : Object.keys(require('../components/cluster-light-keeper-helper/files/cluster-releases.json'))
    .map((v) => path.resolve(__dirname, '../work/robertn_waze_cluster@' + v)).filter(fs.existsSync);
if (!releases.length) console.log('SKIP patch lifecycle: supply unpacked supported Cluster Functions directories');
releases.forEach(run);
