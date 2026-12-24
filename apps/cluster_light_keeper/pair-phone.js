'use strict';
// Pairing only exists while Diagnostic reports is visible. No HTTP listener,
// persistent pairing key, helper subprocess, or user-selected upload target.
const crypto = require('crypto'), https = require('https');
const reports = require('./connection-log');
const enc = b=>b.toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const digest = s=>crypto.createHash('sha256').update(s).digest();
function decode(s) {
    const b=Buffer.from(s.replace(/-/g,'+').replace(/_/g,'/'),'base64');
    if(enc(b)!==s) throw Error('input');
    return b;
}
function unseal(message,local,salt,fragment) {
    if(typeof message!=='string' || message.length>512 ||
        !/^v1\.[\w-]{87}\.[\w-]{16}\.[\w-]{90,330}$/.test(message)) return null;
    let shared,prk,key,clear,chunk;
    try {
        const parts=message.split('.');
        const peer=decode(parts[1]), iv=decode(parts[2]), box=decode(parts[3]);
        if(peer[0]!==4 || peer.length!==65 || iv.length!==12 || box.length<67) return null;
        shared=local.computeSecret(peer);
        // RFC 5869, one SHA-256 output block. MGU Node 12 predates hkdfSync.
        prk=crypto.createHmac('sha256',salt).update(shared).digest();
        key=crypto.createHmac('sha256',prk).update('THE 7/pair/v1').update(Buffer.from([1])).digest();
        const cipher=crypto.createDecipheriv('aes-256-gcm',key,iv);
        cipher.setAAD(Buffer.from(fragment));
        cipher.setAuthTag(box.slice(-16));
        chunk=cipher.update(box.slice(0,-16));
        clear=Buffer.concat([chunk,cipher.final()]);
        const token=clear.toString('utf8');
        return /^github_pat_[A-Za-z0-9_]{40,220}$/.test(token)?token:null;
    } catch (_) { return null; }
    finally { for(const bytes of [shared,prk,key,chunk,clear]) if(bytes)bytes.fill(0); }
}

function start(dir,visible,notify) {
    const lookup=reports.pairingLink(dir);
    let local=crypto.createECDH('prime256v1');
    const expires=Date.now()+300000;
    const fragment='#v1.'+expires+'.'+enc(local.generateKeys());
    const salt=digest('topic:'+fragment), topic='seven-'+enc(salt);
    const code=String(digest('verify:'+fragment).readUInt32BE(0)%1000000).padStart(6,'0').replace(/^.../,'$& ');
    const url='https://alexp50.github.io/bmw-apps/'+fragment;
    let req,closed=false,opened=false,checking=false,text='',attempts=0;
    const isActive=()=>!closed && visible() && Date.now()<expires;
    const deadline=setTimeout(()=>end('expired'),300000);
    const opening=setTimeout(()=>end('connection'),15500);
    function stop() {
        closed=true;
        local=null;
        clearTimeout(deadline);
        clearTimeout(opening);
        if(req)req.destroy();
    }
    function end(phase) {
        if(closed)return;
        stop();
        notify({phase});
    }
    function disconnected() {
        if(!closed && !checking)end('connection');
    }
    function receive(event) {
        if(!isActive())return end('expired');
        if(checking || !event || event.topic!==topic)return;
        if(!opened && event.event==='open') {
            clearTimeout(opening);
            opened=true;
            notify({phase:'scan',code,url,expires});
        } else if(opened && event.event==='message') {
            if(++attempts>5)return end('invalid');
            const token=unseal(event.message,local,salt,fragment);
            if(!token)return;
            checking=true;
            local=null;
            req.destroy();
            notify({phase:'checking'});
            reports.installPhoneToken(token,lookup,isActive).then(()=>end('paired'),err=>{
                end(['private','auth','timeout','network','expired'].includes(err.message)?err.message:'storage');
            });
        }
    }
    try {
        req=https.request({hostname:'ntfy.sh',port:443,path:'/'+topic+'/json',method:'GET',agent:false,
            lookup,rejectUnauthorized:true,headers:{'User-Agent':'THE7-Pair/1',Accept:'application/x-ndjson'}},res=>{
            res.on('error',disconnected);
            res.on('aborted',disconnected);
            res.on('end',disconnected);
            if(res.statusCode!==200 || !isActive())return disconnected();
            res.setEncoding('utf8');
            res.on('data',part=>{
                if(closed || checking)return;
                text+=part;
                if(text.length>8192)return end('invalid');
                for(let pos; (pos=text.indexOf('\n'))>=0 && !checking && !closed;) {
                    const line=text.slice(0,pos);
                    text=text.slice(pos+1);
                    if(!line.trim())continue;
                    try {receive(JSON.parse(line));} catch(_){end('invalid');}
                }
            });
        });
        req.setTimeout(80000,disconnected);
        req.on('error',disconnected);
        req.end();
    } catch (_) { stop(); throw Error('connection'); }
    return {stop};
}
module.exports={start};
