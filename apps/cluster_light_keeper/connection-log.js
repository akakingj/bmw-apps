'use strict';
const fs=require('fs'), path=require('path');
const client=require('./dns-client');
const {excerpt,retain}=require('./report-message');
const ROOT='/var/opt/mgu-cluster-light-keeper';
const SAMPLE='connecteddrive.json';
const keys=['remote','loopback','system'];
function read(file,max) {
    const st=fs.lstatSync(file);
    if (!st.isFile() || st.size>max || fs.realpathSync(file)!==file) throw Error('file');
    return fs.readFileSync(file,'utf8');
}
function list(file) {
    try {
        const rows=JSON.parse(read(file,65536)).rows;
        if (Array.isArray(rows)) return rows;
    } catch (_) {}
    return [];
}
const time=n=>Number.isSafeInteger(n) && n>0 && n<=4102444800 ? n : null;
const choice=(s,items)=>typeof s==='string' && items.includes(s) ? s : 'unknown';
function status(row) {
    row=row || {};
    const types=['local','bmw','override','empty','other'];
    return {resolver:choice(row.resolver,types),upstream:choice(row.upstream,types),
        cache:choice(row.cache,['present','empty']),written:time(row.written)};
}
function clean(row) {
    const r={at:time(row.at),action:choice(row.action,['check','fix','upload']),
        result:choice(row.result,Object.keys(client.results)),mobile:'unknown'};
    if (typeof row.mobile==='string' &&
        /^BMW mobile data: (connected|disconnected|unknown|no device|emergency call)(  \/  (GSM|GSM COMPACT|GSM EDGE|UMTS|UMTS HSDPA|UMTS HSUPA|UMTS HSPA|LTE|5G))?$/.test(row.mobile))
        r.mobile=row.mobile;
    for(const id of ['weather','rtti']) if(row[id])
        {
            r[id]={};
            for (const k of keys) r[id][k]=choice(row[id][k],Object.keys(client.labels));
        }
    r.cacheState=status(row.cacheState);
    return r;
}
// The last stationary DA1D capability check only. Rebuild the allowlist
// on read as well as write. No moving sample stream or free-form messages.
const ZERO='rotation-zero.json';
function zeroCheck(row) {
    if(!row || !time(row.at))return null;
    const integer=(n,max)=>Number.isInteger(n) && n>=0 && n<=max?n:null;
    const four=(a,min,max)=>Array.isArray(a) && a.length===4 &&
        a.every(n=>integer(n,max)!==null && n>=min)?a:null;
    const outcome=choice(row.outcome,['Verified','Nonzero at standstill','All-zero raw words',
        'Invalid rotation word','Unexpected reply length','Stop not confirmed','Stop check stale','Motion detected','Unsupported',
        'Request refused','Access denied','Timed out','Connection error','Invalid response']);
    if(outcome==='unknown')return null;
    const bytes=integer(row.bytes,4095),replyMs=integer(row.replyMs,10000),
        speedAgeMs=integer(row.speedAgeMs,10000),quality=four(row.quality,51,100);
    const attempt=[1,2].includes(row.attempt)?row.attempt:null;
    const beforeMs=integer(row.beforeMs,10000),beforeQuality=four(row.beforeQuality,51,100);
    const beforeGapMs=integer(row.beforeGapMs,10000),afterGapMs=integer(row.afterGapMs,10000);
    const bracketMs=integer(row.bracketMs,10000);
    // Keep older reports without attempt numbers readable.
    const timings=[beforeMs,beforeGapMs,replyMs,afterGapMs,speedAgeMs];
    const gateOK=row.attempt==null?speedAgeMs<400:attempt && beforeQuality &&
        timings.every(v=>v!==null) && beforeMs<=400 && beforeGapMs<=200 && afterGapMs<=200 &&
        speedAgeMs<=400 && replyMs+afterGapMs+speedAgeMs<=850 &&
        bracketMs===timings.reduce((a,b)=>a+b,0) && bracketMs<=1400;
    const stopped=row.stopped===true && !!quality && speedAgeMs!==null && !!gateOK;
    const source=row.source==='batch'?'batch':row.source==='single'?'single':'DA1D';
    const index=source==='single'?integer(row.index,3):0;
    const fine=source==='DA1D';
    const length=fine?8:source==='batch'?10:1;
    const accepted=stopped && bytes===length && replyMs!==null && replyMs<=400 &&
        ['Verified','Nonzero at standstill','All-zero raw words','Invalid rotation word'].includes(outcome);
    const raw=!accepted?null:source!=='single'?four(row.raw,0,fine?65535:255):
        index!==null && Array.isArray(row.raw) && row.raw.length===1 && integer(row.raw[0],255)!==null?row.raw:null;
    return {at:row.at,outcome,source,index,bytes,nrc:integer(row.nrc,255),replyMs,
        attempt,beforeMs,beforeQuality,beforeGapMs,afterGapMs,bracketMs,
        stopped,speedAgeMs,quality,gate:'DBE4 FL FR RL RR speed=0 direction=0',
        raw,expected:fine?'RL RR FL FR u16 BE; (word - 32768) / 64 rad/s':
            '6021-6024 FL FR RL RR; byte - 40 rad/s'};
}
function saveZero(dir,row) {
    const check=zeroCheck(Object.assign({at:Math.floor(Date.now()/1000)},row));
    if(!check)return;
    const file=path.join(dir,ZERO),tmp=file+'.'+process.pid+'.'+Date.now();
    fs.writeFileSync(tmp,JSON.stringify(check),{mode:0o600,flag:'wx'});
    fs.renameSync(tmp,file);
}
function save(dir,action,reply,mobile) {
    const report=reply && typeof reply==='object'?reply:{result:reply};
    const row=clean({at:Math.floor(Date.now()/1000),action,mobile,result:report.result,
        weather:report.weather,rtti:report.rtti,cacheState:report.cache});
    const file=path.join(dir,SAMPLE);
    const rows=list(file).filter(x=>x && time(x.at)).slice(-47).map(clean);
    rows.push(row);
    const tmp=file+'.'+process.pid+'.'+Date.now();
    fs.writeFileSync(tmp,JSON.stringify({rows}),{mode:0o600,flag:'wx'});
    fs.renameSync(tmp,file);
}
const count=n=>Number.isSafeInteger(n) && n>=0 && n<=9999999999?n:0;
const codes=['crash','exit-error','rejection','units-read','units-subscribe','units-init',
    'diagnostic','lamp-refused','lamp-probe','failure','system',
    'invalid-model','renderer','reset','refused','timeout','dns','unreachable',
    'permission','storage','javascript','battery','rhmi','display','rtti','weather','tasu',
    'socket','signal','gong','upload','startup','exit','recovered','renderer-online','other'];
