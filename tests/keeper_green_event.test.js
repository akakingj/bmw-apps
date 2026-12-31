'use strict';

// Replay the real Cluster Functions camera and BMW foresight subscriptions.
// The helper socket and BMW services are simulated, but both the embedded
// client and the automatic/manual THE 7 preview player are real.
const assert = require('assert');
const {EventEmitter} = require('events');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const patch = require('../components/cluster-light-keeper-helper/files/green-patch');
const {preview} = require('../apps/cluster_light_keeper/mini-preview');
const GONG = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';
const VEHICLE = 'de.bmw.infotainment.vehicle.Vehicle2';
const TOKEN = '0123456789abcdef01234567';
const flush = () => new Promise(resolve => setImmediate(resolve));

// Each process owns its own handle sequence. Compare everything but its counter.
function request(proxy, method, fields, timeout) {
    const params = JSON.parse(JSON.stringify(fields));
    const validHandle = Number.isInteger(params.handle) && params.handle >= 0 && params.handle <= 255;
    delete params.handle;
    return {name:proxy.name, instance:proxy.instance, method, params, timeout, validHandle};
}

async function manual() {
    const calls = [];
    let handlers;
    const signals = {
        async watch(name, instance, h) {
            handlers = h;
            return {proxy:{name, instance, isAvailable:()=>true}};
        },
        async call(...args) {
            calls.push(request(...args));
            handlers.gongStatusChangeAndConfirmation({
                identifier:args[2].identifier, gongHandle:args[2].handle, gongStatus:'PLAYING'
            });
        }
    };
    assert.match(await preview({signals}, ()=>false, undefined, async()=>{}), /reported POC playback/);
    assert.deepStrictEqual(calls, [{name:GONG, instance:'1', method:'requestGong',
        params:{location:0, identifier:208, duration:'SINGLE', type:'POC', distance:0, angle:0},
        timeout:1150, validHandle:true}]);
    return calls;
}

function clock() {
    let now = 1700000000000;
    const timers = new Map();
    function schedule(fn, ms, repeat) {
        const id = {unref() {}};
        timers.set(id, {fn, at:now+ms, repeat});
        return id;
    }
    const cancel = id => timers.delete(id);
    return {
        env: {
            Date:class extends Date { static now() { return now; } },
            setTimeout:(fn, ms)=>schedule(fn, ms), clearTimeout:cancel,
            setInterval:(fn, ms)=>schedule(fn, ms, ms), clearInterval:cancel
        },
        async advance(ms) {
            const end = now + ms;
            await flush();
            for (;;) {
                const due = [...timers.entries()].sort((a,b)=>a[1].at-b[1].at)[0];
                if (!due || due[1].at > end) break;
                const [id, timer] = due;
                now = timer.at;
                if (timer.repeat) timer.at += timer.repeat;
                else cancel(id);
                timer.fn();
                await flush();
            }
            now = end;
        }
    };
}

