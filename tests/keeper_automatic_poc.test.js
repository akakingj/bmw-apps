'use strict';

// Exercise the actual socket entry point without a car, root privileges or playback.
const assert = require('assert');
const fs = require('fs');
const { EventEmitter } = require('events');
const vm = require('vm');
const manifest = require('../apps/cluster_light_keeper/app.json');
const source = fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/mini-server'), 'utf8');

async function request(version) {
    const replies = [], stdin = new EventEmitter();
    stdin.setEncoding = () => {};
    let uid = 0, plays = 0;
    const process = { stdin, getuid: () => uid, setuid: n => { uid = n; }, setgroups() {}, setgid() {}, exit() {} };
    const files = {
        existsSync: () => false, realpathSync: file => file,
        lstatSync: () => ({ uid: 12220, mode: 0o600, isSocket: () => true, isFile: () => true, size: 100 }),
        statSync: () => ({ gid: 5050 }),
        readFileSync(file) {
            if (file === '/etc/group') return 'mgu_persist:x:5050:\nmgu_someip:x:5051:\n';
            if (file.endsWith('/package.json')) return JSON.stringify(file.includes('oap_12220/')
                ? { name: 'robertn_waze_cluster', version: '0.9.166' } : { name: manifest.id, version });
            return JSON.stringify({ userId: file.endsWith('/robertn_waze_cluster.json') ? 12220 : 12221 });
        },
        writeSync(fd, data) { replies.push(data.trim()); return data.length; }
    };
    const modules = {
        fs: files, path: require('path').posix, './poc-asset': { prepare() {} },
        '/var/opt/public/oap/oap_12221/source/javascript/kit/signals.js': { hasNative: () => true },
        '/var/opt/public/oap/oap_12221/source/javascript/mini-preview.js': {
            async preview(ctx, expired, a, b, options) {
                assert.strictEqual(uid, 12221);
                assert.strictEqual(options.automatic, true);
                options.beforeRequest();
                ++plays;
                options.accepted();
            }
        }
    };
    vm.runInNewContext(source, { require: id => modules[id], process, setTimeout, clearTimeout });
    stdin.emit('data', Date.now() + '\n');
    await new Promise(resolve => setImmediate(resolve));
    return { replies, plays };
}

(async () => {
    for (const version of ['0.1.7', '0.2.0', manifest.version])
        assert.deepStrictEqual(await request(version), { replies: ['TRY', 'OK'], plays: 1 }, version);
    assert.deepStrictEqual(await request('99.99.99'), { replies: ['NO'], plays: 0 });
    console.log('Automatic POC socket: legacy and current Keeper accepted; unknown version rejected.');
})().catch(err => { console.error(err); process.exitCode = 1; });
