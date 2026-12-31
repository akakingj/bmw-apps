'use strict';

// Exercise the actual socket entry point without a car, root privileges or playback.
const assert = require('assert');
const fs = require('fs');
const { EventEmitter } = require('events');
const vm = require('vm');
const manifest = require('../apps/cluster_light_keeper/app.json');
const source = fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/mini-server'), 'utf8');
const client = fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/mini-client'), 'utf8');

async function request(version, saved, outcome='playing') {
    const replies = [], stdin = new EventEmitter();
    stdin.setEncoding = () => {};
    let uid = 0, plays = 0, level;
    const process = { stdin, getuid: () => uid, setuid: n => { uid = n; }, setgroups() {}, setgid() {}, exit() {} };
    const files = {
        existsSync: () => outcome === 'installing', realpathSync: file => file,
        lstatSync: file => ({ uid: file.endsWith('/settings.json') ? 12221 : 12220,
            mode: 0o600, isSocket: () => true, isFile: () => true, size: 100 }),
        statSync: () => ({ gid: 5050 }),
        readFileSync(file) {
            if (file === '/var/opt/public/oap/oap_12221/data/settings.json')
                return JSON.stringify({pocLevel: 4, gongMode: saved});
            if (file === '/etc/group') return 'mgu_persist:x:5050:\nmgu_someip:x:5051:\n';
            if (file.endsWith('/package.json')) return JSON.stringify(file.includes('oap_12220/')
                ? { name: 'robertn_waze_cluster', version: '0.9.166' } : { name: manifest.id, version });
            return JSON.stringify({ userId: file.endsWith('/robertn_waze_cluster.json') ? 12220 : 12221 });
        },
        writeSync(fd, data) { replies.push(data.trim()); return data.length; }
    };
    const modules = {
        fs: files, path: require('path').posix, './poc-asset': { prepare(db) { level = db; return 'verified-' + db; } },
        '/var/opt/public/oap/oap_12221/source/javascript/kit/signals.js': { hasNative: () => true },
        '/var/opt/public/oap/oap_12221/source/javascript/mini-preview.js': {
            async preview(ctx, expired, a, b, options) {
                assert.strictEqual(uid, 12221);
                assert.strictEqual(options.automatic, true);
                if (options.level === 'bmw') {
                    assert.strictEqual(level, undefined, 'BMW does not load a sound file');
                    assert.strictEqual(options.assetSha, undefined);
                    level = 'bmw';
                } else {
                    assert.strictEqual(options.level, level);
                    assert.strictEqual(options.assetSha, 'verified-' + level);
                }
                options.beforeRequest();
                ++plays;
                if (outcome === 'error') throw Error('RPC timeout');
                if (outcome === 'declined') options.rejected();
                options.accepted();
                return outcome === 'unconfirmed' ? 'BMW POC requested. Playback not confirmed.' : 'BMW reported POC playback.';
            }
        }
    };
    if (outcome === 'native') {
        let notify;
        modules['/var/opt/public/oap/oap_12221/source/javascript/mini-preview.js'] =
            require('../apps/cluster_light_keeper/mini-preview');
        modules['/var/opt/public/oap/oap_12221/source/javascript/kit/signals.js'] = {
            hasNative: () => true,
            async watch(service, instance, events) {
                if (events.statusCarSpeed2) events.statusCarSpeed2({speedVehicleCentreOfGravity:0});
                else notify = events.gongStatusChangeAndConfirmation;
                return {proxy:{isAvailable:()=>true}};
            },
            async call(proxy,method,p) {
                ++plays;
                assert.strictEqual(method,'requestGong');
                assert.strictEqual(p.type,'POC');
                notify({identifier:'208',gongHandle:String(p.handle),gongStatus:{value:'2'}});
            }
        };
    }
    vm.runInNewContext(source, { require: id => modules[id], process, setTimeout, clearTimeout });
    stdin.emit('data', Date.now() + '\n');
    await new Promise(resolve => setImmediate(resolve));
    return { replies, plays, level };
}

