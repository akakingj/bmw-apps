'use strict';

// One short-lived flag in RAM, owned by Cockpit Tools. Only the foreground
// Night Panel renews it. The Cluster Functions process only reads it.
const fs = require('fs');
const SLOT = '/run/mgu-cluster-light-keeper-night';
const TTL = 1800, SIZE = 32;
const FLAGS = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
function publish(on, now, file = SLOT) {
    let fd;
    try {
        const data = Buffer.alloc(SIZE, 32);
        if (on) data.write('N:' + now + ':' + now);
        fd = fs.openSync(file, fs.constants.O_WRONLY | FLAGS);
        return fs.writeSync(fd, data, 0, SIZE, 0) === SIZE;
    } catch (_) { return false; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}
function active(now, file = SLOT) {
    let fd;
    try {
        const data = Buffer.alloc(SIZE);
        fd = fs.openSync(file, fs.constants.O_RDONLY | FLAGS);
        if (fs.readSync(fd, data, 0, SIZE, 0) !== SIZE) return false;
        const match = /^N:([0-9]{13}):\1 +$/.exec(data.toString('utf8'));
        return !!match && now >= +match[1] && now - match[1] < TTL;
    } catch (_) { return false; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}
module.exports = { SLOT, publish, active };
