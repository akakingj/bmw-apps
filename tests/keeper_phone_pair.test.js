'use strict';
// Browser WebCrypto -> Node recipient. All HTTPS is simulated, no car, no real token.
const assert=require('assert'), fs=require('fs'), path=require('path'), vm=require('vm');
const crypto=require('crypto'), {EventEmitter}=require('events');
const source=name=>fs.readFileSync(path.resolve(__dirname,'..',name),'utf8');
const readApp=file=>source('apps/cluster_light_keeper/'+file+'.js');
const next=()=>new Promise(resolve=>setImmediate(resolve));
const mockToken='github_pat_'+'a'.repeat(82);
function session() {
    const req=new EventEmitter(), res=new EventEmitter(), updates=[], received=[];
    const lookup=()=>{}, active={visible:true};
    let address, feed, expiry, envelope;
    req.destroy=()=>{req.closed=true; res.emit('aborted');};
    req.setTimeout=()=>{};
    req.end=()=>{};
    res.statusCode=200;
    res.setEncoding=()=>{};
    const deps={
        crypto, https:{request(opts,respond) {
            assert.strictEqual(opts.hostname,'ntfy.sh');
            assert.strictEqual(opts.lookup,lookup);
            assert(opts.rejectUnauthorized && !opts.headers.Authorization);
            assert.strictEqual(opts.method,'GET');
            address=opts.path.split('/')[1];
            feed=()=>respond(res);
            return req;
        }},
        './connection-log':{pairingLink:()=>lookup,async installPhoneToken(token,dns,current) {
            assert.strictEqual(dns,lookup);
            await next();
            if(current())received.push(token);
        }}
    };
    const mod={exports:{}};
    vm.runInNewContext(readApp('pair-phone'),{module:mod,require:k=>deps[k],Buffer,
        setTimeout:(f,n)=>{if(n===300000)expiry=f;}, clearTimeout(){}});
    const car=mod.exports.start('data',()=>active.visible,s=>updates.push(s));
    assert(!updates.length);
    feed();
    function frame(event,message) {
        const data=JSON.stringify({event,message,topic:address})+'\n';
        res.emit('data',data.slice(0,12));
        res.emit('data',data.slice(12));
    }
    frame('open');
    const page={window:{},btoa,atob,crypto:crypto.webcrypto,TextEncoder,AbortController,setTimeout,clearTimeout,
        fetch:async (url,options)=>{
            assert.strictEqual(url,'https://ntfy.sh/'+address);
            assert.strictEqual(options.headers['X-Cache'],'no');
            assert.strictEqual(options.headers['X-Firebase'],'no');
            assert.strictEqual(options.redirect,'error');
            assert.strictEqual(options.credentials,'omit');
            assert(!JSON.stringify(options).includes(mockToken));
            envelope=options.body;
            return {ok:true};
        }};
    vm.runInNewContext(source('phone-pair/seal.js'),page);
    return {car,updates,received,active,req,expiry,send:s=>frame('message',s),async seal() {
        const scan=updates[0];
        const link=await page.window.SevenLink.prepare(new URL(scan.url).hash);
        assert.strictEqual(link.code,scan.code);
        await link.send(mockToken);
        assert(envelope);
        return envelope;
    }};
}
async function run(){
    const a=session(), b=session();
    const box=await a.seal();
    b.send(box);
    a.send(box.slice(0,-6)+(box.slice(-6,-5)==='a'?'b':'a')+box.slice(-5));
    assert.strictEqual(a.updates.length,1);
    assert.strictEqual(b.updates.length,1);
    a.send(box);
    a.send(box);
    await next();
    assert.deepStrictEqual(a.received,[mockToken]);
    assert.deepStrictEqual(a.updates.map(s=>s.phase),['scan','checking','paired']);
    assert(!JSON.stringify(a.updates).includes(mockToken));
    const other=await b.seal();
    b.expiry();
    b.send(other);
    assert.strictEqual(b.updates[1].phase,'expired');
    const c=session();
    c.send(await c.seal());
    c.car.stop();
    const d=session();
    const last=await d.seal();
    d.active.visible=false;
    d.send(last);
    await next();
    for(const test of [b,c,d])assert(test.req.closed && !test.received.length);
    console.log('Phone pairing: WebCrypto/Node, verification code, tamper, replay, cancel and expiry passed');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
