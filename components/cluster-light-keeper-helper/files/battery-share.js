'use strict';

// The visible monitor owns sampling. Only share numeric display fields, never
// diagnostic commands, raw replies, identifiers or app settings.
const fs = require('fs');
const SLOT = '/run/mgu-cluster-light-keeper-battery';
const SIZE = 256, FLAGS = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
function publish(state, now, file = SLOT) {
    let fd;
    try {
        const s = state && state.sample;
        const frame = !state ? null : {
            sent: now, at: s ? s.at : null, old: !!state.historical,
            values: s ? [s.main.soc, s.main.volts, s.main.amps, s.rail.volts, s.rail.amps] : null
        };
        const text = JSON.stringify(frame);
        if (text.length > SIZE) return false;
        const bytes = Buffer.alloc(SIZE, 32);
        bytes.write(text);
        // Only the helper can create this slot. Single fixed-size write in RAM.
        fd = fs.openSync(file, fs.constants.O_WRONLY | FLAGS);
        return fs.writeSync(fd, bytes, 0, SIZE, 0) === SIZE;
    } catch (_) { return false; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}

function read(now, file = SLOT) {
    let fd;
    try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | FLAGS);
        const bytes = Buffer.alloc(SIZE);
        if (fs.readSync(fd, bytes, 0, SIZE, 0) !== SIZE) return null;
        const frame = JSON.parse(bytes.toString('utf8'));
        if (!frame || !Number.isSafeInteger(frame.sent) || now < frame.sent || now-frame.sent >= 4000) return null;
        const v = frame.values;
        if (v === null) return {data:null};
        if (!Array.isArray(v) || v.length !== 5 || !Number.isSafeInteger(frame.at) ||
            frame.at > frame.sent || typeof frame.old !== 'boolean') return null;
        const valid = (n, lo, hi) => n === null || (Number.isFinite(n) && n >= lo && n <= hi);
        if (!valid(v[0],0,100) || !valid(v[1],6,18) || !valid(v[2],-1640,1640) ||
            !valid(v[3],6,18) || !valid(v[4],-56,600)) return null;
        const age = now-frame.at;
        if (age >= 30000) return {data:null};
        return {data:{main:{soc:v[0], volts:v[1], amps:v[2]}, aux:{volts:v[3], amps:v[4]},
            historical:frame.old || age >= 12500}};
    } catch (_) { return null; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}
module.exports = {SLOT, publish, read};
