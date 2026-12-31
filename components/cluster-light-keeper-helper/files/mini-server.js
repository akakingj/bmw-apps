'use strict';
// The socket is writable only by the installed Cluster Functions UID.
// Drop to the registered Keeper app user before loading its audio code.
const fs = require('fs');
const path = require('path');
const pocAsset = require('./poc-asset');
const OAP = '/var/opt/public/oap';
const SOCKET = '/run/mgu-cluster-light-keeper-mini/clip.sock';
const LOCK = '/var/opt/mgu-deploy/lock';
const GONG_MODE_CLIENTS = ['0.2.3', '0.3.0', '0.4.0', '0.4.1', '0.5.0', '0.6.0', '0.6.1', '0.6.2', '0.6.3', '0.6.4', '0.6.5', '0.6.6', '0.6.7', '0.6.8', '0.6.9', '0.6.10', '0.6.11', '0.6.12'];
const BMW_ONLY = ['0.6.13', '0.6.14', '0.6.15', '0.6.16', '0.6.17', '0.6.18', '0.6.19', '0.6.20', '0.6.21', '0.6.22', '0.6.23', '0.6.24', '0.6.25', '0.6.26','0.7.0','0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22','0.8.23','0.9.0','0.9.1','0.9.2','0.9.3'];
const SUPPORTED_CLIENTS = ['0.1.4', '0.1.5', '0.1.6', '0.1.7', '0.2.0', '0.2.1', '0.2.2'].concat(GONG_MODE_CLIENTS, BMW_ONLY);

function readJSON(file) {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 32768 || fs.realpathSync(file) !== file)
        throw new Error('SDK metadata unavailable');
    return JSON.parse(fs.readFileSync(file,'utf8'));
}

function installed(id) {
    const registry = path.join(OAP,'oap_12201','data','apps',id+'.json');
    const uid = Number(readJSON(registry).userId);
    if (!Number.isInteger(uid) || uid < 12203 || uid > 12450) throw new Error('Unexpected app UID');
    const source = path.join(OAP,'oap_'+uid,'source');
    const p = readJSON(path.join(source,'package.json'));
    if (p.name !== id) throw new Error('Unexpected app package');
    return {uid, source, version:p.version};
}

function gongLevel(keeper) {
    if (BMW_ONLY.includes(keeper.version)) return 'bmw';
    // Older clients verify only the unmodified recording during a Store update.
    const legacy = keeper.version === '0.2.2';
    if (!legacy && !GONG_MODE_CLIENTS.includes(keeper.version)) return 0;
    const fallback = legacy ? 4 : 'bmw';
    try {
        const file = path.join(keeper.source, '..', 'data', 'settings.json');
        const stat = fs.lstatSync(file);
        if (stat.uid !== keeper.uid && stat.uid !== 12201) return fallback;
        const settings = readJSON(file);
        const value = legacy ? settings.pocLevel : settings.gongMode;
        if ((legacy ? [0, 2, 4, 5] : [0, 2, 4, 5, 6]).includes(value)) return value;
    } catch (_) { /* no saved choice yet */ }
    return fallback;
}

function reply(s) {
    try { return fs.writeSync(1,s+'\n') === s.length+1; } catch (_) { return false; }
}

async function play(line, closed) {
    let started = false, accepted = false, rejected = false, confirmed = false;
    try {
        if (process.getuid() !== 0 || !/^\d{13}$/.test(line) || fs.existsSync(LOCK))
            throw new Error('Request unavailable');
        const eventAt = Number(line);
        const deadline = eventAt + 1650;
        const expired = () => closed() || Date.now() >= deadline || Date.now() < eventAt - 100;
        if (expired()) throw new Error('Stale request');
        const socket = fs.lstatSync(SOCKET), caller = installed('robertn_waze_cluster');
        if (!socket.isSocket() || socket.uid !== caller.uid || (socket.mode & 0o777) !== 0o600)
            throw new Error('Unexpected sender access');
        const keeper = installed('cluster_light_keeper');
        if (!SUPPORTED_CLIENTS.includes(keeper.version) || keeper.uid === caller.uid) throw new Error('Update Keeper first');
        // The app UID can only read the verified runtime copy, not the bank.
        const level = gongLevel(keeper);
        const assetSha = level === 'bmw' ? undefined : pocAsset.prepare(level);
        if (expired()) throw new Error('Stale request');
        // Use the stock OAP traversal group and the routing socket group.
        // The private app tree remains protected by the app's own primary GID.
        const groups = fs.readFileSync('/etc/group','utf8');
        const shared = /^mgu_persist:[^:]*:(\d+):/m.exec(groups);
        const routing = /^mgu_someip:[^:]*:(\d+):/m.exec(groups);
        if (!shared || !routing || +shared[1] !== fs.statSync(OAP).gid || +shared[1] === 0 || +routing[1] === 0)
            throw new Error('OEM audio access groups unavailable');
        process.setgroups([+shared[1], +routing[1]]);
        process.setgid(keeper.uid);
        process.setuid(keeper.uid);
        const sig = require(path.join(keeper.source,'javascript','kit','signals.js'));
        const audio = require(path.join(keeper.source,'javascript','mini-preview.js'));
        if (!sig.hasNative()) throw new Error('Audio SDK unavailable');
        const log = {warn(s) { console.error(String(s).slice(0,200)); }};
        const result = await audio.preview({signals:sig,log},expired,undefined,undefined,{
            automatic:true, level, assetSha,
            beforeRequest() {
                if (started || expired() || !reply('TRY')) throw new Error('Request unavailable');
                started = true;
            },
            accepted() { accepted = started; },
            rejected() { rejected = true; }
        });
        // Legacy BMW previews could call accepted() before PLAYING. Their
        // final result distinguishes actual confirmation from an RPC reply.
        confirmed = accepted && !rejected && !expired() &&
            (level !== 'bmw' || result === 'BMW reported POC playback.');
        if (!confirmed) console.error('POC: '+String(result).slice(0,200));
    } catch (e) {
        console.error('POC: '+e.message);
    } finally {
        // An already-loaded .21 client invokes its SAMPLE_GONG fallback on
        // NO (even after TRY), or on an unclaimed close. Claim refusals too;
        // SKIP is terminal for current clients and ignored by old clients.
        if (!started) reply('TRY');
        reply(confirmed ? 'OK' : 'SKIP');
    }
}

let input = '', reading = true, closed = false;
function skip() {
    reading = false;
    reply('TRY');
    reply('SKIP');
    process.exit(0);
}
const timer = setTimeout(() => { if (reading) skip(); }, 1200);
process.stdin.setEncoding('ascii');
process.stdin.on('end',() => { closed = true; });
process.stdin.on('error',() => { closed = true; });
process.stdin.on('data',chunk => {
    if (!reading) return;
    input += chunk;
    if (input.length > 14) return skip();
    if (!input.endsWith('\n')) return;
    reading = false;
    clearTimeout(timer);
    play(input.slice(0,-1),()=>closed).then(() => process.exit(0), () => process.exit(1));
});
