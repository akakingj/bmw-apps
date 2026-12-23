'use strict';
const fs=require('fs'), path=require('path');
const client=require('./dns-client');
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
function payload(dir,root=ROOT) {
    const history=list(path.join(root,'network-history.json')).filter(x=>x && time(x.at)).slice(-160)
        .map(row=>Object.assign({at:row.at},status(row)));
    const checks=list(path.join(dir,SAMPLE)).filter(x=>x && time(x.at)).slice(-48).map(clean);
    if (!checks.length) throw Error('empty');
    const data={schema:1,version:'0.6.26',timeUnit:'UTC seconds',history,checks};
    const title='ConnectedDrive '+new Date().toISOString();
    return {title,body:'~~~json\n'+JSON.stringify(data)+'\n~~~'};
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
function github(method,token,lookup,body) {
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
                path:repo+(method==='POST'?'/issues':''),agent:false,rejectUnauthorized:true},res=>{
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
function credential() {
    try {
        const name=ROOT+'/upload.token', stat=fs.lstatSync(name);
        if ((stat.mode&0o777)!==0o600 || stat.uid!==process.getuid() || stat.nlink!==1) return null;
        const value=read(name,256).trim();
        if (/^github_pat_[A-Za-z0-9_]{40,220}$/.test(value)) return value;
    } catch (_) {}
    return null;
}
async function upload(dir) {
    const token=credential();
    if (!token) throw Error('setup');
    const lookup=uplink(dir);
    const body=JSON.stringify(payload(dir));
    const meta=await github('GET',token,lookup);
    if (!meta || meta.id!==1508482005 || meta.private!==true || meta.visibility!=='private' ||
        meta.full_name!=='alexp50/bmw-connecteddrive-logs' || !meta.has_issues) throw Error('private');
    const issue=await github('POST',token,lookup,body);
    if (!issue || !Number.isSafeInteger(issue.number) || issue.number<1 ||
        issue.html_url!=='https://github.com/alexp50/bmw-connecteddrive-logs/issues/'+issue.number)
        throw Error('rejected');
    return issue.number;
}
module.exports={save,payload,upload};
