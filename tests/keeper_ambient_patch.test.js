'use strict';

// Offline replay: pass an Ambient Config source directory or a .tgz and
// (optionally) the path to its javascript folder inside the archive.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const cp = require('child_process');
const patch = require('../components/cluster-light-keeper-helper/files/ambient-patch');
const keeper = require('../components/cluster-light-keeper-helper/files/keeper');
const version = '2.8.24', name = 'control.js';
const source = process.argv[2] || path.resolve(__dirname, '../work/ambient_config2@' + version);
function read(file) {
    if (fs.statSync(source).isDirectory()) return fs.readFileSync(path.join(source, 'javascript', file));
    const prefix = process.argv[3] || 'javascript';
    return cp.execFileSync('tar', ['-xOf', path.resolve(source), prefix + '/' + file], {maxBuffer:128*1024});
}

assert.strictEqual(patch.hashesFor('2.8.16'), null);
assert.strictEqual(patch.dependencyHashesFor('2.8.25'), null);
assert.throws(() => patch.build(name, Buffer.from('not stock'), version));
if (!process.argv[2] && !fs.existsSync(source)) {
    console.log('SKIP ambient replay: supply Ambient Config 2.8.24 source directory or release archive');
} else {
    run();
}

// A standalone Cockpit Tools + Ambient Config installation. No Cluster
// Functions registration or live service is required for the Night lease.
function integration(original, patched, deps) {
    const base=fs.realpathSync(require('os').tmpdir());
    const root=fs.realpathSync(fs.mkdtempSync(path.join(base,'keeper-ambient-')));
    assert.strictEqual(path.dirname(root),base);
    assert(path.basename(root).startsWith('keeper-ambient-'));
    const p=keeper.locations(root);
    const ambient=path.join(p.oap,'oap_12205','source');
    const app=path.join(p.oap,'oap_12323');
    const settings=path.join(app,'data','settings.json');
    const backup=path.join(p.tool,'original-ambient.json');
    const js=file=>path.join(ambient,'javascript',file);
    const put=(file,data)=>{
        fs.mkdirSync(path.dirname(file),{recursive:true});
        fs.writeFileSync(file,Buffer.isBuffer(data)?data:JSON.stringify(data));
        if (file===settings && process.platform!=='win32') fs.chownSync(file,12323,12323);
    };
    const bytes=()=>fs.readFileSync(js(name));
    const expect=(phase,expected)=>{
        const status=keeper.run(p);
        assert.strictEqual(status.phase,'not_installed','Cluster Functions must not be required');
        assert.strictEqual(status.ambient.phase,phase);
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(p.status,'utf8')).ambient,status.ambient);
        assert(bytes().equals(expected));
        return status.ambient;
    };
    const chown=fs.fchownSync, exec=cp.execFileSync;
    let lockDuringCopy=false;
    try {
        if (process.platform==='win32') fs.fchownSync=()=>{};
        cp.execFileSync=command=>{
            if (command==='/usr/bin/getfacl') return 'user::rw-\ngroup::r--\nother::r--\n';
            if (command==='/usr/bin/setfacl') {
                if (lockDuringCopy) put(p.deployLock,{});
                return Buffer.alloc(0);
            }
            throw Error('Unexpected subprocess '+command);
        };
        fs.mkdirSync(p.tool,{mode:0o700});
        put(path.join(path.dirname(p.registry),'ambient_config2.json'),{userId:12205});
        put(path.join(path.dirname(p.registry),'cluster_light_keeper.json'),{userId:12323});
        put(path.join(app,'source','package.json'),{name:'cluster_light_keeper',version:'0.6.24'});
        put(path.join(ambient,'package.json'),{name:'ambient_config2',version});
        for (const [file,data] of Object.entries(deps)) put(js(file),data);
        put(js(name),original);
        expect('off',original);
        put(settings,{nightCluster:'true'});
        expect('off',original);
        put(settings,{nightCluster:true});
        const changed=Buffer.concat([deps['lights.js'],Buffer.from('\n')]);
        put(js('lights.js'),changed);
        assert.strictEqual(expect('unsupported',original).reason,'files');
        assert(fs.readFileSync(js('lights.js')).equals(changed));
        put(js('lights.js'),deps['lights.js']);
        put(p.deployLock,{});
        assert.deepStrictEqual(keeper.run(p),{phase:'deploying'});
        assert(bytes().equals(original));
        assert(!fs.existsSync(backup));
        fs.unlinkSync(p.deployLock);
        // A deployment starting during staging also prevents the rename.
        lockDuringCopy=true;
        expect('retry',original);
        lockDuringCopy=false;
        fs.unlinkSync(p.deployLock);
        expect('ready',patched);
        assert(Buffer.from(JSON.parse(fs.readFileSync(backup,'utf8')).original,'base64').equals(original));
        const ino=fs.statSync(js(name)).ino;
        expect('ready',patched);
        assert.strictEqual(fs.statSync(js(name)).ino,ino,'must not replace an already patched file');
        put(settings,{nightCluster:false});
        const edited=Buffer.concat([patched,Buffer.from('\n')]);
        put(js(name),edited);
        assert.strictEqual(expect('unsupported',edited).reason,'files');
        put(js(name),patched);
        expect('off',original);
        for (const [file,data] of Object.entries(deps)) assert(fs.readFileSync(js(file)).equals(data));
        console.log('Ambient Config standalone install, lock, drift and removal passed:',version);
    } finally {
        fs.fchownSync=chown;
        cp.execFileSync=exec;
        fs.rmSync(root,{recursive:true,force:true});
    }
}