// Exercise the client embedded in old green_light.js calls, without opening
// a real socket. A lost reply cannot justify playing the old sample.
async function clientExchange(replies, expected) {
    let fallback=0, timer, destroyed=false;
    const socket=new EventEmitter();
    socket.write = data => assert.match(data,/^\d{13}\n$/);
    socket.destroy = () => { destroyed=true; };
    const mod={exports:{}};
    vm.runInNewContext(client,{
        module:mod,Date,require(id) {
            assert.strictEqual(id,'net');
            return {createConnection() {
                if (replies[0]==='throw') throw Error('missing helper');
                return socket;
            }};
        },
        setTimeout(fn) { timer=fn; return fn; }, clearTimeout() { timer=null; }
    });
    const playing=mod.exports.play(()=>++fallback);
    socket.emit('connect');
    for (const reply of replies) {
        if (reply==='throw') break;
        if (reply==='error') socket.emit('error',Error('lost connection'));
        else if (reply==='timeout') timer();
        else socket.emit('data',Buffer.from(reply));
    }
    socket.emit('close');
    assert.strictEqual(await playing,expected,replies.join(' '));
    assert.strictEqual(fallback,0);
    assert.strictEqual(destroyed,replies[0]!=='throw');
    assert(!timer);
}

(async () => {
    const accepted = level => ({ replies: ['TRY', 'OK'], plays: 1, level });
    for (const version of ['0.1.7', '0.2.0', '0.2.1'])
        assert.deepStrictEqual(await request(version, 5), accepted(0), version);
    assert.deepStrictEqual(await request('0.2.2'), accepted(4));
    for (const version of new Set(['0.2.3', '0.3.0', '0.4.0', '0.4.1', '0.5.0', '0.6.0', '0.6.1', '0.6.2', '0.6.3', '0.6.4', '0.6.5', '0.6.6', '0.6.7', '0.6.8', '0.6.9', '0.6.10', '0.6.11', '0.6.12'])) {
        for (const level of ['bmw', 0, 2, 4, 5, 6])
            assert.deepStrictEqual(await request(version, level), accepted(level), version);
    }
    for (const v of ['0.6.13', '0.6.14', '0.6.15', '0.6.16', '0.6.17', '0.6.18', '0.6.19', '0.6.20', '0.6.21', '0.6.22', '0.6.23', '0.6.24', '0.6.25']) assert.deepStrictEqual(await request(v, 6), accepted('bmw'));
    for (const bad of [undefined, 0, 2, 4, 5, 6, '5', 100, -1, null])
        assert.deepStrictEqual(await request(manifest.version, bad), accepted('bmw'));
    for (const version of ['0.8.21','0.8.22','0.8.23','0.9.0','0.9.1','0.9.2','0.9.3']) {
        assert.deepStrictEqual(await request(version,5),accepted('bmw'));
        for (const outcome of ['unconfirmed','error','declined'])
            assert.deepStrictEqual(await request(version,6,outcome),{replies:['TRY','SKIP'],plays:1,level:'bmw'});
    }
    assert.deepStrictEqual(await request('0.9.3',5,'native'),{replies:['TRY','OK'],plays:1,level:undefined});
    for (const denied of [await request('99.99.99'),await request('0.9.3',6,'installing')])
        assert.deepStrictEqual(denied, { replies:['TRY','SKIP'],plays:0,level:undefined });
    await clientExchange(['T','RY\nO','K\n'],true);
    await clientExchange(['TRY\nOK\n'],true);
    for (const replies of [[],['throw'],['error'],['timeout'],['NO\n'],['OK\n'],['TRY\n'],
        ['TRY\n','timeout'],['TRY\n','error'],['TRY\nNO\n'],['TRY\nSKIP\n'],['TRY\nunknown\n'],
        ['TRY\nOK\nNO\n'],['TRY\nTRY\nOK\n'],['TRY\n'+'X'.repeat(33)]])
        await clientExchange(replies,false);
    console.log('Automatic POC: native BMW gong, ignored saved levels, legacy clients and unknown version rejection passed.');
})().catch(err => { console.error(err); process.exitCode = 1; });
