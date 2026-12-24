'use strict';

// Runs inside the existing network-isolated keeper. Inspect installed OAP
// packages, never execute their code or retain messages or log filenames.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const MAX_TAIL = 32768;
const MAX_TICK = 512 * 1024;
const MAX_EVENTS = 300;
const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

function directory(name) {
    return fs.lstatSync(name).isDirectory() && fs.realpathSync(name) === name;
}
function regular(name, uid, read) {
    const st = fs.lstatSync(name);
    if (!st.isFile() || st.nlink !== 1 || fs.realpathSync(name) !== name ||
        (process.platform !== 'win32' && ![uid, 12201, 0].includes(st.uid))) throw Error('file');
    const fd = fs.openSync(name, flags);
    try {
        const s = fs.fstatSync(fd);
        if (!s.isFile() || s.dev !== st.dev || s.ino !== st.ino || s.uid !== st.uid ||
            s.nlink !== 1 || fs.realpathSync(name) !== name) throw Error('changed');
        return read(fd, s);
    } finally { fs.closeSync(fd); }
}
function bytes(fd, start, n) {
    const b = Buffer.alloc(n);
    if (n && fs.readSync(fd, b, 0, n, start) !== n) throw Error('short');
    return b;
}
function mark(fd, end) {
    const n = Math.min(end, 64);
    return crypto.createHash('sha256').update(bytes(fd,end-n,n)).digest('hex').slice(0,12);
}
function classify(line) {
    // OAP logs the rejected promise and its stack even when startup succeeds.
    // Only an explicit fatal/termination marker should expedite a report.
    if (/^\s+(?:at |<rejected>)/.test(line)) return null;
    if (/\bFATAL\s+exit code [1-9]\d*\b/i.test(line)) return ['fatal','exit-error'];
    if (/\b(FATAL|uncaught(?:Exception)?|segfault|out of memory)\b/i.test(line)) return ['fatal','crash'];
    if (/\bunhandled[ _]?rejection\b/i.test(line)) return ['error','rejection'];
    if (line.includes('CurrentVehicleUnits::initVehicleDataProxy')) {
        if (/\bgetValue\b/.test(line)) return ['error','units-read'];
        if (/\bsubscribe\b/.test(line)) return ['error','units-subscribe'];
        return ['error','units-init'];
    }
    const level = /\b(?:SDK_)?(?:ERROR|ERR)\b|\b(?:Type|Range|Syntax|Reference)Error\b/i.test(line) ? 'error' :
        /\b(?:SDK_)?WARN(?:ING)?\b/i.test(line) ? 'warn' : null;
    const patterns = [
        [/INVALID_MODELID/i,'invalid-model'],
        [/render(?:d|er).*?(?:closed|disconnect|no frame|not in front|error|failed)/i,'renderer'],
        [/ECONNRESET|EPIPE|connection reset/i,'reset'],
        [/ECONNREFUSED/i,'refused'],
        [/ETIMEDOUT|time[ -]?out|timed out/i,'timeout'],
        [/ENOTFOUND|EAI_AGAIN|SERVFAIL/i,'dns'],
        [/ENETUNREACH|EHOSTUNREACH/i,'unreachable'],
        [/EACCES|EPERM/i,'permission'],
        [/ENOSPC/i,'storage'],
        [/\b(Type|Range|Syntax|Reference)Error\b/i,'javascript']
    ];
    for (const pair of patterns) if (pair[0].test(line)) return [level || 'warn',pair[1]];
    if (!level) {
        if (/\bexit code 0\b/.test(line)) return ['info','exit'];
        if (/\bstart reason\b/i.test(line)) return ['info','startup'];
        if (/Battery monitor: recovered/.test(line)) return ['info','recovered'];
        if (/renderd: connected|renderer has the app in front again/.test(line)) return ['info','renderer-online'];
        return null;
    }
    for (const tag of ['battery','RHMI','renderer','display','DNS','RTTI','weather','TASU','socket','signal','gong','upload','startup'])
        if (line.toLowerCase().includes(tag.toLowerCase())) return [level,tag.toLowerCase()];
    return [level,'other'];
}

