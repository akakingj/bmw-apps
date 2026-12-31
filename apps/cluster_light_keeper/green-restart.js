'use strict';

// The background check allocates two fixed /run records, one writer each.
// No PID, executable, user-supplied path or request queue crosses this boundary.
const request = '/run/mgu-cluster-light-keeper-green';
const reply = request + '-reply';

function slot(file, value) {
    const fs = require('fs'), c = fs.constants, write = typeof value === 'string';
    let fd;
    try {
        fd = fs.openSync(file, (write ? c.O_WRONLY : c.O_RDONLY) | c.O_NOFOLLOW | c.O_NONBLOCK);
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o7777) !== 0o644) return false;
        const data = Buffer.alloc(64, 32);
        if (write) {
            if (value.length > 64) return false;
            data.write(value);
            return fs.writeSync(fd, data, 0, 64, 0) === 64;
        }
        return fs.readSync(fd, data, 0, 64, 0) === 64 && data.toString('ascii').trim();
    } catch (_) { return false; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}
function idleStore() {
    try { require('fs').lstatSync('/var/opt/mgu-deploy/lock'); }
    catch (e) { return e.code === 'ENOENT'; }
    return false;
}

// Embedded only in a verified GreenLight implementation. Its normal start
// after stop reuses the camera subscriptions; never create a second instance.
function listenGreen(host, token, input, output) {
    if (host.the7Listening) return;
    const since = Date.now();
    let last = since;
    try {
        require('fs').watchFile(input, {persistent:false, interval:200}, async () => {
            try {
                const record = slot(input);
                const m = record && /^G:([a-f0-9]{24}):(\d{13}):\2$/.exec(record);
                const now = Date.now();
                if (!m || m[1] !== token || +m[2] <= last || +m[2] > now || now - +m[2] > 450) return;
                last = +m[2];
                if (!host.timer || host.speed() !== 0 || !idleStore() || (host.state && host.state.go))
                    return slot(output, record + ':busy');
                const old = host.timer;
                host.stop();
                host.redAt = -Infinity;
                host.cam = host.last = null;
                host.goUntil = 0;
                host.gong = null;
                await host.start();
                if (host.timer && host.timer !== old) {
                    host._set(null);
                    slot(output, record + ':ok');
                }
            } catch (_) { /* no verified restart, no acknowledgement */ }
        });
        host.the7Listening = true;
    } catch (_) { /* A missing restart channel must not block a green light. */ }
}

async function restart(ctx, status, active) {
    const s = status(), id = s.greenInstance;
    const ready = v => v.gong === 'ready' && !v.alertsOff && v.greenInstance === id && v.version === s.version;
    if (!active() || !ready(s) || !/^[a-f0-9]{24}$/.test(id || ''))
        return 'Wait for the background check and enable Green light alerts.';
    if (!idleStore()) return 'Wait for the Store update to finish.';
    const parked = await require('./restart-parked').create(ctx)(active);
    if (!active()) return '';
    if (!parked.ok) return parked.message;
    const at = Date.now(), record = 'G:' + id + ':' + at + ':' + at;
    if (!ready(status()) || !idleStore() || !parked.valid() || !active())
        return 'Check Park and wait for the Store to finish.';
    if (!slot(request, record)) return 'Update THE 7 background check first.';
    try {
        for (let n = 0; n < 12 && active(); ++n) {
            await new Promise(resolve => setTimeout(resolve, 70));
            const response = slot(reply);
            if (response === record + ':ok') return 'Green light restarted in Cluster Functions.';
            if (response === record + ':busy') return 'Green light busy. Check Park and try again.';
        }
        return 'No reply. Allow a full iDrive sleep and wake to load the update.';
    } finally { if (slot(request) === record) slot(request, ''); }
}
module.exports = {request, reply, slot, idleStore, listenGreen, restart};
