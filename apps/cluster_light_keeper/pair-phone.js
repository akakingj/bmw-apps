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
    const fragment='#v2.'+expires+'.'+enc(local.generateKeys());
    const salt=digest('topic:'+fragment), topic='seven-'+enc(salt);
    const code=String(digest('verify:'+fragment).readUInt32BE(0)%1000000).padStart(6,'0').replace(/^.../,'$& ');
    const url='https://alexp50.github.io/bmw-apps/?v=2'+fragment;
    let req,closed=false,opened=false,checking=false,text='';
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
    function receive() {
        if (closed || checking) return;
        if (!isActive()) return end('expired');
        const token=opened && unseal(text,local,salt,fragment);
        text='';
        if (!token) return end('invalid');
        checking=true;
        local=null;
        notify({phase:'checking'});
        reports.installPhoneToken(token,lookup,isActive).then(()=>end('paired'),err=>{
            end(['private','auth','timeout','network','expired'].includes(err.message)?err.message:'storage');
        });
    }
    try {
        // The relay streams one POST to one waiting GET. No response body or
        // headers arrive until the phone sends, so show the QR on request flush.
        req=https.request({hostname:'ppng.io',port:443,path:'/'+topic,method:'GET',agent:false,
            lookup,rejectUnauthorized:true,headers:{'User-Agent':'THE7-Pair/2',Accept:'text/plain','Cache-Control':'no-store'}},res=>{
            res.on('error',disconnected);
            res.on('aborted',disconnected);
            if(res.statusCode!==200 || !isActive())return disconnected();
            res.setEncoding('utf8');
            res.on('data',part=>{
                if(closed || checking)return;
                if(text.length+part.length>512)return end('invalid');
                text+=part;
            });
            res.once('end',receive);
        });
        req.once('finish',()=>{
            if(!isActive())return end('expired');
            clearTimeout(opening);
            opened=true;
            notify({phase:'scan',code,url,expires});
        });
        req.on('error',disconnected);
        req.end();
    } catch (_) { stop(); throw Error('connection'); }
    return {stop};
}
module.exports={start};