function run() {
    const original = read(name);
    const dependencies = patch.dependencyHashesFor(version);
    const input = {};
    for (const file of Object.keys(dependencies)) {
        input[file] = read(file);
        assert.strictEqual(patch.hash(input[file]), dependencies[file], file);
    }
    const patched = patch.build(name, original, version);
    assert(!patched.equals(original));
    assert(patch.restore(name, patched, version).equals(original));
    assert.throws(() => patch.build(name, original, '2.8.25'));
    assert.throws(() => patch.build('lights.js', original, version));
    assert.throws(() => patch.build(name, patched, version));
    assert.throws(() => patch.restore(name, Buffer.concat([patched, Buffer.from('\n')]), version));
    integration(original,patched,input);

    // Only the pinned host code above can enter this replay. No timers,
    // vehicle bindings, settings files, or host filesystem in its context.
    let now = 1800000000000, session = 0, poll = null, reader = true;
    const replies = [], requests = [];
    const share = {
        read() { return session; },
        ack(...args) { replies.push(args); return true; }
    };
    const modules = {events:require('events'), fs:{statSync(){ throw Error('absent'); }}};
    function load(file, bytes) {
        const box = {
            module:{exports:{}}, process:{env:{}}, Date:{now:()=>now},
            require(key) {
                if (key === '/var/opt/mgu-cluster-light-keeper/current/night-share.js' && reader) return share;
                if (Object.prototype.hasOwnProperty.call(modules,key)) return modules[key];
                throw Error('No dependency: '+key);
            },
            setTimeout(){}, clearTimeout(){},
            setInterval(fn,ms){ assert(!poll); assert.strictEqual(ms,300); poll=fn; return fn; },
            clearInterval(fn){ assert.strictEqual(fn,poll); poll=null; }
        };
        vm.runInNewContext(bytes.toString('utf8'),box,{filename:file,timeout:1000});
        modules['./'+file.slice(0,-3)] = box.module.exports;
        return box.module.exports;
    }
    load('lin.js',input['lin.js']);
    load('scenes.js',input['scenes.js']);
    const {Lights} = load('lights.js',input['lights.js']);
    const {Control} = load(name,patched);
    const known = [
        {bus:0,nad:1,name:'Driver front door line',part:'upper',x:0,y:0.2},
        {bus:0,nad:2,name:'Dash line',part:'upper',x:0.5,y:0.25},
        {bus:1,nad:1,name:'Footwell passenger rear',part:'lower',x:1,y:0.3}
    ];
    const lights = new Lights({known});
    lights._kick = () => {}; // No diagnostic transport; inspect the host's queue instead.
    const [door,dash,foot] = lights.lights;
    const zone = {rgb:[64,255,0],bright:100};
    const scene = {kind:'solid',upper:zone,lower:zone,speed:2};
    const values = {on:false,follow:true,mode_adaptive:scene,doorRed:true,turnGlow:true,hazardRed:true};
    const control = new Control({
        lights, ambient:{mode:()=>'adaptive',on(){}},
        settings:{get:k=>values[k],set:(...args)=>requests.push(args)},log:{info(){},warn(){}}
    });
    function tick(expected) {
        now += 300;
        const count = replies.length;
        poll();
        if (!expected) return assert.strictEqual(replies.length,count);
        assert.strictEqual(replies.length,count+1);
        assert.deepStrictEqual(replies[count],['ambient',session,expected,now]);
    }

    control.start();
    control.night(true);
    tick();
    assert.strictEqual(lights.at(dash).bright,50);
    session=now;
    tick('waiting');
    assert.strictEqual(lights.at(dash).bright,0);
    // Inspect the actual frame builder: zero brightness while retaining
    // scene ownership, not the command that hands back to BMW's own colour.
    const frame = lights._next().frame;
    assert.strictEqual(frame[3],1);
    assert.strictEqual(frame[4],0);
    const seen = light => lights._last.set(light,{bright:0,at:now,hold:60,rgb:zone.rgb});
    seen(door);
    tick('waiting');
    seen(dash);
    seen(foot);
    tick('dim');
    control.night(false);
    assert.strictEqual(lights.at(dash).bright,0);
    control.doors(['driver front']);
    lights._phase=true;
    tick('waiting');
    assert.strictEqual(lights.at(door).bright,100);
    assert.strictEqual(lights.at(foot),null);
    assert.strictEqual(lights.at(dash).bright,0);
    control.doors([]);
    control.turn('both');
    lights._phase=true;
    assert.strictEqual(lights.at(dash).bright,100);
    control.turn('left');
    assert.strictEqual(lights.at(door).bright,100);
    control.turn(null);
    lights.error='no response';
    tick('error');
    lights.error=null;
    lights._holds.add('comfort');
    tick('waiting');
    lights._holds.clear();
    session=0;
    tick();
    assert.strictEqual(lights.at(dash).bright,100,'use current day/night state on wake');
    session=now;
    tick('dim');
    reader=false;
    tick();
    assert.strictEqual(lights.at(dash).bright,100,'missing reader must release dimming');
    reader=true;
    values.follow=false;
    control.apply();
    tick('stock');
    assert.strictEqual(lights.at(dash),null,'must not invent a custom scene');
    values.follow=true;
    control.apply();
    assert.strictEqual(lights.at(dash).bright,0);
    control.away(true);
    tick('waiting');
    assert.strictEqual(lights.at(dash),null);
    control.stop();
    assert.strictEqual(poll,null);

    const rebooted=new Control({lights,settings:control.settings,ambient:control.ambient,log:control.log});
    rebooted.start();
    assert.strictEqual(lights.at(dash).bright,0,'existing lease at startup');
    rebooted.night(true);
    rebooted.stop();
    assert.strictEqual(lights.at(dash).bright,50);
    assert.deepStrictEqual(requests,[],'no preference writes');
    console.log('Ambient Config overlay, acknowledgements, priority warnings and byte-exact rollback passed:',version);
}
