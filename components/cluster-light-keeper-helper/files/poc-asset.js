'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const BANK = 'ent/mgu-ent-audio-SignalSoundFiles/BMW/BMW_HOERZONE__WAV_48kHz/BMW_POC.wav';
const FACTORY = ['/mnt/dataro/dataro1', '/mnt/dataro1'].map(mount => path.posix.join(mount, BANK));
const TARGET = '/run/mgu-cluster-light-keeper-mini/BMW_POC.wav';
const SIZE = 65492;
const SHA = 'eaf1cec72421d84960fe791646ac86d7e208ff83a3d5e9b391d48323072418fa';

// Each output is pinned to the measured RMS increase for this exact recording.
// The setting selects a preset, never a path, arbitrary gain or digest.
const LEVELS = new Map([
    [0, { cap: 100, sha: SHA }],
    [2, { cap: 131, sha: '65fdc0e153bb2de7d51371556d43281f7594b280b43033c9f84c52e547523d35' }],
    [4, { cap: 210, sha: 'ee60c3aaf3b1b9f30760229e705df0769dd277d4224bd7fb67a7d7dc40f6b0c3' }],
    [5, { cap: 365, sha: '4a9016337cb17f75c63c555e56a44f220795face61e30e74c1014d0db47dd2a5' }],
    [6, { cap: 551, sha: '1246b77c8d504f2fa41a9cfee140dba821246f2d62de5a7f21509236ac5c18e9' }]
]);

// Time (ms), gain (%). The first strike is already at -0.99 dBFS.
// Keep it intact, lift the decay smoothly, and allow for the second strike.
const CURVE = [[0,100], [6,100], [50,145], [90,162], [125,162], [170,210],
    [200,244], [240,295], [285,365]];
const LOUD = [[0,100], [6,100], [12,112], [35,127], [56,154], [90,200],
    [110,153], [150,185], [200,267], [250,356], [295,551]];

function render(data, preset) {
    // Only called after verifying the 48 kHz mono source. Preserve its RIFF
    // header and trailing AFAn metadata. Integer ratios keep hashes portable.
    const output = Buffer.from(data);
    const curve = preset === LEVELS.get(6) ? LOUD : CURVE;
    for (let n = 0, offset = 44, segment = 0; offset < 44 + 63528; ++n, offset += 2) {
        if (segment < curve.length - 2 && n > curve[segment + 1][0] * 48) ++segment;
        const [start, from] = curve[segment], [end, to] = curve[segment + 1];
        const span = (end - start) * 48;
        const gain = Math.min(preset.cap * span, from * span + (to - from) * Math.min(span, n - start * 48));
        const sample = Math.round(data.readInt16LE(offset) * gain / (100 * span));
        if (Math.abs(sample) > 29250) throw new Error('POC peak exceeded');
        output.writeInt16LE(sample, offset);
    }
    if (crypto.createHash('sha256').update(output).digest('hex') !== preset.sha)
        throw new Error('POC level verification failed');
    return output;
}

function verifiedRead(file, size, hash, validOwner, cache) {
    let fd;
    try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.size !== size || !validOwner(st) ||
            (cache && (st.nlink !== 1 || (process.platform !== 'win32' && (st.mode & 0o777) !== 0o444))))
            return null;
        const data = fs.readFileSync(fd);
        if (data.length !== size || crypto.createHash('sha256').update(data).digest('hex') !== hash) return null;
        return data;
    } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR' || e.code === 'ELOOP' || e.code === 'EACCES') return null;
        throw e;
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

function cacheAsset(factory, target, size, hash, ownerUid, level = 0) {
    const preset = LEVELS.get(level);
    if (!preset || (level !== 0 && (size !== SIZE || hash !== SHA))) throw new Error('Unsupported POC preset');
    const dir = path.dirname(target);
    const safeOwner = st => process.platform === 'win32' || (st.uid === ownerUid && !(st.mode & 0o022));
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || !safeOwner(st) || fs.realpathSync(dir) !== dir)
        throw new Error('POC runtime directory is not trusted');
    if (verifiedRead(target, size, level === 0 ? hash : preset.sha, safeOwner, true)) return target;

    let data;
    for (const candidate of factory) {
        data = verifiedRead(candidate, size, hash, safeOwner, false);
        if (data) break;
    }
    if (!data) throw new Error('No matching factory BMW POC file');
    if (level !== 0) data = render(data, preset);
    const stage = path.join(dir, '.BMW_POC-' + crypto.randomBytes(8).toString('hex') + '.tmp');
    let fd;
    try {
        fd = fs.openSync(stage, 'wx', 0o600);
        fs.writeFileSync(fd, data);
        fs.fchmodSync(fd, 0o444);
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(stage, target);
        return target;
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
        try {
            // The test runner on Windows cannot remove a read-only temporary file.
            if (process.platform === 'win32' && fs.existsSync(stage)) fs.chmodSync(stage, 0o600);
            fs.unlinkSync(stage);
        } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
}

function prepare(level = 0) {
    if (process.platform !== 'linux' || process.getuid() !== 0)
        throw new Error('POC asset preparation requires the service user');
    cacheAsset(FACTORY, TARGET, SIZE, SHA, 0, level);
    return LEVELS.get(level).sha;
}

// Give the unprivileged UI verified, distinct clips before the first green.
// Changing levels during a test can never overwrite the automatic player's file.
function preparePreviews(factory = FACTORY, target = TARGET, uid = 0) {
    const clips = {};
    for (const [level, preset] of LEVELS) {
        cacheAsset(factory, target.replace('.wav', '-' + level + '.wav'), SIZE, SHA, uid, level);
        clips[level] = preset.sha;
    }
    return clips;
}

module.exports = { prepare, preparePreviews, cacheAsset };
