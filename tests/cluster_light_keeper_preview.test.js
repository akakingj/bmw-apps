'use strict';

const assert = require('assert');
const fs = require('fs');
const mini = require('../apps/cluster_light_keeper/mini-preview');
const POC = '/run/mgu-cluster-light-keeper-mini/BMW_POC.wav';

async function exercise(opts) {
    const calls = [], watches = [], playback = [];
    const music = {sinkID:22,sourceID:11,mainConnectionID:8,connectionState:'CS_CONNECTED'};
    const overlay = {sinkID:22,sourceID:12,mainConnectionID:9,connectionState:'CS_CONNECTED'};
    const unknown = Object.assign({}, overlay, {sourceID:13});
    const available = {availability:'A_AVAILABLE'};
    const warning = {sinkID:22,sourceID:14,mainConnectionID:10,connectionState:'CS_CONNECTED'};
    let rows = opts.busy ? [music,overlay] : opts.priority ? [music,warning] : [music];
    let gear, discoveryTicks = 0;
    const sig = {
        async watch(i, one, cb) {
            watches.push(i);
            if (cb.statusCarSpeed2 && !opts.noSpeed)
                cb.statusCarSpeed2({speedVehicleCentreOfGravity:opts.speed === undefined ? 0 : opts.speed});
            if (cb.DataPowerTrain2) {
                gear = cb.DataPowerTrain2;
                gear({statusGearSelectionDrive:opts.park === false ? 'D' : 'P'});
            }
            return {shutdown() { calls.push(['shutdown',i]); }};
        },
        async proxy(i, instance) {
            const delay = opts.delayed ? (instance === '1' ? 2 : 3) : 0;
            return {i, instance, isAvailable:()=>!opts.noProvider && discoveryTicks>=delay};
        },
        async call(p, method, args) {
            assert.ok(p.isAvailable(), method+' called before its provider was available');
            calls.push([method,args,p.instance]);
            const ok = {amError:'E_OK'};
            switch (method) {
            case 'getListMainSources': return Object.assign(ok,{listMainSources:[
                {name:'FmDABCombined',sourceID:11,availability:available},
                {name:'OAPGenericOverlay',sourceID:12,availability:available},
                {name:'WarningSignal',sourceID:14,availability:available}
            ]});
            case 'getListMainSinks': return Object.assign(ok,{listMainSinks:[
                {name:'MediaSink_Front',sinkID:22,availability:available}
            ]});
            case 'getListMainConnections': return Object.assign(ok,{listMainConnections:rows.slice()});
            case 'connect':
                assert.deepStrictEqual(args,{sourceID:12,sinkID:22});
                rows.push(opts.unknown ? unknown : overlay);
                return Object.assign(ok,{mainConnectionID:9});
            case 'playFile':
                assert.strictEqual(p.instance,'OapGenericOverlay');
                assert.deepStrictEqual(args,{path:POC,languageCode:0});
                if (opts.selectDrive) gear({statusGearSelectionDrive:'D'});
                return {EntError:opts.refuse ? 'NOT_AVAILABLE' : 'OK'};
            case 'sendButtonEvent':
                assert.strictEqual(p.instance,'OapGenericOverlay');
                assert.strictEqual(args.button,'STOP');
                return {EntError:'OK'};
            case 'disconnect':
                assert.deepStrictEqual(args,{mainConnectionID:9});
                rows = rows.filter(row => row !== overlay);
                return ok;
            default: throw new Error('Unexpected request: '+method);
            }
        }
    };
    const result = await mini.preview({signals:sig},()=>false,()=>opts.file !== false,async()=>{discoveryTicks++;}, {
        automatic: !!opts.automatic,
        beforeRequest() { playback.push('submit'); },
        accepted() { playback.push('accepted'); },
        rejected() { playback.push('rejected'); }
    });
    assert.ok(rows.includes(music),'Existing music connection stays present');
    if (opts.priority) assert.ok(rows.includes(warning),'Priority audio stays present');
    return {result, watches, playback, calls,
        mutations:calls.filter(([name])=>['connect','playFile','sendButtonEvent','disconnect'].includes(name))};
}

(async () => {
    const good = await exercise({});
    assert.match(good.result,/POC requested/);
    assert.deepStrictEqual(good.mutations.map(([name])=>name),
        ['connect','playFile','sendButtonEvent','sendButtonEvent','disconnect']);
    for (const opts of [{park:false},{speed:20},{file:false},{busy:true}])
        assert.deepStrictEqual((await exercise(opts)).mutations,[]);
    assert.deepStrictEqual((await exercise({unknown:true})).mutations.map(([name])=>name),['connect']);
    assert.match((await exercise({refuse:true})).result,/declined the file/);
    const moved = await exercise({selectDrive:true});
    assert.match(moved.result,/Playback stopped/);
    assert.strictEqual(moved.mutations[moved.mutations.length-1][0],'disconnect');
    const automatic = await exercise({automatic:true,speed:640});
    assert.deepStrictEqual(automatic.watches,['de.bmw.infotainment.vehicle.Vehicle2']);
    assert.deepStrictEqual(automatic.playback,['submit','accepted']);
    assert.deepStrictEqual(automatic.mutations.map(([name])=>name),
        ['connect','playFile','sendButtonEvent','sendButtonEvent','disconnect']);
    for (const opts of [{speed:641},{speed:-1},{speed:NaN},{noSpeed:true}]) {
        const denied = await exercise({...opts,automatic:true});
        assert.match(denied.result,/Fresh low-speed reading required/);
        assert.deepStrictEqual(denied.mutations,[]);
        assert.deepStrictEqual(denied.playback,[]);
    }
    const priority = await exercise({automatic:true,priority:true});
    assert.deepStrictEqual(priority.playback,[]);
    assert.deepStrictEqual(priority.mutations,[]);
    const refused = await exercise({automatic:true,refuse:true});
    assert.deepStrictEqual(refused.playback,['submit','rejected']);
    assert.strictEqual(refused.mutations[refused.mutations.length-1][0],'disconnect');
    const delayed = await exercise({automatic:true,delayed:true});
    assert.deepStrictEqual(delayed.playback,['submit','accepted']);
    const neverReady = await exercise({automatic:true,noProvider:true});
    assert.match(neverReady.result,/did not become available/);
    assert.deepStrictEqual(neverReady.calls.map(([name])=>name),['shutdown']);
    assert.deepStrictEqual(neverReady.playback,[]);

    // Reject a replaced cache file even if its length matches the BMW clip.
    const realStat = fs.statSync, realRead = fs.readFileSync;
    try {
        fs.statSync = (...args) => args[0] === POC ? {isFile:()=>true,size:65492} : realStat(...args);
        fs.readFileSync = (...args) => args[0] === POC ? Buffer.alloc(65492) : realRead(...args);
        const invalid = await mini.preview({get signals() { throw new Error('Invalid asset reached audio setup'); }},()=>false);
        assert.match(invalid,/Verified BMW POC audio is unavailable/);
    } finally { fs.statSync = realStat; fs.readFileSync = realRead; }
    console.log('POC overlay preview: 18 simulated cases passed.');
})().catch(err=>{console.error(err);process.exitCode=1;});
