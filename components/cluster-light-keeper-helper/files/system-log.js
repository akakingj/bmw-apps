'use strict';

// Local-only reader. No DLT clients, control requests, journal followers or
// permanent trace sessions. Nothing from stdout/stderr is persisted verbatim.
const fs=require('fs'), path=require('path'), cp=require('child_process');
const {excerpt,retain}=require('./report-message');
const {classify}=require('./app-logs');

function journal(args) {
    for (const bin of ['/usr/bin/journalctl','/bin/journalctl']) {
        const r=cp.spawnSync(bin,['--no-pager','-q'].concat(args),{
            stdio:['ignore','pipe','ignore'],encoding:'utf8',timeout:650,killSignal:'SIGKILL',
            maxBuffer:256*1024,env:{LC_ALL:'C',PATH:'/usr/bin:/bin'}
        });
        if (r.error && r.error.code==='ENOENT') continue;
        if (r.error || r.status!==0) {
            const code=r.error && r.error.code;
            return {state:code==='ETIMEDOUT'?'timeout':code==='ENOBUFS'?'limit':code==='EACCES'?'denied':'unknown'};
        }
        return {state:'ok',lines:r.stdout.split('\n').filter(Boolean)};
    }
    return {state:'missing'};
}

function readGroup(map,field,since,now,rows) {
    if (!map.size) return 'none';
    const args=['-b','-o','json','-n','64','--since=@'+since];
    for (const key of map.keys()) args.push(field+'='+key);
    const res=journal(args);
    if (!res.lines) return res.state;
    let partial=res.lines.length>=64;
    for (const line of res.lines) {
        let v;
        try { v=JSON.parse(line); } catch (_) { partial=true; continue; }
        if (!v || typeof v!=='object') { partial=true; continue; }
        const target=map.get(v[field]);
        const at=Math.floor(Number(v.__REALTIME_TIMESTAMP)/1e6);
        if (!target || !Number.isSafeInteger(at) || at<since || at>now+5) continue;
        if (typeof v.MESSAGE!=='string') { partial=true; continue; }
        const msg=v.MESSAGE.slice(0,1536);
        const priority=/^[0-7]$/.test(String(v.PRIORITY))?Number(v.PRIORITY):7;
        const tag=classify(msg);
        if (priority>4 && (!tag || tag[0]==='info')) continue;
        const level=priority<4 || (tag && (tag[0]==='error' || tag[0]==='fatal'))?'error':'warn';
        // Never promote unverified journal entries to crash notifications.
        const category=tag && tag[0]!=='info' && tag[0]!=='fatal'?tag[1]:'other';
        rows.push([at,target.id,level,category,1,excerpt(msg),target.version,field==='_UID'?'uid':'unit']);
    }
    return partial?'partial':res.lines.length?'ok':'empty';
}

function traceType(file) {
    const st=fs.lstatSync(file);
    if (!st.isFile() || st.nlink!==1 || fs.realpathSync(file)!==file) return 'skipped';
    const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
    try {
        const s=fs.fstatSync(fd);
        if (!s.isFile() || s.dev!==st.dev || s.ino!==st.ino || s.nlink!==1 ||
            fs.realpathSync(file)!==file) return 'skipped';
        const buf=Buffer.alloc(Math.min(s.size,4096));
        const b=buf.slice(0,buf.length?fs.readSync(fd,buf,0,buf.length,0):0);
        if (!b.length) return 'empty';
        if (b.length>=4 && b.slice(0,3).toString('latin1')==='DLT' && b[3]===1) return 'storageV1';
        if (b.length>=4 && b.slice(0,3).toString('latin1')==='DLS' && b[3]===1) return 'serialV1';
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(b.toString('latin1'))) return 'binary';
        const text=b.toString('utf8');
        if (/Tracing (?:ON|OFF): Switched to (?:buffer|log mode off|send direct) state/.test(text)) return 'daemonState';
        return text.includes('\ufffd')?'unknown':'text';
    } finally { fs.closeSync(fd); }
}

function inspectTraces(dir) {
    const formats={};
    try {
        if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir)!==dir) return {state:'skipped',formats};
        const names=fs.readdirSync(dir).filter(n=>/^[a-z0-9_.-]{1,96}\.(?:idlt|dlt)$/i.test(n));
        let state=names.length>8?'partial':names.length?'ok':'empty';
        for (const name of names.slice(0,8)) {
            let type;
            try { type=traceType(path.join(dir,name)); } catch (_) { type='unreadable'; }
            if (type==='unreadable' || type==='skipped') state='partial';
            formats[type]=(formats[type]||0)+1;
        }
        return {state,formats};
    } catch (e) { return {state:e.code==='ENOENT'?'missing':'unknown',formats}; }
}

function collect(slots,inventory,now,old,traceDir='/run/logntrace') {
    const previous=old && old.schema===1 && Array.isArray(old.rows) && old.at<=now ? old:null;
    if (previous && now-previous.at<90) return previous;
    const weather=new Map(), apps=new Map(), services=new Map();
    for (const s of slots) {
        if (!Number.isInteger(s.uid) || s.uid<12203 || s.uid>12450 || /^slot_/.test(s.id)) continue;
        (/weather|rtti|traffic|tasu/i.test(s.id)?weather:apps).set(String(s.uid),s);
    }
    const rows=[], meta=inventory && inventory.journal;
    const since=Math.max(now-1800,previous?previous.at-15:0);
    const status={};
    status.weatherTraffic=readGroup(weather,'_UID',since,now,rows);
    status.apps=readGroup(apps,'_UID',since,now,rows);
    status.services='none';
    if (meta && (meta.weatherUnit || meta.trafficUnit)) {
        const index=journal(['-F','_SYSTEMD_UNIT']);
        if (!index.lines) status.services=index.state;
        else {
            for (const unit of index.lines) {
                if (!/^[a-z0-9_.@-]{1,90}\.service$/i.test(unit) || !/weather|rtti|traffic|tasu/i.test(unit)) continue;
                services.set(unit,{id:/weather/i.test(unit)?'weather-service':'traffic-service',version:''});
                if (services.size===12) break;
            }
            status.services=readGroup(services,'_SYSTEMD_UNIT',since,now,rows);
        }
    }
    // Keep an overlapping time window so concurrent journal writes survive.
    // The same second, origin and redacted message form a single observation.
    const unique=new Map();
    for (const row of rows) {
        const key=JSON.stringify(row);
        if (!unique.has(key)) unique.set(key,row.slice());
        else unique.get(key)[4]++;
    }
    if (previous) for (const row of previous.rows) {
        if (row[0]<now-86400) continue;
        const normalized=row.slice();
        normalized[4]=1;
        const key=JSON.stringify(normalized);
        if (!unique.has(key) || unique.get(key)[4]<row[4]) unique.set(key,row);
    }
    return {schema:1,at:now,status,traces:inspectTraces(traceDir),
        rows:retain(Array.from(unique.values()).sort((a,b)=>a[0]-b[0]),80)};
}
module.exports={collect};