function local(file,max) {
    try { return JSON.parse(read(file,max)) || {}; } catch (_) { return {}; }
}
// This is the helper's last file check, not proof the running host reloaded.
function displayCheck(snapshot) {
    const d=snapshot.display;
    if (!d || typeof snapshot.version!=='string' || !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(snapshot.version)) return null;
    const check={version:snapshot.version, phase:choice(d.phase,['off','ready','unsupported','error','retry'])};
    if (check.phase==='unsupported')
        check.reason=choice(d.reason,['version','missing','files','backup','permissions','verify','offline','interface']);
    if (d.adapted === true) {
        check.adapted=true; check.layout=d.layout===true; check.alerts=d.alerts===true;
    }
    for (const k of ['enabled','health','dpf','regen']) {
        if (d.config && typeof d.config[k]==='boolean') check[k]=d.config[k];
    }
    return check;
}
// Rebuild the report from an allowlist, using indexes into the existing
// app inventory. No path, UID, arbitrary file name or unit name is sent.
function sources(root,apps) {
    const raw=local(path.join(root,'log-sources.json'),131072);
    if (raw.schema!==1 || !time(raw.at) || !Array.isArray(raw.apps)) return null;
    const state=v=>choice(v,['present','missing','denied','skipped','partial','empty','timeout']);
    const flag=v=>typeof v==='boolean'?v:null;
    const d=raw.dlt||{}, j=raw.journal||{};
    const result={at:raw.at,stale:Math.abs(Date.now()/1000-raw.at)>1200,
        dlt:{socket:state(d.socket),pipes:state(d.pipes),directory:state(d.directory),files:count(d.files)},
        journal:{socket:state(j.socket),volatile:state(j.volatile),persistent:state(j.persistent),
            uidIndex:state(j.uidIndex),unitIndex:state(j.unitIndex),
            weatherUnit:flag(j.weatherUnit),trafficUnit:flag(j.trafficUnit)},
        fields:['appIndex','data','loggingId','traceNameMatch','journalUidSeen','logs','nestedLogs',
            'archives','traces','databases','otherCandidates','skipped'],rows:[]};
    const seen=new Set();
    for (const r of raw.apps.slice(0,251)) {
        if (!r || typeof r!=='object') continue;
        const index=apps.findIndex(a=>a[0]===r.id && a[1]===r.version);
        if (index<0 || seen.has(index)) continue;
        seen.add(index);
        const id=typeof r.loggingId==='string' && /^[a-z0-9_]{1,4}$/i.test(r.loggingId)?r.loggingId:'';
        const trace=id && (d.directory==='present' || r.traceMatch===true)?r.traceMatch===true:null;
        result.rows.push([index,state(r.state),id,trace,flag(r.uidSeen),count(r.logs),count(r.nested),
            count(r.archives),count(r.traces),count(r.databases),count(r.other),count(r.skipped)]);
    }
    return result;
}
function systemHistory(root,apps) {
    const raw=local(path.join(root,'system-history.json'),65536);
    if (raw.schema!==1 || !time(raw.at) || !Array.isArray(raw.rows)) return null;
    const status={}, formats={}, traces=raw.traces||{};
    const state=v=>choice(v,['ok','none','empty','partial','missing','limit','timeout','denied','skipped']);
    for (const k of ['apps','weatherTraffic','services']) status[k]=state((raw.status||{})[k]);
    for (const k of ['daemonState','storageV1','serialV1','text','binary','empty','unreadable','skipped','unknown']) {
        const n=count((traces.formats||{})[k]);
        if (n>0 && n<=8) formats[k]=n;
    }
    const rows=[];
    for (const e of raw.rows.slice(-80)) {
        if (!Array.isArray(e) || !time(e[0]) || e[0]>raw.at+5 || e[0]<raw.at-86400) continue;
        if (e[7]==='uid') {
            if (!apps.some(a=>a[0]===e[1] && e[6]===a[1])) continue;
        } else if (e[7]!=='unit' || !['weather-service','traffic-service'].includes(e[1]) || e[6]!=='') continue;
        rows.push([e[0],e[1],choice(e[2],['error','warn']),choice(e[3],codes),count(e[4]),excerpt(e[5]),e[6],e[7]]);
    }
    return {at:raw.at,stale:Math.abs(Date.now()/1000-raw.at)>600,status,
        traces:{state:state(traces.state),formats},
        fields:['at','app','level','category','occurrences','message','installedVersion','matchedBy'],rows};
}
function appHistory(root) {
    const s=local(path.join(root,'app-history.json'),131072);
    const apps=[], events=[];
    if (s.schema!==1 || !Array.isArray(s.apps) || !Array.isArray(s.events)) return {apps,events,fatal:0};
    for (const app of s.apps.slice(0,251)) {
        if (!Array.isArray(app)) continue;
        const id=app[0], v=app[1];
        if (typeof id!=='string' || !/^[a-z0-9][a-z0-9_.-]{0,62}$/i.test(id) || /[A-HJ-NPR-Z0-9]{17}|github_pat_|gh[pousr]_/.test(id)) continue;
        apps.push([id,typeof v==='string' && /^\d{1,5}(\.\d{1,5}){1,3}$/.test(v)?v:'',
            choice(app[2],['read','no-log','partial','unreadable']),count(app[3]),count(app[4]),
            count(app[5]),count(app[6]),time(app[7])]);
    }
    const ids=new Set(apps.map(a=>a[0]));
    for (const e of s.events.slice(-300)) {
        if (!Array.isArray(e) || !ids.has(e[1]) || !time(e[0])) continue;
        const row=[e[0],e[1],choice(e[2],['info','warn','error','fatal']),choice(e[3],codes),count(e[4])];
        if (s.classifier===3) row.push(excerpt(e[5]),
            typeof e[6]==='string' && /^\d{1,5}(\.\d{1,5}){1,3}$/.test(e[6])?e[6]:'',
            choice(e[7],['log','scan']));
        events.push(row);
    }
    return {apps,events,fatal:count(s.fatal),classifier:[2,3].includes(s.classifier)?s.classifier:1};
}
function payload(dir,root=ROOT,reason='manual',snapshot=appHistory(root)) {
    const history=list(path.join(root,'network-history.json')).filter(x=>x && time(x.at)).slice(-160)
        .map(row=>Object.assign({at:row.at},status(row)));
    const checks=list(path.join(dir,SAMPLE)).filter(x=>x && time(x.at)).slice(-48).map(clean);
    const apps=snapshot.apps, events=snapshot.events.slice();
    const zero=zeroCheck(local(path.join(dir,ZERO),1024));
    if (!zero && !checks.length && !apps.length && !history.length) throw Error('empty');
    const data={schema:2,version:'0.9.3',classifier:snapshot.classifier||1,timeUnit:'UTC seconds',reason,history,checks,
        appFields:['id','version','coverage','lines','warnings','errors','crashes','lastWrite'],
        eventFields:['at','app','level','category','occurrences'],apps,events};
    if (snapshot.classifier===3) data.eventFields.push('message','version','timeSource');
    const keeper=local(path.join(root,'status.json'),4096);
    const display=displayCheck(keeper);
    if (display) data.clusterDisplay=display;
    if (keeper.gong && display && keeper.version===display.version) {
        const sample=keeper.greenEvent || {};
        data.greenLight={version:display.version, disk:choice(keeper.gong,['ready','retry','unsupported','error']),
            alertsOff:keeper.alertsOff===true};
        if (keeper.gong==='ready' && keeper.mini===true && sample.result) {
            if (sample.route==='preview-poc' || sample.route==='direct-poc') data.greenLight.route=sample.route;
            else if (!keeper.greenInstance) data.greenLight.route='direct-poc';
            data.greenLight.result=choice(sample.result,['pending','loaded','requested','playing','blocked','unavailable','unconfirmed']);
            if (time(sample.at)) data.greenLight.at=sample.at;
        }
    }
    if (zero) data.rotationZero=zero;
    const inventory=sources(root,apps);
    if (inventory) data.sources=inventory;
    const system=systemHistory(root,apps);
    if (system) data.system=system;
    // Keep every app in the inventory. Prefer recent events and drop the
    // oldest optional samples first when near GitHub's issue body limit.
    let json=JSON.stringify(data);
    while (json.length>60000) {
        const rows=history.length>24?history:checks.length>8?checks:data.events.length>80?data.events:
            system && system.rows.length>24?system.rows:data.events.length?data.events:
            system && system.rows.length?system.rows:history.length?history:checks;
        if (!rows.length) throw Error('size');
        if (rows===data.events) data.events=retain(rows,Math.floor(rows.length*0.75));
        else if (system && rows===system.rows) system.rows=retain(rows,Math.floor(rows.length*0.75));
        else rows.splice(0,Math.ceil(rows.length/4));
        data.shortened=true;
        json=JSON.stringify(data);
    }
    const title='THE 7 / '+reason+' / '+new Date().toISOString();
    return {title,body:'~~~json\n'+json+'\n~~~'};
}
// Use only the custom Internet lease. Never change iDrive's resolver or send
// GitHub lookups to the BMW telematics resolver.
function uplink(dir) {
    const dns=require('dns'), net=require('net');
    for (const file of [path.join(dir,'uplink.json'),'/run/mgu-uplink/lease.json']) {
        try {
            const servers=JSON.parse(read(file,16384)).dns.filter(ip=>net.isIPv4(ip) &&
                ip!=='160.48.199.226' && !ip.startsWith('127.'));
            if(!servers.length) continue;
            const resolver=new dns.Resolver();
            resolver.setServers(servers);
            return (name,options,callback)=>resolver.resolve4(name,(err,ips)=>{
                if (err || !ips || !ips.length) return callback(Error('DNS'));
                if (options && options.all) return callback(null,ips.map(address=>({address,family:4})));
                callback(null,ips[0],4);
            });
        } catch (_) {}
    }
    throw Error('uplink');
}

