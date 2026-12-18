'use strict';

const assert = require('assert');
const fs = require('fs');
const mini = require('../apps/cluster_light_keeper/mini-preview');
const POC = '/run/mgu-cluster-light-keeper-mini/BMW_POC.wav';
const GONG = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';
const LEVEL4 = '/run/mgu-cluster-light-keeper-mini/BMW_POC-4.wav';

async function exercise(opts) {
    const calls = [], watches = [], playback = [], assets = [], proxies = [];
    const music = {sinkID:22,sourceID:11,mainConnectionID:8,connectionState:'CS_CONNECTED'};
    const overlay = {sinkID:22,sourceID:12,mainConnectionID:9,connectionState:'CS_CONNECTED'};
    const unknown = Object.assign({}, overlay, {sourceID:13});
    const available = {availability:'A_AVAILABLE'};
    const warning = {sinkID:22,sourceID:14,mainConnectionID:10,connectionState:'CS_CONNECTED'};
    let rows = opts.busy ? [music,overlay] : opts.priority ? [music,warning] : [music];
    let events, discoveryTicks = 0, cancelled = false, now = 10000;
    const sig = {
        async watch(i, one, cb) {
            watches.push(i);
            if (cb.statusCarSpeed2 && !opts.noSpeed)
                cb.statusCarSpeed2({speedVehicleCentreOfGravity:opts.speed === undefined ? 0 : opts.speed});
            if (opts.staleSpeed && cb.statusCarSpeed2) now += 3000;
            if (i === GONG) {
                events = cb;
                if (opts.cancelAtGong) cancelled = true;
                if (opts.gongUnavailable) cb.reportGongAvailability({gongType:'POC',gongAvailability:'UNAVAILABLE'});
                return {proxy:{i, instance:one, isAvailable:()=>true}, shutdown() { calls.push(['shutdown',i]); }};
            }
            return {shutdown() { calls.push(['shutdown',i]); }};
        },
        async proxy(i, instance) {
            proxies.push(i);
            const delay = opts.delayed ? (instance === '1' ? 2 : 3) : 0;
            return {i, instance, isAvailable:()=>!opts.noProvider && discoveryTicks>=delay};
        },
        async call(p, method, args) {
            assert.ok(p.isAvailable(), method+' called before its provider was available');
            calls.push([method,args,p.instance]);
            const ok = {amError:'E_OK'};
            switch (method) {
            case 'requestGong':
                assert.strictEqual(p.i,GONG);
                assert.strictEqual(p.instance,'1');
                events.gongStatusChangeAndConfirmation({
                    identifier:args.identifier, gongHandle:opts.otherGong ? (args.handle+1)&255 : args.handle,
                    gongStatus:opts.gongDeclined ? 'ERROR' : 'PLAYING'
                });
                return {};
            case 'getListMainSources': return Object.assign(ok,{listMainSources:[
                {name:opts.carPlay ? 'CarPlayMedia' : 'FmDABCombined',sourceID:11,availability:available},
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
                assert.deepStrictEqual(args,{path:Number.isInteger(opts.level) && !opts.automatic ? POC.replace('.wav', '-'+opts.level+'.wav') : POC,languageCode:0});
                if (opts.leavePage) cancelled = true;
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
    const verify = (sha, file) => { assets.push([sha,file]); return opts.file !== false; };
    const originalNow = Date.now;
    let result;
    try {
        Date.now = () => now;
        result = await mini.preview({signals:sig},()=>cancelled,verify,async()=>{discoveryTicks++;}, {
            level: opts.level, assetSha: opts.assetSha,
            automatic: !!opts.automatic,
            beforeRequest() { playback.push('submit'); },
            accepted() { playback.push('accepted'); },
            rejected() { playback.push('rejected'); }
        });
    } finally { Date.now = originalNow; }
    assert.ok(rows.includes(music),'Existing music connection stays present');
    if (opts.priority) assert.ok(rows.includes(warning),'Priority audio stays present');
    return {result, watches, playback, calls, assets, proxies,
        mutations:calls.filter(([name])=>['connect','playFile','sendButtonEvent','disconnect','requestGong'].includes(name))};
}

(async () => {
    const good = await exercise({});
    assert.match(good.result,/POC requested/);
    assert.deepStrictEqual(good.mutations.map(([name])=>name),
        ['connect','playFile','sendButtonEvent','sendButtonEvent','disconnect']);
    assert.deepStrictEqual(good.watches, [], 'manual recordings do not request speed or gear');
    for (const opts of [{priority:true},{file:false},{busy:true}])
        assert.deepStrictEqual((await exercise(opts)).mutations,[]);
    assert.deepStrictEqual((await exercise({unknown:true})).mutations.map(([name])=>name),['connect']);
    assert.match((await exercise({refuse:true})).result,/declined the file/);
    const moved = await exercise({leavePage:true});
    assert.match(moved.result,/Playback stopped/);
    assert.strictEqual(moved.mutations[moved.mutations.length-1][0],'disconnect');
    const automatic = await exercise({automatic:true,speed:640});
    assert.deepStrictEqual(automatic.watches,['de.bmw.infotainment.vehicle.Vehicle2']);
    assert.deepStrictEqual(automatic.playback,['submit','accepted']);
    assert.deepStrictEqual(automatic.mutations.map(([name])=>name),
        ['connect','playFile','sendButtonEvent','sendButtonEvent','disconnect']);
    for (const opts of [{speed:641},{speed:-1},{speed:NaN},{noSpeed:true},{staleSpeed:true}]) {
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

    // The factory chime needs neither a recording nor a media route.
    const bmw = await exercise({level:'bmw', file:false, carPlay:true});
    assert.deepStrictEqual(bmw.assets, []);
    assert.deepStrictEqual(bmw.proxies, []);
    assert.deepStrictEqual(bmw.mutations.map(([name])=>name), ['requestGong']);
    const request = bmw.mutations[0][1];
    assert(Number.isInteger(request.handle) && request.handle >= 0 && request.handle <= 255);
    assert.deepStrictEqual(request, {location:0,identifier:208,handle:request.handle,
        duration:'SINGLE',type:'POC',distance:0,angle:0});
    assert.match(bmw.result, /reported POC playback/);
    assert(bmw.calls.some(([name,iface])=>name === 'shutdown' && iface === GONG));
    assert.deepStrictEqual(bmw.watches, [GONG], 'direct manual cue only requires the gong service');
    for (const opts of [{cancelAtGong:true}, {gongUnavailable:true}]) {
        const blocked = await exercise({...opts,level:'bmw'});
        assert.deepStrictEqual(blocked.mutations, [],JSON.stringify(opts));
        assert.deepStrictEqual(blocked.playback, []);
    }
    const unconfirmed = await exercise({level:'bmw',otherGong:true});
    assert.match(unconfirmed.result,/not confirmed/);
    const declined = await exercise({level:'bmw',gongDeclined:true});
    assert.match(declined.result,/declined/);
    for (const attempt of [unconfirmed,declined])
        assert.deepStrictEqual(attempt.mutations.map(([name])=>name), ['requestGong']);

    // Manual file previews are pinned to the selected, prepared level.
    const level4 = {level:4,assetSha:'fixture-hash-4'};
    const clip = await exercise(level4);
    assert.deepStrictEqual(clip.assets, [[level4.assetSha,LEVEL4]]);
    assert.deepStrictEqual(clip.mutations[1].slice(0,2), ['playFile',{path:LEVEL4,languageCode:0}]);
    assert.deepStrictEqual((await exercise({level:4})).mutations,[]);
    assert.deepStrictEqual((await exercise({...level4,level:99})).mutations,[]);
    for (const level of [0,2,4,5,6]) {
        const test = await exercise({level,assetSha:'fixture-hash-'+level,carPlay:true,noSpeed:true});
        assert.deepStrictEqual(test.watches, [GONG]);
        assert.deepStrictEqual(test.playback, ['submit','accepted']);
        assert.deepStrictEqual(test.mutations.map(([name])=>name), ['requestGong']);
        assert.match(test.result,/CarPlay: BMW volume/);
        const recorded = await exercise({level,assetSha:'fixture-hash-'+level,noSpeed:true});
        assert.strictEqual(recorded.mutations[1][1].path, POC.replace('.wav','-'+level+'.wav'));
    }
    assert.deepStrictEqual((await exercise({...level4,carPlay:true,priority:true})).mutations,[]);
    const autoNative = await exercise({level:'bmw',automatic:true,noSpeed:true});
    assert.deepStrictEqual(autoNative.mutations, []);
    assert.match(autoNative.result, /Fresh low-speed reading required/);
    const autoCarPlay = await exercise({...level4,automatic:true,carPlay:true});
    assert.deepStrictEqual(autoCarPlay.mutations.map(([name])=>name), ['requestGong']);
    assert.strictEqual(autoCarPlay.mutations[0][1].type,'POC');
    assert.deepStrictEqual(autoCarPlay.playback, ['submit','accepted']);

    // Reject a replaced cache file even if its length matches the BMW clip.
    const realStat = fs.statSync, realRead = fs.readFileSync;
    try {
        fs.statSync = (...args) => args[0] === POC ? {isFile:()=>true,size:65492} : realStat(...args);
        fs.readFileSync = (...args) => args[0] === POC ? Buffer.alloc(65492) : realRead(...args);
        const invalid = await mini.preview({get signals() { throw new Error('Invalid asset reached audio setup'); }},()=>false);
        assert.match(invalid,/Verified BMW POC audio is unavailable/);
    } finally { fs.statSync = realStat; fs.readFileSync = realRead; }
    console.log('POC preview: manual cues without gear or speed, automatic speed checks, route protection and CarPlay passed.');
})().catch(err=>{console.error(err);process.exitCode=1;});
