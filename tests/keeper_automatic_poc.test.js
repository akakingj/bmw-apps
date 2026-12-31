'use strict';

// Exercise the actual socket entry point without a car, root privileges or playback.
const assert = require('assert');
const fs = require('fs');
const { EventEmitter } = require('events');
const vm = require('vm');
const manifest = require('../apps/cluster_light_keeper/app.json');
const source = fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/mini-server'), 'utf8');

async function request(version, saved, outcome) {
    const replies = [], stdin = new EventEmitter();
    stdin.setEncoding = () => {};
    let uid = 0, plays = 0, level;
    const process = { stdin, getuid: () => uid, setuid: n => { uid = n; }, setgroups() {}, setgid() {}, exit() {} };
    const files = {
        existsSync: () => false, realpathSync: file => file,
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
                if (outcome === 'declined') options.rejected();
                else if (outcome !== 'unconfirmed') options.accepted();
            }
        }
    };
    vm.runInNewContext(source, { require: id => modules[id], process, setTimeout, clearTimeout });
    stdin.emit('data', Date.now() + '\n');
    await new Promise(resolve => setImmediate(resolve));
    return { replies, plays, level };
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
    assert.deepStrictEqual((await request(manifest.version, undefined, 'declined')).replies, ['TRY','NO']);
    assert.deepStrictEqual((await request(manifest.version, undefined, 'unconfirmed')).replies, ['TRY','HOLD']);
    assert.deepStrictEqual(await request('99.99.99'), { replies: ['NO'], plays: 0, level: undefined });
    console.log('Automatic POC: native BMW gong, ignored saved levels, legacy clients and unknown version rejection passed.');
})().catch(err => { console.error(err); process.exitCode = 1; });