const repo='/repos/alexp50/bmw-connecteddrive-logs';
function github(method,token,lookup,body,recent) {
    return new Promise((resolve,reject)=>{
        const headers={Accept:'application/vnd.github+json','User-Agent':'Cockpit-Tools',
            Authorization:'Bearer '+token};
        if(body) {
            headers['Content-Type']='application/json';
            headers['Content-Length']=Buffer.byteLength(body);
        }
        let req,settled=false;
        function done(code,data) {
            if(settled) return;
            settled=true;
            clearTimeout(timer);
            if(code) reject(Error(code)); else resolve(data);
        }
        const timer=setTimeout(()=>{done('timeout');if(req) req.destroy();},12500);
        try {
            req=require('https').request({hostname:'api.github.com',port:443,method,headers,lookup,
                path:repo+(recent?'/issues?state=all&per_page=1':method==='POST'?'/issues':''),agent:false,rejectUnauthorized:true},res=>{
                // No redirects. In particular never forward the token elsewhere.
                res.on('error',()=>done('network'));
                res.on('aborted',()=>done('network'));
                if (res.statusCode!==(method==='POST'?201:200)) {
                    res.resume();
                    return done([401,403,404].includes(res.statusCode)?'auth':'rejected');
                }
                let data='';
                res.setEncoding('utf8');
                res.on('data',chunk=>{
                    data+=chunk;
                    if (data.length>131072) {done('rejected');req.destroy();}
                });
                res.on('end',()=>{
                    try { done(null,JSON.parse(data)); } catch (_) {done('rejected');}
                });
            });
            req.on('error',()=>done('network'));
            req.end(body);
        } catch (_) {done('network');}
    });
}
function phoneDir() {
    const uid=process.getuid();
    const dir=ROOT+'/phone-'+uid;
    const stat=fs.lstatSync(dir);
    if (!uid || !stat.isDirectory() || stat.uid!==uid || (stat.mode&0o7777)!==0o700 ||
        fs.realpathSync(dir)!==dir) throw Error('folder');
    return dir;
}
function readKey(name) {
    try {
        const stat=fs.lstatSync(name);
        if ((stat.mode&0o777)!==0o600 || stat.uid!==process.getuid() || stat.nlink!==1) return null;
        const value=read(name,256).trim();
        if (/^github_pat_[A-Za-z0-9_]{40,220}$/.test(value)) return value;
    } catch (_) {}
    return null;
}
function credential() {
    try {
        const key=readKey(phoneDir()+'/upload.token');
        if (key) return key;
    } catch (_) {}
    return readKey(ROOT+'/upload.token');
}
function hasCredential() { return !!credential(); }
async function verifyRepo(token,lookup) {
    const meta=await github('GET',token,lookup);
    if (!meta || meta.id!==1508482005 || meta.private!==true || meta.visibility!=='private' ||
        meta.full_name!=='alexp50/bmw-connecteddrive-logs' || !meta.has_issues) throw Error('private');
}
function pairingLink(dir) {
    try { phoneDir(); } catch (_) { throw Error('folder'); }
    return uplink(dir);
}
async function installPhoneToken(token,lookup,active) {
    if (!active() || !/^github_pat_[A-Za-z0-9_]{40,220}$/.test(token)) throw Error('input');
    await verifyRepo(token,lookup);
    if (!active()) throw Error('expired');
    const dir=phoneDir();
    const tmp=dir+'/.new-'+require('crypto').randomBytes(12).toString('hex');
    const dest=dir+'/upload.token';
    const fd=fs.openSync(tmp,'wx',0o600);
    try {
        try {
            fs.fchmodSync(fd,0o600);
            fs.writeFileSync(fd,token);
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        if (!active() || dir!==phoneDir()) throw Error('expired');
        fs.renameSync(tmp,dest);
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
    if (readKey(dest)!==token) throw Error('storage');
}
const MODE='report-mode.json', DELIVERY='report-delivery.json';
const now=()=>Math.floor(Date.now()/1000);
function write(dir,name,state) {
    const file=path.join(dir,name);
    const tmp=file+'.'+process.pid+'.'+Date.now();
    fs.writeFileSync(tmp,JSON.stringify(state),{mode:0o600,flag:'wx'});
    try { fs.renameSync(tmp,file); }
    catch (e) { fs.unlinkSync(tmp); throw e; }
}
function enabled(dir) {
    return local(path.join(dir,MODE),256).automatic===true;
}
function setAutomatic(dir,on) {
    write(dir,MODE,{automatic:on===true});
}
function delivery(dir) {
    return local(path.join(dir,DELIVERY),2048);
}
function reportStatus(dir,root=ROOT) {
    const state=delivery(dir);
    const apps=appHistory(root).apps;
    const inventory=sources(root,apps);
    const system=systemHistory(root,apps);
    const journalFailed=system && !system.stale && ![system.status.apps,system.status.weatherTraffic]
        .some(v=>['ok','empty','partial'].includes(v));
    // Reuse the same allowlisted snapshot for the on-screen inventory.
    // A trace name or journal UID match does not imply a readable app log.
    const traces=new Set(inventory && !inventory.stale?
        inventory.rows.filter(r=>r[3]===true).map(r=>r[0]):[]);
    const journal=new Set(system && !system.stale?
        system.rows.filter(r=>r[7]==='uid').map(r=>r[1]+':'+r[6]):[]);
    const entries=apps.map(([id,version,coverage],i)=>({id,version,coverage,
        journal:journal.has(id+':'+version),trace:traces.has(i)}));
    return {enabled:enabled(dir),paired:!!credential(),total:apps.length,
        entries,
        journalFailed:!!journalFailed,
        journal:system && !system.stale?system.rows.length:null,
        scanned:inventory && !inventory.stale?inventory.rows.length:null,
        readable:apps.filter(a=>a[2]==='read' || a[2]==='partial' && a[7]).length,
        last:time(state.sent),number:count(state.number),error:choice(state.error,
            ['private','uplink','auth','timeout','setup','network','rejected','pending'])};
}
function due(state,snapshot,at) {
    if (!snapshot.apps.length) return null;
    if (time(state.retry) && state.retry>at && state.retry-at<=86400) return null;
    const age=time(state.sent) && state.sent<=at ? at-state.sent : Infinity;
    if (age>=3600 && snapshot.fatal>count(state.fatal)) return 'crash';
    if (age>=86400) return 'daily';
    return null;
}
function acquire(dir) {
    const lock=path.join(dir,'report-upload.lock');
    try {
        const s=fs.lstatSync(lock);
        if (!s.isFile() || Math.abs(Date.now()-s.mtime.getTime())<90000) throw Error('busy');
        fs.unlinkSync(lock);
    } catch (e) { if(e.code!=='ENOENT') throw Error('busy'); }
    try { fs.writeFileSync(lock,'',{mode:0o600,flag:'wx'}); }
    catch (_) { throw Error('busy'); }
    return ()=>{try { fs.unlinkSync(lock); } catch (_) {}};
}
function confirmed(issue) {
    return issue && Number.isSafeInteger(issue.number) && issue.number>0 &&
        issue.html_url==='https://github.com/alexp50/bmw-connecteddrive-logs/issues/'+issue.number;
}
async function deliver(dir,auto,root) {
    const snapshot=appHistory(root);
    if (auto && (!enabled(dir) || !due(delivery(dir),snapshot,now()))) return null;
    const release=acquire(dir);
    const state=delivery(dir);
    const reason=auto?due(state,snapshot,now()):'manual';
    function success(number,fatal) {
        write(dir,DELIVERY,{sent:now(),number,fatal});
        return number;
    }
    try {
        if (!reason || auto && !enabled(dir)) return null;
        const token=credential();
        if (!token) throw Error('setup');
        const lookup=uplink(dir);
        await verifyRepo(token,lookup);
        // If a POST lost its response, check the last issue in the dedicated
        // repo before retrying. Never log or persist the issue body.
        if (state.pending && typeof state.pending.title==='string') {
            const recent=await github('GET',token,lookup,null,true);
            if (!Array.isArray(recent)) throw Error('rejected');
            if (confirmed(recent[0]) && recent[0].title===state.pending.title)
                return success(recent[0].number,count(state.pending.fatal));
        }
        if (auto && !enabled(dir)) return null;
        const report=payload(dir,root,reason,snapshot);
        state.pending={title:report.title,fatal:snapshot.fatal};
        state.retry=now()+900;
        state.error='pending';
        write(dir,DELIVERY,state);
        const issue=await github('POST',token,lookup,JSON.stringify(report));
        if (!confirmed(issue)) throw Error('rejected');
        return success(issue.number,snapshot.fatal);
    } catch (e) {
        state.error=choice(e.message,['private','auth','uplink','setup','timeout','network','rejected']);
        state.retry=now()+(['auth','private','setup'].includes(state.error)?21600:900);
        write(dir,DELIVERY,state);
        if (auto) return null;
        throw e;
    } finally { release(); }
}
const upload=dir=>deliver(dir,false,ROOT);
const automatic=dir=>deliver(dir,true,ROOT);
module.exports={uplink,save,saveZero,payload,upload,automatic,setAutomatic,reportStatus,hasCredential,pairingLink,installPhoneToken};
