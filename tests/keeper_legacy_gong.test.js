'use strict';

// Offline upgrade from the shipped 0.9.1 helper. The host is data only:
// never execute the Cluster Functions source or call any vehicle service.
const assert = require('assert');
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const patch = require('../components/cluster-light-keeper-helper/files/green-patch');
const helpers = {
    '0.9.1':'7a989829d672a417af758b3ee43bcf2874d8b2bdeb115c24ec5b5e384a173288',
    '0.9.2':'20d631db05505333671abd1fcdc7a5d3a7842f9ff8e5630549145280cc02a729'
};
const fixture = path.resolve(__dirname, '../work/green-0823/robertn_waze_cluster@0.18.4');
const host = process.argv[2] || (fs.existsSync(fixture) ? fixture : fixture + '.tgz');
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const read = (source, name) => fs.statSync(source).isDirectory()
    ? fs.readFileSync(path.join(source, name), 'utf8')
    : cp.execFileSync('tar', ['-xOf', path.resolve(source), name], {encoding:'utf8', maxBuffer:128*1024});

function releasedPatch(oldVersion) {
    const helper = path.resolve(__dirname, '../packages/mgu-cluster-light-keeper@'+oldVersion+'.tgz');
    assert.strictEqual(sha(fs.readFileSync(helper)), helpers[oldVersion]);
    function load(file) {
        const mod = {exports:{}};
        vm.runInNewContext(read(helper, 'files/' + file), {
            module:mod, __dirname:'/release/files',
            require(name) {
                if (['./poc-request','./mini-client','./green-restart'].includes(name)) return load(name.slice(2)+'.js');
                assert(['crypto', 'path'].includes(name));
                return require(name);
            }
        }, {filename:oldVersion+'/' + file});
        return mod.exports;
    }
    return load('green-patch.js');
}

function check(oldVersion) {
    const version = '0.18.4';
    const original = read(host, 'javascript/green_light.js');
    assert.strictEqual(sha(original), 'f3b523f5410a41956901f7cee0abcf9616733f3268aa79a22300114c616ad24d');
    const oldToken = '111111111111111111111111', newToken = '222222222222222222222222';
    const old = releasedPatch(oldVersion).build(version, original, oldToken);
    assert(old && old.next.includes(oldToken) && old.next.includes('automaticPoc(this, THE7_GREEN)'));
    const upgraded = patch.build(version, old.next, newToken);
    assert(upgraded, 'Previous deployment must upgrade without restoring the host manually');
    assert(!upgraded.next.includes('listenGreen'));
    assert.strictEqual(upgraded.original, original, 'backup must be the exact original');
    assert.strictEqual(upgraded.token, newToken, 'an earlier loaded receipt must not confirm the new code');
    assert(upgraded.next.includes(newToken) && !upgraded.next.includes(oldToken));
    assert(upgraded.next.replace(newToken, oldToken) !== old.next, 'the runtime must change too');
    assert.deepStrictEqual(upgraded, patch.build(version, original, newToken), 'same result as a fresh install');
    const laterToken = '333333333333333333333333';
    assert.deepStrictEqual(patch.build(version, upgraded.next, laterToken), upgraded, 'periodic check must retain receipt');
    for (const installed of [old, upgraded]) {
        // Keep the marker intact but alter the embedded runtime beneath it.
        const start = installed.next.indexOf('\n', installed.next.indexOf(installed.token)) + 1;
        const altered = installed.next.slice(0, start) + '/* modified */\n' + installed.next.slice(start);
        assert.strictEqual(patch.build(version, altered, laterToken), null, 'reject a modified wrapper');
        assert.strictEqual(patch.build(version, installed.next + '// edited', laterToken), null, 'reject a modified host');
    }
    console.log('Green-light upgrade from THE 7 '+oldVersion+' on Cluster Functions 0.18.4 passed');
}

if (!process.argv[2] && !fs.existsSync(host)) console.log('SKIP gong upgrade: supply Cluster Functions 0.18.4 directory or .tgz');
else Object.keys(helpers).forEach(check);
