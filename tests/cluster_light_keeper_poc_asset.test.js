'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {cacheAsset} = require('../components/cluster-light-keeper-helper/files/poc-asset');
const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'keeper-asset-'));
const source = path.join(work, 'factory.wav');
const target = path.join(work, 'BMW_POC.wav');
const data = Buffer.from('exact fixture sound');
const sha = crypto.createHash('sha256').update(data).digest('hex');
const owner = process.getuid ? process.getuid() : 0;
const run = () => cacheAsset([path.join(work, 'missing.wav'), source], target, data.length, sha, owner);
const remove = name => {
    if (fs.existsSync(name)) {
        if (process.platform === 'win32') fs.chmodSync(name, 0o600);
        fs.unlinkSync(name);
    }
};

try {
    fs.writeFileSync(source, 'wrong fixture sound');
    assert.throws(run, /No matching factory BMW POC/);
    assert.ok(!fs.existsSync(target));
    fs.writeFileSync(source, data);
    assert.strictEqual(run(), target);
    assert.deepStrictEqual(fs.readFileSync(target), data);
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(target).mode & 0o777, 0o444);
    remove(source);
    assert.strictEqual(run(), target, 'reuse the verified cache without needing the factory mount again');
    assert.deepStrictEqual(fs.readdirSync(work), ['BMW_POC.wav'], 'no temporary copies remain');
    console.log('POC asset cache: wrong hash rejected; verified factory bytes copied and reused.');
} finally {
    remove(source);
    remove(target);
    fs.rmdirSync(work);
}
