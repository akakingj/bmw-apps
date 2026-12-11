'use strict';

const assert = require('assert');
const mini = require('../apps/cluster_light_keeper/mini-preview');

async function exercise(opts) {
    const calls = [];
    const music = {sinkID:22,sourceID:11,mainConnectionID:8,connectionState:'CS_CONNECTED'};
    const overlay = {sinkID:22,sourceID:12,mainConnectionID:9,connectionState:'CS_CONNECTED'};
    const unknown = Object.assign({}, overlay, {sourceID:13});
    const available = {availability:'A_AVAILABLE'};
    let rows = opts.busy ? [music,overlay] : [music];
    let gear;
    const sig = {
        async watch(i, one, cb) {
            if (cb.statusCarSpeed2) cb.statusCarSpeed2({speedVehicleCentreOfGravity:opts.speed || 0});
            if (cb.DataPowerTrain2) {
                gear = cb.DataPowerTrain2;
                gear({statusGearSelectionDrive:opts.park === false ? 'D' : 'P'});
            }
            return {shutdown() { calls.push(['shutdown',i]); }};
        },
        async proxy(i, instance) { return {i,instance}; },
        async call(p, method, args) {
            calls.push([method,args,p.instance]);
            const ok = {amError:'E_OK'};
            switch (method) {
            case 'getListMainSources': return Object.assign(ok,{listMainSources:[
                {name:'FmDABCombined',sourceID:11,availability:available},
                {name:'OAPGenericOverlay',sourceID:12,availability:available}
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
                assert.deepStrictEqual(args,{path:'/mnt/dataro1/ent/mgu-ent-audio-SignalSoundFiles/BMW/BMW_HOERZONE__WAV_48kHz/BMW_POC.wav',languageCode:0});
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
    const result = await mini.preview({signals:sig},()=>false,()=>opts.file !== false,()=>Promise.resolve());
    assert.ok(rows.includes(music),'Existing music connection stays present');
    return {result, mutations:calls.filter(([name])=>['connect','playFile','sendButtonEvent','disconnect'].includes(name))};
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
    console.log('POC overlay preview: 8 simulated cases passed.');
})().catch(err=>{console.error(err);process.exitCode=1;});
