'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {cacheAsset, preparePreviews} = require('../components/cluster-light-keeper-helper/files/poc-asset');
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

    // Pass the enrolled car's original BMW_POC.wav locally. Never ship the sound bank.
    if (process.argv[2]) {
        const wav = fs.readFileSync(process.argv[2]);
        const digest = crypto.createHash('sha256').update(wav).digest('hex');
        const stats = buf => {
            let peak = 0, energy = 0;
            for (let i = 44; i < 63572; i += 2) {
                const sample = buf.readInt16LE(i);
                peak = Math.max(peak, Math.abs(sample));
                energy += sample * sample;
            }
            return { peak, energy };
        };
        const original = stats(wav);
        fs.writeFileSync(source, wav);
        const clips = preparePreviews([source], target, owner);
        for (const level of [4, 5, 0, 2, 6, 4]) {
            if (process.platform === 'win32') fs.chmodSync(target, 0o600);
            cacheAsset([source], target, wav.length, digest, owner, level);
            const result = fs.readFileSync(target), current = stats(result);
            assert.strictEqual(crypto.createHash('sha256').update(result).digest('hex'), clips[level]);
            assert(fs.readFileSync(target.replace('.wav', '-' + level + '.wav')).equals(result));
            assert(result.subarray(0, 44 + 576).equals(wav.subarray(0, 44 + 576)), 'first 6 ms unchanged');
            assert(result.subarray(63572).equals(wav.subarray(63572)), 'metadata unchanged');
            assert.strictEqual(current.peak, original.peak);
            assert(Math.abs(10 * Math.log10(current.energy / original.energy) - level) < 0.05);
            if (level === 0) assert(result.equals(wav));
        }
        assert(fs.readFileSync(source).equals(wav));
        console.log('POC levels: original peak, attack, metadata, RMS gain and rollback passed.');
    }
} finally {
    remove(source);
    remove(target);
    for (const level of [0, 2, 4, 5, 6]) remove(target.replace('.wav', '-' + level + '.wav'));
    fs.rmdirSync(work);
}
