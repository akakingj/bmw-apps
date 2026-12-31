'use strict';
const assert = require('assert');
const {preview} = require('../apps/cluster_light_keeper/mini-preview');
const manifest = require('../apps/cluster_light_keeper/app.json');
async function play(o={}) {
    let calls=0, watches=0, closed=0, callback, requested=0, accepted=0, rejected=0, pending;
    const signals = {
        watch: async (name,instance,h) => {
            assert.strictEqual(instance,'1');
            assert(manifest.signals[name]);
            watches++;
            if (h.statusCarSpeed2) {
                if (!o.noSpeed) h.statusCarSpeed2({speedVehicleCentreOfGravity:o.speed ?? 40});
            } else {
                callback=h;
                if (o.blocked) h.reportGongAvailability({gongType:12,gongAvailability:1});
            }
            return {proxy:{isAvailable:()=>!o.offline},shutdown:async()=>closed++};
        },
        call: async (proxy,method,p) => {
            calls++;
            assert.strictEqual(method,'requestGong');
            assert(Number.isInteger(p.handle) && p.handle>=0 && p.handle<=255);
            assert.deepStrictEqual(p,{location:0,identifier:208,handle:p.handle,duration:'SINGLE',type:'POC',distance:0,angle:0});
            const reply=()=>callback.gongStatusChangeAndConfirmation({
                identifier:{value:'208'},gongHandle:{_value:String(o.mismatch?p.handle+1:p.handle)},
                gongStatus:o.declined?'ERROR':o.interrupted?'INTERRUPTED':{value:'2'}
            });
            if (o.late) pending=reply;
            else reply();
        }
    };
    const result = await preview({signals},()=>!!o.cancelled,undefined,async()=>{
        if (pending) {
            assert.strictEqual(closed,0);
            assert.strictEqual(accepted,0);
            pending();
            pending=null;
        }
    },{
        automatic:!!o.automatic,level:6,beforeRequest:()=>requested++,rejected:()=>rejected++,accepted:route=>{
            assert.strictEqual(route,'BMW gong');
            accepted++;
        }
    });
    assert.strictEqual(watches,closed);
    assert.strictEqual(calls,o.skip?0:1);
    assert.strictEqual(requested,calls);
    assert.strictEqual(accepted,o.declined || o.interrupted || o.mismatch ? 0 : calls);
    assert.strictEqual(rejected,o.automatic && o.declined && !o.mismatch ? 1 : 0);
    return result;
}

(async () => {
    for (const automatic of [true,false]) {
        assert.match(await play({automatic}), /reported POC playback/);
        assert.match(await play({automatic,late:true}), /reported POC playback/);
        assert.match(await play({automatic,late:true,interrupted:true}), /interrupted/);
        assert.match(await play({automatic,late:true,declined:true}), /declined/);
        assert.match(await play({automatic,late:true,declined:true,mismatch:true}), /not confirmed/);
        assert.match(await play({automatic,mismatch:true}), /not confirmed/);
        assert.match(await play({automatic,declined:true}), /declined/);
        assert.match(await play({automatic,blocked:true,skip:true}), /unavailable/);
        assert.match(await play({automatic,offline:true,skip:true}), /unavailable/);
    }
    assert.match(await play({cancelled:true,skip:true}), /cancelled/);
    for (const sample of [{noSpeed:true},{speed:641},{speed:-1},{speed:'0'}])
        assert.match(await play({...sample,automatic:true,skip:true}), /Fresh low-speed/);
    console.log('Native gong request, response matching, speed gate and cleanup passed.');
})().catch(err=>{console.error(err); process.exitCode=1;});
