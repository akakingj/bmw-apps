'use strict';

// Runs inside the existing network-isolated keeper. Inspect installed OAP
// packages, never execute their code or retain raw messages or log filenames.
const {excerpt,retain}=require('./report-message');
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
function parse(text) {
    let line=text.slice(0,1536);
    let timestamp=line;
    if (/^\s*\{/.test(line) && text.length<=8192) {
        try {
            const obj=JSON.parse(text);
            const err=obj.error || obj.err;
            const msg=[obj.msg,obj.message,typeof err==='string'?err:err && err.message,obj.code,err && err.code]
                .filter(s=>typeof s==='string').join(' ');
            const severity=obj.level || obj.severity;
            const tag=severity===40?'WARN':severity===50?'ERROR':severity===60?'FATAL':
                typeof severity==='string'?severity:'';
            line=(tag+' '+(err?'ERROR ':'')+msg).trim().slice(0,1536);
            timestamp=obj.timestamp || obj.time || obj.ts;
        } catch (_) { /* A plain text error may also start with a brace. */ }
    }
    const event=classify(line);
    if (!event) return null;
    const stamp=typeof timestamp==='string' && /^\s*\[?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))/.exec(timestamp);
    const at=stamp ? Math.floor(Date.parse(stamp[1])/1000) :
        Number.isSafeInteger(timestamp)?Math.floor(timestamp>1e12?timestamp/1000:timestamp):0;
    return {level:event[0],code:event[1],at:at>0 && at<=4102444800?at:0,
        message:event[0]==='info'?'':excerpt(line)};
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
    if (/\bNRC\s*[:=]?\s*(?:0x)?[0-9a-f]{2}\b/i.test(line))
        return ['error',/\b(strobe|lamp|light|lights)\b/i.test(line)?'lamp-refused':'diagnostic'];
    if (/\bstrobe: other ways to the lamps:/i.test(line)) return ['warn','lamp-probe'];
    const level = /\b(?:SDK_)?(?:ERROR|ERR)\b|\b(?:Type|Range|Syntax|Reference)Error\b/i.test(line) ? 'error' :
        /\b(?:SDK_)?WARN(?:ING)?\b/i.test(line) ? 'warn' : null;
    const patterns = [
        [/INVALID_MODELID/i,'invalid-model'],
        [/render(?:d|er).*?(?:closed|disconnect|no frame|not in front|error|failed)/i,'renderer'],
        [/ECONNRESET|EPIPE|connection reset/i,'reset'],
        [/ECONNREFUSED|\brefused\b/i,'refused'],
        [/ETIMEDOUT|time[ -]?out|timed out/i,'timeout'],
        [/ENOTFOUND|EAI_AGAIN|SERVFAIL/i,'dns'],
        [/ENETUNREACH|EHOSTUNREACH/i,'unreachable'],
        [/\b(?:EACCES|EPERM)\b/i,'permission'],
        [/ENOSPC/i,'storage'],
        [/\b(Type|Range|Syntax|Reference)Error\b/i,'javascript'],
        [/\b(?:ENOENT|EEXIST|EADDRINUSE|EINVAL|EIO|EBUSY|EBADF|EROFS|ENOTDIR|ENODEV)\b/i,'system']
    ];
    for (const pair of patterns) if (pair[0].test(line)) return [level || 'warn',pair[1]];
    if (!level) {
        if (/\bexit code 0\b/.test(line)) return ['info','exit'];
        if (/\bstart reason\b/i.test(line)) return ['info','startup'];
        if (/Battery monitor: recovered/.test(line)) return ['info','recovered'];
        if (/renderd: connected|renderer has the app in front again/.test(line)) return ['info','renderer-online'];
        if (/\b(?:failed|failure|denied|rejected|unable to|cannot|could not)\b/i.test(line) &&
            !/\b(?:0|no) (?:failed|failure|rejected)\b/i.test(line)) return ['error','failure'];
        return null;
    }
    for (const tag of ['battery','RHMI','renderer','display','DNS','RTTI','weather','TASU','socket','signal','gong','upload','startup'])
        if (line.toLowerCase().includes(tag.toLowerCase())) return [level,tag.toLowerCase()];
    return [level,'other'];
}

