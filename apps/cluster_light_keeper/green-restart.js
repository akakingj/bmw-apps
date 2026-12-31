'use strict';

// A single connection belongs to a single foreground press. Only the helper
// identifies the running app. No app ID, path or PID is supplied by the UI.
const SOCKET = '/run/mgu-cluster-light-keeper-restart/restart.sock';
const messages = {
    GUARD: 'Protected restart unavailable. Let iDrive sleep fully.',
    BUSY: 'Store update or restart in progress. Try again when parked.',
    COOLDOWN: 'Restart on cooldown. Wait 10 minutes.',
    OFF: 'Cluster Functions is not running or could not be identified.',
    PATCH: 'Wait for the background check to verify a compatible gong patch.',
    STOPPED: 'Cluster Functions stopped. Restart not confirmed.',
    FAILED: 'Cluster Functions restart not confirmed.',
    RUNNING: 'Cluster Functions restarted. POC load not confirmed.',
    LOADED: 'Cluster Functions restarted. BMW POC loaded.'
};

function available(s) {
    return !!s && s.gong === 'ready' && typeof s.greenInstance === 'string' &&
        /^[a-f0-9]{24}$/.test(s.greenInstance);
}

function restart(ctx, readStatus, active) {
    if (!active()) return Promise.resolve('');
    const initial = readStatus();
    if (!available(initial)) return Promise.resolve(messages.PATCH);
    const instance = initial.greenInstance, version = initial.version;
    let cancel;
    const pending = new Promise(resolve => {
        let socket, timer, start, limit, phase = 'connect', line = '';
        function finish(message) {
            if (phase === 'done') return;
            phase = 'done';
            clearTimeout(timer);
            if (socket) socket.destroy();
            resolve(message);
        }
        cancel = () => finish('');
        function failed() {
            finish(phase === 'sent' ? messages.FAILED : 'Restart check failed. No restart requested.');
        }
        function deadline(ms) {
            clearTimeout(timer);
            start = Date.now();
            limit = ms;
            timer = setTimeout(failed, ms);
        }
        function current() {
            if (phase === 'done') return false;
            if (!active()) { cancel(); return false; }
            const elapsed = Date.now() - start;
            if (elapsed < 0 || elapsed >= limit || socket.destroyed) { failed(); return false; }
            return true;
        }
        async function verifyPark() {
            try {
                const here = () => phase === 'park' && current();
                const parked = await require('./restart-parked').create(ctx)(here);
                if (!here()) return;
                if (!parked.ok) return finish(parked.message);
                const s = readStatus();
                if (!available(s) || s.greenInstance !== instance || s.version !== version) return finish(messages.PATCH);
                if (!parked.valid() || !here()) return finish('Park and zero speed not verified.');
                phase = 'sent';
                deadline(15000);
                socket.write('RESTART\n');
            } catch (_) { failed(); }
        }
        function receive(chunk) {
            if (!current()) return;
            if (chunk.length > 16 || phase === 'connect' || phase === 'park') return failed();
            line += chunk.toString('utf8');
            if (!/^[A-Z]{1,12}\n?$/.test(line)) return failed();
            if (!line.endsWith('\n')) return;
            const code = line.slice(0, -1);
            line = '';
            if (code === 'READY' && phase === 'check') {
                phase = 'park';
                deadline(5000);
                return verifyPark();
            }
            if (!Object.prototype.hasOwnProperty.call(messages, code) ||
                (phase !== 'sent' && ['STOPPED','RUNNING','LOADED'].includes(code))) return failed();
            finish(messages[code]);
        }
        deadline(6000);
        try {
            socket = require('net').createConnection(SOCKET);
            socket.on('error', failed);
            socket.once('close', failed);
            socket.once('end', failed);
            socket.on('data', receive);
            socket.once('connect', () => {
                if (!current()) return;
                phase = 'check';
                try { socket.write('CHECK\n'); } catch (_) { failed(); }
            });
        } catch (_) { failed(); }
    });
    pending.cancel = cancel;
    return pending;
}

module.exports = {available, restart};
