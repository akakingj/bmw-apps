'use strict';
const assert = require('assert');
const {preview} = require('../apps/cluster_light_keeper/mini-preview');
const manifest = require('../apps/cluster_light_keeper/app.json');
async function play(o={}) {
    let calls=0, watches=0, closed=0, callback, requested=0, accepted=0, later;
    const signals = {
        watch: async (name,instance,h) => {
            assert.strictEqual(instance,'1');
            assert(manifest.signals[name]);
            watches++;
            if (h.statusCarSpeed2) {
                if (!o.noSpeed) h.statusCarSpeed2({speedVehicleCentreOfGravity:o.speed ?? 40});
            } else {
                callback=h;
                if (o.blocked) h.reportGongAvailability({gongType:{value:'12'},gongAvailability:{_value:'1'}});
                if (o.early) for (let i=0;i<256;i++)
                    h.gongStatusChangeAndConfirmation({identifier:208,gongHandle:i,gongStatus:2});
            }
            return {proxy:{isAvailable:()=>!o.offline},shutdown:async()=>closed++};
        },
        call: async (proxy,method,p) => {
            calls++;
            assert.strictEqual(method,'requestGong');
            assert(Number.isInteger(p.handle) && p.handle>=0 && p.handle<=255);
            assert.deepStrictEqual(p,{location:0,identifier:208,handle:p.handle,duration:'SINGLE',type:'POC',distance:0,angle:0});
            if (o.timeout) throw new Error('RPC timed out');
            if (o.silent) return;
            const event = {
                identifier:o.wrongId ? 207 : 208,
                gongHandle:o.mismatch ? p.handle+1 : p.handle,
                gongStatus:o.status === undefined ? 'PLAYING' : o.status
            };
            if (o.wrapped) {
                event.identifier={value:'208'};
                event.gongHandle={_value:String(event.gongHandle)};
            }
            const fire = () => callback.gongStatusChangeAndConfirmation(event);
            if (o.delay) later=fire;
            else fire();
        }
    };
    const result = await preview({signals},()=>!!o.cancelled,undefined,async()=>{
        if (later) { const fire=later; later=null; fire(); }
    },{
        automatic:!!o.automatic,level:6,beforeRequest:()=>requested++,accepted:route=>{
            assert.strictEqual(route,'BMW gong');
            accepted++;
        }
    });
    assert.strictEqual(watches,closed);
    assert.strictEqual(calls,o.skip?0:1);
    assert.strictEqual(requested,calls);
    assert.strictEqual(accepted,o.confirmed?1:0);
    return result;
}

(async () => {
    for (const automatic of [true,false]) {
        assert.match(await play({automatic,confirmed:true}), /reported POC playback/);
        for (const status of [2,'2',{value:'PLAYING'},{_value:'2'}])
            assert.match(await play({automatic,confirmed:true,status,delay:true,wrapped:true}), /reported POC playback/);
        assert.match(await play({automatic,mismatch:true}), /not confirmed/);
        assert.match(await play({automatic,wrongId:true}), /not confirmed/);
        assert.match(await play({automatic,early:true,silent:true}), /not confirmed/);
        for (const status of [1,'STOPPED','',true,'2e0',null])
            assert.match(await play({automatic,status}), /not confirmed/);
        for (const status of ['ERROR', 'INTERRUPTED',0,{_value:'3'}])
            assert.match(await play({automatic,status}), /declined/);
        assert.match(await play({automatic,timeout:true}), /timed out/);
        assert.match(await play({automatic,blocked:true,skip:true}), /unavailable/);
        assert.match(await play({automatic,offline:true,skip:true}), /unavailable/);
    }
    assert.match(await play({cancelled:true,skip:true}), /cancelled/);
    for (const sample of [{noSpeed:true},{speed:641},{speed:-1},{speed:'0'}])
        assert.match(await play({...sample,automatic:true,skip:true}), /Fresh low-speed/);
    console.log('Native gong request, response matching, speed gate and cleanup passed.');
})().catch(err=>{console.error(err); process.exitCode=1;});
