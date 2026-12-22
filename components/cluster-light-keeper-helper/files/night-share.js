'use strict';

// Fixed-size records in /run. The helper allocates one writer per file and
// never consumes the records. The leading 32 bytes also wake older readers.
const fs = require('fs');
const SLOT = '/run/mgu-cluster-light-keeper-night';
const replies = { cluster: SLOT+'-cluster', ambient: SLOT+'-ambient' };
const states = { cluster:['map','waiting','warning','unsupported','quiet'], ambient:['dim','stock','waiting','error'] };
const TTL = 1800, SIZE = 64;
const FLAGS = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
function record(file, text) {
    let fd;
    try {
        const data = Buffer.alloc(SIZE, 32);
        if (typeof text === 'string') {
            if (text.length > SIZE) return false;
            data.write(text);
            fd = fs.openSync(file, fs.constants.O_WRONLY | FLAGS);
            return fs.writeSync(fd, data, 0, SIZE, 0) === SIZE;
        }
        fd = fs.openSync(file, fs.constants.O_RDONLY | FLAGS);
        const size = fs.readSync(fd, data, 0, SIZE, 0);
        return (size===SIZE || size===32) ? data.toString('ascii',0,size) : '';
    } catch (_) { return typeof text==='string' ? false : ''; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}
function publish(on, now, file = SLOT, session = now) {
    return record(file, on ? 'N:'+now+':'+now+'   S:'+session+':'+session : '');
}
function read(now, file = SLOT) {
    const data = record(file);
    const pulse = /^N:([0-9]{13}):\1 +$/.exec(data.slice(0,32));
    if (!pulse || now < +pulse[1] || now - pulse[1] >= TTL) return 0;
    if (data.length === 32) return +pulse[1];
    const session = /^S:([0-9]{13}):\1 +$/.exec(data.slice(32));
    return session && +session[1] <= +pulse[1] ? +session[1] : 0;
}
function ack(who, session, state, now, file = replies[who]) {
    if (!session || !states[who].includes(state)) return false;
    return record(file, session+':'+now+':'+state+':'+now);
}
function feedback(who, session, now, file = replies[who]) {
    if (!session) return '';
    const m = /^(\d{13}):(\d{13}):([a-z]+):\2 +$/.exec(record(file));
    return m && +m[1]===session && +m[2]>=session && now>=+m[2] && now-+m[2]<TTL &&
        states[who].includes(m[3]) ? m[3] : '';
}
module.exports = { SLOT, replies, publish, read, active:(now,file)=>!!read(now,file), ack, feedback };
