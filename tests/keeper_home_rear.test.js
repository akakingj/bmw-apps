'use strict';
const assert=require('assert');
const fs=require('fs');
const src=require('module').createRequire(require.resolve('../apps/cluster_light_keeper/home-rear'));
const flush=()=>new Promise(resolve=>setImmediate(resolve));

async function test(){
    let now=0,opens=0,closed=0,pending=null;
    const calls=[];
    class Diag {
        async init(){
            opens++;
            this.available=true;
            this.p={shutdown(){closed++;}};
        }
        physical(ecu,sid,request,ms,match,opts){
            calls.push([ecu,sid,...request,ms,opts.maxRetries]);
            assert(!pending);
            assert(!match([0x62,0xdb,0x32]));
            assert(match([0x62,0xdb,0x33]));
            return new Promise(resolve=>{pending=reply=>{pending=null;resolve(reply);};});
        }
    }
    const module={exports:{}};
    require('vm').runInNewContext(fs.readFileSync(src.resolve('./home-rear'),'utf8'),{
        module,require:k=>k==='./kit/diag'?{Diag}:src(k)
    });
    const hsr=module.exports.create({},()=>now);
    const tick=(t,speed=0,front=0)=>hsr.sample(now=t,speed,front);
    const reply=[0x62,0xdb,0x33,0x7d,0x11,1,0,0,0,0,0,0,0,0];
    tick(0);tick(600);tick(1200);
    assert.strictEqual(opens,0,'no idle HSR session');
    tick(1300,0,7);await flush();
    tick(1350,0,7);
    assert.deepStrictEqual(calls[0],[0x2b,0x22,0xdb,0x33,400,0]);
    tick(1610,0,7);
    assert.strictEqual(calls.length,1,'no parallel HSR calls');
    pending(reply);await flush();
    assert(tick(1660,null,7)<-1);
    assert.strictEqual(tick(2210,null,7),null,'expire from request time, not reply time');
    tick(2360,8,7);
    hsr.stop();
    assert.strictEqual(hsr.quietUntil(),2960);
    pending(reply);await flush();
    assert.strictEqual(closed,1);
    assert.strictEqual(tick(2420,8,7),null,'ignore a late angle across focus loss');
    tick(3000,8,7);assert.strictEqual(calls.length,2);
    tick(3050,8);await flush();
    tick(3100,8);now=3510;pending(reply);await flush();
    assert.strictEqual(tick(3520,8),null,'reject a delayed response');
    tick(4100,8);assert.strictEqual(calls.length,3,'back off after a timeout');
    tick(4600,8);pending([0x7f,0x22,0x31]);await flush();
    for(let i=1;i<25;i++)tick(4600+500*i,8);
    assert.strictEqual(calls.length,4,'stop issuing unsupported requests');
    hsr.stop();await flush();
    assert.strictEqual(closed,2);
    console.log('Home rear: idle, steering while stopped, late reply, drop, reentry and refusal passed');
}
test().catch(e=>{console.error(e);process.exitCode=1;});
