'use strict';
// A single private socket activation. CHECK cannot stop anything. Only a
// separate foreground request after READY may consume this ticket once.
const fs = require('fs');
const guard = require('./restart-guard');
const before = ['OFF','GUARD','PATCH','BUSY','COOLDOWN','FAILED'];
const after = before.concat('LOADED','RUNNING','STOPPED');
let opened, started, ticket, timer, phase = 'check', buffer = '', deadline, limit;
const time = () => {
    if (!process.hrtime) return Date.now();
    const t = process.hrtime();
    return t[0]*1000 + t[1]/1e6;
};
function send(word) {
    try { return fs.writeSync(1,word+'\n') === word.length+1; }
    catch (_) { return false; }
}
function end(word) {
    if (phase === 'done') return;
    phase = 'done';
    clearTimeout(timer);
    if (word) send(word);
    process.exit(0);
}
function arm(ms) {
    clearTimeout(timer);
    opened = Date.now(); started = time();
    deadline = opened+ms;
    limit = started+ms;
    timer = setTimeout(()=>end('FAILED'),ms);
}
function active() {
    const wall = Date.now(), mono = time();
    return phase !== 'done' && wall >= opened && mono >= started && wall < deadline && mono < limit;
}
function input(chunk) {
    if (!active() || phase === 'sent') return end('FAILED');
    buffer += chunk;
    const word = phase === 'check' ? 'CHECK\n' : 'RESTART\n';
    if (!word.startsWith(buffer)) return end('FAILED');
    if (buffer !== word) return;
    buffer = '';
    try {
        if (phase === 'check') {
            ticket = guard.prepare();
            if (!ticket || typeof ticket !== 'object') return end(before.includes(ticket)?ticket:'FAILED');
            if (!active() || !send('READY')) return end();
            phase = 'ready';
            arm(5000);
            return;
        }
        phase = 'sent';
        arm(14500);
        Promise.resolve(guard.restart(ticket, active))
            .then(result=>end(after.includes(result)?result:'FAILED'),()=>end('FAILED'));
    } catch (_) { end('FAILED'); }
}
if (process.getuid() !== 0) end('GUARD');
else {
    arm(5000);
    process.stdin.setEncoding('utf8');
    for (const event of ['end','error','close']) process.stdin.on(event,()=>end());
    process.stdin.on('data',input);
}
