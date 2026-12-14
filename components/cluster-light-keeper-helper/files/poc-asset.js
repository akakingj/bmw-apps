'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const BANK = 'ent/mgu-ent-audio-SignalSoundFiles/BMW/BMW_HOERZONE__WAV_48kHz/BMW_POC.wav';
const FACTORY = ['/mnt/dataro/dataro1', '/mnt/dataro1'].map(mount => path.posix.join(mount, BANK));
const TARGET = '/run/mgu-cluster-light-keeper-mini/BMW_POC.wav';
const SIZE = 65492;
const SHA = 'eaf1cec72421d84960fe791646ac86d7e208ff83a3d5e9b391d48323072418fa';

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

function cacheAsset(factory, target, size, hash, ownerUid) {
    const dir = path.dirname(target);
    const safeOwner = st => process.platform === 'win32' || (st.uid === ownerUid && !(st.mode & 0o022));
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || !safeOwner(st) || fs.realpathSync(dir) !== dir)
        throw new Error('POC runtime directory is not trusted');
    if (verifiedRead(target, size, hash, safeOwner, true)) return target;

    let data;
    for (const candidate of factory) {
        data = verifiedRead(candidate, size, hash, safeOwner, false);
        if (data) break;
    }
    if (!data) throw new Error('No matching factory BMW POC file');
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

function prepare() {
    if (process.platform !== 'linux' || process.getuid() !== 0)
        throw new Error('POC asset preparation requires the service user');
    return cacheAsset(FACTORY, TARGET, SIZE, SHA, 0);
}

module.exports = { prepare, cacheAsset };
