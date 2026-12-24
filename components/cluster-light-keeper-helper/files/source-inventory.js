'use strict';

// Discovery only. No journal messages, DLT connections, capture mode changes,
// app file contents, process arguments, or paths in the saved snapshot.
const fs=require('fs'), path=require('path'), cp=require('child_process');
const MAX_SLOTS=251;

function failure(e) {
    if (e.code==='ENOENT' || e.code==='ENOTDIR') return 'missing';
    if (e.code==='EACCES' || e.code==='EPERM') return 'denied';
    if (e.code==='ETIMEDOUT') return 'timeout';
    return 'unknown';
}
function inspect(file,type) {
    try {
        const s=fs.lstatSync(file);
        if (!s[type]() || fs.realpathSync(file)!==file) return 'skipped';
        return 'present';
    } catch (e) { return failure(e); }
}

function scan(dir,uid,budget) {
    const row={state:inspect(dir,'isDirectory'),logs:0,nested:0,archives:0,traces:0,databases:0,other:0,skipped:0};
    if (row.state!=='present') return row;
    const queue=[[dir,0]];
    let limit=160, dirs=12;
    while (queue.length) {
        const [base,depth]=queue.shift();
        let names;
        try {
            if (inspect(base,'isDirectory')!=='present') throw Error('changed');
            names=fs.readdirSync(base);
        } catch (e) {
            row.state=depth?'partial':failure(e);
            continue;
        }
        for (const name of names) {
            if (limit--<=0 || budget.files--<=0 || Date.now()>budget.until) {
                row.state='partial';
                return row;
            }
            const file=path.join(base,name);
            try {
                const s=fs.lstatSync(file);
                if (s.isSymbolicLink() || (process.platform!=='win32' && ![uid,12201,0].includes(s.uid))) {
                    row.skipped++;
                    continue;
                }
                if (s.isDirectory()) {
                    if (depth>=2 || dirs--<=0 || name[0]==='.') row.state='partial';
                    else queue.push([file,depth+1]);
                    continue;
                }
                if (!s.isFile() || s.nlink!==1) { row.skipped++; continue; }
                if (/\.(?:dlt|idlt|trace|trc)$/i.test(name)) row.traces++;
                else if (/\.(?:sqlite3?|db|db3|ldb|leveldb)$/i.test(name)) row.databases++;
                else if (/\.(?:log|dlt|idlt|trace)(?:\.\d+)?\.(?:gz|zip|xz|bz2|zst)$/i.test(name)) row.archives++;
                else if (/\.log(?:\.\d+)?$/i.test(name) || (/\.(?:jsonl|ndjson|txt)$/i.test(name) &&
                    (/^(?:log|logs)$/i.test(path.basename(base)) || /(?:^|[_.-])(?:logs?|errors?|crash|debug)\./i.test(name)))) {
                    if (depth) row.nested++;
                    else row.logs++;
                } else if (/(?:^|[_.-])(?:logs?|crash|errors?|trace|diagnostics?|debug|dump)(?:[_.-]|$)|\.(?:jsonl|ndjson|dmp)$/i.test(name)) row.other++;
            } catch (_) { row.skipped++; row.state='partial'; }
        }
    }
    return row;
}

// Query only distinct field values. An indexed UID may be historical or
// reused. Never persist the list of UIDs, unit names or stderr.
function field(name) {
    for (const bin of ['/usr/bin/journalctl','/bin/journalctl']) {
        const result=cp.spawnSync(bin,['--no-pager','-q','-F',name],{
            stdio:['ignore','pipe','ignore'],encoding:'utf8',timeout:650,killSignal:'SIGKILL',
            maxBuffer:65536,env:{LC_ALL:'C',PATH:'/usr/bin:/bin'}
        });
        if (result.error && result.error.code==='ENOENT') continue;
        if (result.error) return {state:failure(result.error)};
        if (result.status!==0) return {state:'unknown'};
        const values=result.stdout.split(/\r?\n/).filter(Boolean);
        return {state:values.length?'present':'empty',values:new Set(values)};
    }
    return {state:'missing'};
}

function traces(dir,rows) {
    const dlt={directory:inspect(dir,'isDirectory'),files:0};
    if (dlt.directory!=='present') return dlt;
    try {
        const names=fs.readdirSync(dir);
        if (names.length>512) dlt.directory='partial';
        for (const name of names.slice(0,512)) {
            const match=/^(?:\d+_)?([a-z0-9_]{1,4})\.(?:idlt|dlt)$/i.exec(name);
            if (!/\.(?:idlt|dlt)$/i.test(name) || inspect(path.join(dir,name),'isFile')!=='present') continue;
            dlt.files++;
            if (match) for (const r of rows) if (r.loggingId===match[1]) r.traceMatch=true;
        }
    } catch (e) { dlt.directory=failure(e); }
    return dlt;
}

function discover(oap,slots,now,old,root=path.parse(oap).root) {
    const sorted=slots.slice(0,MAX_SLOTS).sort((a,b)=>a.uid-b.uid);
    if (old && old.schema===1 && now>=old.at && now-old.at<600 && Array.isArray(old.apps) &&
        old.apps.length===sorted.length && sorted.every((s,i)=>{
            const r=old.apps[i];
            return r && r.id===s.id && r.version===s.version && r.loggingId===s.loggingId;
        })) return old;
    const ids=field('_UID'), units=field('_SYSTEMD_UNIT');
    const journal={uidIndex:ids.state,unitIndex:units.state,
        socket:inspect(path.join(root,'run/systemd/journal/socket'),'isSocket'),
        volatile:inspect(path.join(root,'run/log/journal'),'isDirectory'),
        persistent:inspect(path.join(root,'var/log/journal'),'isDirectory')};
    if (units.values) {
        const entries=Array.from(units.values);
        journal.weatherUnit=entries.some(x=>/weather/i.test(x));
        journal.trafficUnit=entries.some(x=>/rtti|traffic|tasu/i.test(x));
    }
    const budget={files:3000,until:Date.now()+850};
    const apps=sorted.map(s=>{
        const dir=path.join(oap,'oap_'+s.uid,'data');
        const row=scan(dir,s.uid,budget);
        row.id=s.id;
        row.version=s.version;
        row.loggingId=s.loggingId;
        if (ids.values) row.uidSeen=ids.values.has(String(s.uid));
        return row;
    });
    const dlt=traces(path.join(root,'run/logntrace'),apps);
    dlt.socket=inspect(path.join(root,'run/dlt-files/dlt-ctrl.sock'),'isSocket');
    dlt.pipes=inspect(path.join(root,'run/dlt-files/dltpipes'),'isDirectory');
    return {schema:1,at:now,apps,journal,dlt};
}
module.exports={discover};