// Mirror mini-server's TRY then OK/SKIP handshake without opening any socket.
// Only the helper's own speed observation can authorize its player.
function fakeHelper(env, mode, calls, blocked) {
    const state = {connections:0, writes:[], speeds:0, closed:0, jobs:[]};
    async function receive(socket) {
        let gong, started = false, accepted = false;
        const reply = word => socket.emit('data', Buffer.from(word+'\n'));
        const signals = {
            async watch(name, instance, hooks) {
                if (instance !== '1') blocked.push(instance);
                if (name === VEHICLE) {
                    ++state.speeds;
                    hooks.statusCarSpeed2({speedVehicleCentreOfGravity:mode === 'tooFast' ? 641 : 0});
                    return {shutdown:async()=>++state.closed};
                }
                if (name !== GONG) blocked.push(name);
                gong = hooks;
                return {proxy:{name, instance, isAvailable:()=>true}};
            },
            async call(...args) {
                calls.push(request(...args));
                const {identifier,handle} = args[2];
                gong.gongStatusChangeAndConfirmation({
                    identifier, gongHandle:mode === 'foreign' ? (handle+1)&255 : handle,
                    gongStatus:mode === 'declined' ? 'INTERRUPTED' : 'PLAYING'
                });
            }
        };
        const sleep = ms => new Promise(resolve => env.setTimeout(resolve, ms));
        const result = await preview({signals}, ()=>false, undefined, sleep, {
            automatic:true,
            beforeRequest() { started = true; reply('TRY'); },
            accepted() { accepted = started; }
        });
        if (mode === 'lost') return socket.emit('close');
        if (mode === 'silent') return;
        if (!started) reply('TRY');
        reply(accepted && result === 'BMW reported POC playback.' ? 'OK' : 'SKIP');
    }
    state.createConnection = address => {
        if (address !== '/run/mgu-cluster-light-keeper-mini/clip.sock') blocked.push(address);
        ++state.connections;
        const socket = new EventEmitter();
        socket.destroy = () => {};
        socket.write = line => {
            state.writes.push(line);
            if (mode === 'dropped') return socket.emit('close'); // no TRY; delivery still possible
            state.jobs.push(receive(socket));
        };
        env.setTimeout(()=>mode === 'offline' ? socket.emit('error', Error('Unavailable')) : socket.emit('connect'), 5);
        return socket;
    };
    return state;
}

async function replay(source, route, o, expected) {
    const {env, advance} = clock();
    const calls = [], blocked = [], shown = [], receipts = [];
    const helper = fakeHelper(env, o.helper, calls, blocked);
    const mod = {exports:{}};
    vm.runInNewContext(source, {...env, module:mod, __dirname:'/source/javascript', process:{pid:12345}, require(name) {
        if (name === 'events') return require('events');
        if (name === 'net') return helper;
        if (name === 'fs') return {watchFile() {}, writeFileSync(file, value) {
            if (!file.endsWith('/data/the7-green.json')) blocked.push(file);
            receipts.push(JSON.parse(value));
        }};
        blocked.push(name);
        throw Error('Unexpected dependency: ' + name);
    }}, {filename:'green_light.js'});

    let speed = 20, camera, foresight, speedWatch, closed = 0, watches = 0, proxies = 0;
    const signals = {
        async watch(name, instance, hooks) {
            if (hooks.displayForesight) {
                foresight = hooks.displayForesight;
                return {available:true};
            }
            if (name !== VEHICLE || instance !== '1') blocked.push(name);
            watches++;
            speedWatch = raw => hooks.statusCarSpeed2({speedVehicleCentreOfGravity:raw});
            if (o.delay) env.setTimeout(()=>speedWatch(0), o.delay);
            else if (!o.noSample) speedWatch(o.raw === undefined ? 0 : o.raw);
            return {available:true, proxy:{isAvailable:()=>true}, shutdown:async()=>closed++};
        },
        async proxy(name, instance) {
            if (name === GONG && ++proxies === 1 && o.missing) throw Error('Startup unavailable');
            return {name, instance, isAvailable:()=>true};
        },
        async on(proxy, event, callback) {
            if (event === 'RecognitionTrafficLightCamera') camera = callback;
        },
        async call(...args) {
            calls.push(request(...args));
            if (o.reject) throw Error('Declined');
            if (o.timeout) return new Promise((_, reject)=>
                env.setTimeout(()=>reject(Error('Timeout')), args[3]));
        }
    };
    const light = new mod.exports.GreenLight({
        signals, log:{info() {}, warn() {}}, speed:()=>speed, now:env.Date.now, codes:()=>'b'
    });
    light.on('show', event => { if (event && event.go) shown.push(event.colour); });
    await light.start();
    await advance(500); // camera ignores lights until the car has driven
    speed = o.speed === undefined ? 0 : o.speed;
    const emit = green => route === 'camera' ? camera({
        trafficLightID:1, trafficLightColor:green ? 2 : 0, trafficLightArrow:0,
        trafficLightPositionX:20, trafficLightPositionY:0
    }) : foresight({dispForesightEvent:green ? 'AMPEL_GRUEN' : 'AMPEL_ROT'});
    async function transition() {
        if (!o.greenOnly) {
            emit(false);
            await advance(350);
            emit(false);
            await advance(650);
        }
        emit(true);
        await advance(350);
        emit(true);
    }
    if (o.stopped) light.stop();
    await transition();
    await flush();
    if (o.restart) {
        light.stop();
        await light.start();
    }
    if (o.depart) speed = 25;
    if (o.duplicate) await transition();
    await advance(6000); // settle late signals, timeouts and any accidental retries
    await Promise.all(helper.jobs);
    light.stop();
    const label = route + ' ' + JSON.stringify(o);
    assert.deepStrictEqual(blocked, [], label);
    assert.deepStrictEqual(calls, expected, label);
    assert.strictEqual(closed, watches, 'leaked speed watch: ' + label);
    assert.strictEqual(receipts[0].result, 'loaded', label);
    assert(receipts.every(r=>r.token===TOKEN), label);
    const sent = expected.length > 0 || o.helper === 'tooFast' || o.helper === 'dropped';
    const direct = o.helper === 'offline';
    assert.strictEqual(helper.connections, sent ? 1 : 0, label);
    assert.strictEqual(helper.writes.length, sent && !direct ? 1 : 0, label);
    assert.strictEqual(helper.speeds, o.helper === 'dropped' ? 0 : helper.writes.length, label);
    assert.strictEqual(helper.closed, helper.speeds, 'leaked helper speed watch: ' + label);
    if (sent) {
        if (!direct) assert.match(helper.writes[0], /^\d{13}\n$/, label);
        assert.strictEqual(receipts.length, 2, label);
        assert.strictEqual(receipts[1].route, direct ? 'direct-poc' : 'preview-poc', label);
        const result = direct ? (o.reject || o.timeout ? 'unconfirmed' : 'requested') :
            (o.helper ? 'unconfirmed' : 'playing');
        assert.strictEqual(receipts[1].result, result, label);
    }
    if (expected.length) assert.deepStrictEqual(shown, ['green'], 'GO/quiet time: ' + label);
}