function collect(oap, old, now) {
    if (!directory(oap)) throw Error('oap');
    // Old counters mix rejections and fatalities. Rebuild once from the same
    // bounded tails. Keep the delivery watermark so replay won't send alerts.
    const baseline = old && old.schema===1 && old.classifier!==2;
    const prior = old && old.schema===1 && !baseline ? old : {apps:[],cursors:[],events:[],fatal:0};
    const apps = [], cursors = [], events = prior.events.slice(-MAX_EVENTS).map(e=>e.slice());
    let fatal=baseline ? old.fatal : prior.fatal, budget=MAX_TICK;
    const folders = fs.readdirSync(oap).filter(n=>/^oap_12[0-9]{3}$/.test(n)).sort();
    for (const folder of folders) {
        const uid=Number(folder.slice(4));
        if (uid<12200 || uid>12450) continue;
        const home=path.join(oap,folder), dir=path.join(home,'data');
        let id='slot_'+uid, version='', state='unreadable', previous;
        try {
            if (!directory(home)) throw Error('home');
            const pkg=regular(path.join(home,'source','package.json'),uid,(fd,s)=>{
                if (s.size>131072) throw Error('size');
                return JSON.parse(bytes(fd,0,s.size).toString('utf8'));
            });
            if (typeof pkg.name==='string' && /^[a-z0-9][a-z0-9_.-]{0,62}$/i.test(pkg.name) &&
                !/[A-HJ-NPR-Z0-9]{17}|github_pat_|gh[pousr]_/.test(pkg.name)) id=pkg.name;
            if (typeof pkg.version==='string' && /^\d{1,5}(\.\d{1,5}){1,3}$/.test(pkg.version)) version=pkg.version;
            state='no-log';
        } catch (_) { /* Keep coverage for OEM apps without a readable manifest. */ }
        previous=prior.apps.find(a=>a[0]===id && a[1]===version);
        // id, version, coverage, lines, warnings, errors, crashes, last write
        const app = previous ? previous.slice() : [id,version,state,0,0,0,0,0];
        apps.push(app);
        try {
            if (!directory(dir)) throw Error('data');
            const files=fs.readdirSync(dir).filter(n=>/^[a-z0-9_.-]{1,96}\.log(?:\.1)?$/i.test(n))
                .sort((a,b)=>Number(b.endsWith('.1'))-Number(a.endsWith('.1')));
            let partial=files.length>8;
            for (const file of files.slice(0,8)) {
                try {
                    regular(path.join(dir,file),uid,(fd,s)=>{
                        const cursor=(baseline ? old : prior).cursors.find(c=>c[0]===uid && c[1]===s.dev && c[2]===s.ino);
                        const seen=cursor && cursor[3]<=s.size && mark(fd,cursor[3])===cursor[4]?cursor[3]:0;
                        let pos=baseline ? 0 : seen;
                        if (cursors.length>=550) throw Error('limit');
                        if (pos<s.size) {
                            if (!budget) {
                                if (cursor) cursors.push(cursor);
                                partial=true;
                                return;
                            }
                            if (s.size-pos>MAX_TAIL) { pos=s.size-MAX_TAIL; partial=true; }
                            const size=Math.min(budget,s.size-pos), buf=bytes(fd,pos,size);
                            budget-=size;
                            let end=buf.lastIndexOf(10)+1;
                            if (!end && size>=MAX_TAIL) { end=size; partial=true; }
                            if (pos+end<s.size) partial=true;
                            let offset=pos;
                            for (const text of buf.slice(0,end).toString('utf8').split('\n')) {
                                const replay=baseline && offset<seen;
                                offset+=Buffer.byteLength(text)+1;
                                if (!text) continue;
                                app[3]++;
                                const line=text.slice(0,1536);
                                const event=classify(line);
                                if (!event) continue;
                                const level=event[0], code=event[1];
                                const stamp=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z/.exec(line);
                                const at=stamp && Math.floor(Date.parse(stamp[0])/1000) || now;
                                const last=events[events.length-1];
                                // The kit writes both "FATAL uncaught" and "FATAL exit code 1".
                                if (code==='exit-error' && last && last[1]===id && last[3]==='crash' &&
                                    at>=last[0] && at-last[0]<=2) continue;
                                if (level==='fatal') { app[6]++; if (!replay) fatal++; }
                                else if (level==='error') app[5]++;
                                else if (level==='warn') app[4]++;
                                if (last && last[1]===id && last[2]===level && last[3]===code && at>=last[0] && at-last[0]<60)
                                    { last[0]=at; last[4]++; }
                                else events.push([at,id,level,code,1]);
                            }
                            pos+=end;
                        }
                        cursors.push([uid,s.dev,s.ino,pos,mark(fd,pos)]);
                        app[7]=Math.max(app[7],Math.floor(s.mtime.getTime()/1000));
                        state='read';
                    });
                } catch (_) { partial=true; }
            }
            if (partial) state='partial';
        } catch (_) { state='unreadable'; }
        app[2]=state;
    }
    return {schema:1,classifier:2,apps,cursors,fatal,events:events.slice(-MAX_EVENTS)};
}
module.exports={collect};