function collect(oap, old, now, slots) {
    if (!directory(oap)) throw Error('oap');
    // Rebuild excerpts once from bounded tails without resending old crashes.
    const baseline = old && old.schema===1 && old.classifier!==3;
    const prior = old && old.schema===1 && !baseline ? old : {apps:[],cursors:[],events:[],fatal:0};
    const apps = [], cursors = [], events = prior.events.slice(-MAX_EVENTS).map(e=>e.slice());
    let fatal=baseline ? old.fatal : prior.fatal, budget=MAX_TICK;
    const folders = fs.readdirSync(oap).filter(n=>/^oap_12[0-9]{3}$/.test(n)).sort();
    // Under sustained traffic let the first deferred app go first next pass.
    const start=folders.indexOf('oap_'+prior.resume);
    if (start>0) folders.push(...folders.splice(0,start));
    let resume;
    for (const folder of folders) {
        const uid=Number(folder.slice(4));
        if (uid<12200 || uid>12450) continue;
        const home=path.join(oap,folder), dir=path.join(home,'data');
        let id='slot_'+uid, version='', loggingId='', state='unreadable', previous;
        try {
            if (!directory(home)) throw Error('home');
            const pkg=regular(path.join(home,'source','package.json'),uid,(fd,s)=>{
                if (s.size>131072) throw Error('size');
                return JSON.parse(bytes(fd,0,s.size).toString('utf8'));
            });
            if (typeof pkg.name==='string' && /^[a-z0-9][a-z0-9_.-]{0,62}$/i.test(pkg.name) &&
                !/[A-HJ-NPR-Z0-9]{17}|github_pat_|gh[pousr]_/.test(pkg.name)) id=pkg.name;
            if (typeof pkg.version==='string' && /^\d{1,5}(\.\d{1,5}){1,3}$/.test(pkg.version)) version=pkg.version;
            const logger=pkg.oapAppSettings && pkg.oapAppSettings.loggingId;
            if (typeof logger==='string' && /^[A-Za-z0-9_]{1,4}$/.test(logger)) loggingId=logger;
            state='no-log';
        } catch (_) { /* Keep coverage for OEM apps without a readable manifest. */ }
        if (slots) slots.push({uid,id,version,loggingId});
        previous=prior.apps.find(a=>a[0]===id && a[1]===version);
        // id, version, coverage, lines, warnings, errors, crashes, last write
        const app = previous ? previous.slice() : [id,version,state,0,0,0,0,0];
        apps.push(app);
        try {
            if (!directory(dir)) throw Error('data');
            let partial=false;
            const files=[];
            function discover(folder,nested) {
                for (const n of fs.readdirSync(folder)) {
                    if (!/^[a-z0-9][a-z0-9_.-]{0,95}$/i.test(n)) continue;
                    const file=path.join(folder,n);
                    if (!nested && /^logs?$/i.test(n)) {
                        try {
                            if (!directory(file)) throw Error('folder');
                            discover(file,true);
                        } catch (_) { partial=true; }
                    } else if (/\.log(?:\.\d{1,2})?$/i.test(n) ||
                        (/\.(?:jsonl|ndjson|txt)$/i.test(n) && (nested || /(?:^|[_.-])(?:logs?|errors?|crash|debug)\./i.test(n)))) {
                        files.push({file,rotation:Number((/\.(\d+)$/.exec(n)||[])[1])||0});
                    }
                }
            }
            discover(dir,false);
            // Prefer active logs when capped, but read rotations oldest first.
            if (files.length>8) partial=true;
            for (const {file} of files.sort((a,b)=>a.rotation-b.rotation).slice(0,8).sort((a,b)=>b.rotation-a.rotation)) {
                try {
                    regular(file,uid,(fd,s)=>{
                        const cursor=(baseline ? old : prior).cursors.find(c=>c[0]===uid && c[1]===s.dev && c[2]===s.ino);
                        const seen=cursor && cursor[3]<=s.size && mark(fd,cursor[3])===cursor[4]?cursor[3]:0;
                        const replayEnd=seen && (baseline || cursor[5]) ? seen : 0;
                        let pos=replayEnd ? 0 : seen;
                        if (cursors.length>=550) throw Error('limit');
                        // Recover previously over-redacted probe results on
                        // upgrade without replaying counters or issuing any
                        // new lighting requests. Match the original log time.
                        if (/^ambient_config2?$/.test(id) && seen && !prior.lampDetail && budget>0) {
                            const n=Math.min(seen,MAX_TAIL,budget);
                            budget-=n;
                            for (const line of bytes(fd,seen-n,n).toString('utf8').split('\n')) {
                                if (!line.includes('strobe: other ways to the lamps:')) continue;
                                const probe=parse(line);
                                if (!probe || !probe.at || probe.code!=='lamp-probe' || !probe.message) continue;
                                const stored=events.find(e=>e[0]===probe.at && e[1]===id && e[3]===probe.code && e[6]===version);
                                if (stored) stored[5]=probe.message;
                            }
                        }
                        if (pos<s.size) {
                            if (budget<Math.min(MAX_TAIL,s.size-pos)) {
                                if (!resume) resume=uid;
                                if (cursor) cursors.push(replayEnd ? cursor.slice(0,5).concat(true) : cursor);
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
                                const replay=offset<replayEnd;
                                offset+=Buffer.byteLength(text)+1;
                                if (!text) continue;
                                app[3]++;
                                const event=parse(text);
                                if (!event) continue;
                                const {level,code,message}=event;
                                const at=event.at || now, source=event.at?'log':'scan';
                                const last=events[events.length-1];
                                // The kit writes both "FATAL uncaught" and "FATAL exit code 1".
                                if (code==='exit-error' && last && last[1]===id && last[3]==='crash' &&
                                    at>=last[0] && at-last[0]<=2) continue;
                                if (level==='fatal') { app[6]++; if (!replay) fatal++; }
                                else if (level==='error') app[5]++;
                                else if (level==='warn') app[4]++;
                                if (last && last[1]===id && last[2]===level && last[3]===code && last[5]===message &&
                                    last[6]===version && last[7]===source && at>=last[0] && at-last[0]<60)
                                    { last[0]=at; last[4]++; }
                                else {
                                    events.push([at,id,level,code,1,message,version,source]);
                                    if (events.length>=MAX_EVENTS*2) events.splice(0,events.length,...retain(events,MAX_EVENTS));
                                }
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
    const state={schema:1,classifier:3,lampDetail:true,apps,cursors,fatal,events:retain(events,MAX_EVENTS)};
    if (resume) state.resume=resume;
    while (state.events.length && Buffer.byteLength(JSON.stringify(state))>=131072)
        state.events=retain(state.events,Math.floor(state.events.length*0.9));
    return state;
}
module.exports={collect,classify};