async function run(folder, expected) {
    const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.name, 'robertn_waze_cluster');
    const original = fs.readFileSync(path.join(folder, 'javascript', 'green_light.js'), 'utf8');
    const built = patch.build(pkg.version, original, TOKEN);
    assert(built && built.original === original, 'No verified green-light patch for ' + pkg.version);
    for (const route of ['camera','foresight']) {
        for (const o of [{duplicate:true}, {raw:640, speed:10}, {missing:true}, {delay:80},
            {helper:'lost'}, {helper:'silent'}, {helper:'declined'}, {helper:'foreign'},
            {helper:'offline'}, {helper:'offline', missing:true}, {helper:'offline', reject:true},
            {helper:'offline', timeout:true}]) await replay(built.next, route, o, expected);
        for (const o of [{helper:'tooFast'}, {helper:'dropped'}, {greenOnly:true}, {stopped:true},
            {speed:null}, {speed:-1}, {speed:11},
            {noSample:true}, {raw:-1}, {raw:641}, {raw:'0'}, {delay:4500},
            {delay:600, restart:true}, {delay:600, depart:true}]) await replay(built.next, route, o, []);
    }
    console.log('Green light camera and foresight replay passed:', pkg.version);
}

(async () => {
    const expected = await manual();
    const dirs = process.argv.slice(2);
    if (!dirs.length) {
        for (const v of ['0.17.2','0.18.0','0.18.1','0.18.2','0.18.3','0.18.4']) {
            const folder = ['../work', '../work/the7-audit-0817-0180', '../work/green-0823']
                .map(base => path.resolve(__dirname, base, 'robertn_waze_cluster@'+v))
                .find(dir => fs.existsSync(path.join(dir, 'javascript', 'green_light.js')));
            if (folder) dirs.push(folder);
        }
    }
    if (!dirs.length) console.log('SKIP green event replay: supply unpacked Cluster Functions directories');
    for (const dir of dirs) await run(path.resolve(dir), expected);
})().catch(err=>{ console.error(err); process.exitCode = 1; });
