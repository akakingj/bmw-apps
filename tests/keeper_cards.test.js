'use strict';
const assert = require('assert');
const cards = require('../components/cluster-light-keeper-helper/files/cluster-cards');
const tick = () => new Promise(resolve => setImmediate(resolve));
const H = 'keeperHealth', D = 'keeperDpf';
function nightOnly() {
    let now = 1800000000000, lease = now, failed = false;
    const calls = [];
    const c = cards.create({
        clock: () => now, settings: () => ({enabled:false, health:true, dpf:true}),
        readNight: () => { if (failed) throw Error('unreadable'); return lease; },
        ackNight: (...args) => { calls.push(args); if (args[2] === 'warning') throw Error('read only'); }
    });
    assert.strictEqual(c.night(),true);
    assert.strictEqual(c.layout(),null);
    assert.deepStrictEqual(c.pages(),[]);
    assert.strictEqual(c.widget(D,{},()=>true),null);
    c.nightFeedback('waiting');
    assert.deepStrictEqual(calls,[['cluster',lease,'waiting',now]]);
    now += 200; c.nightFeedback('waiting');
    assert.strictEqual(calls.length,1);
    now += 200; c.nightFeedback('map');
    assert.deepStrictEqual(calls[1],['cluster',lease,'map',now]);
    now += 100; lease = now; c.nightFeedback('warning');
    assert.deepStrictEqual(calls[2],['cluster',lease,'warning',now]);
    now += 700; failed = true; c.nightFeedback('map');
    assert.strictEqual(c.night(),false);
    now -= 500; failed = false; lease = 0; c.nightFeedback('quiet');
    assert.strictEqual(calls.length,3,'no feedback after loss or cancellation');
}
async function run() {
    nightOnly();
    let now = 0, shown = true, rpm, forwarded = 0, release, active;
    const diag = {available: true}, calls = [];
    const cfg = {enabled: true, health: true, dpf: true};
    const c = cards.create({
        clock: () => now, settings: () => cfg,
        health: (link, ok) => {
            assert.strictEqual(link, diag);
            assert.strictEqual(ok(), true);
            calls.push(H); active = ok;
            return new Promise(resolve => { release = resolve; });
        },
        dpf: () => { calls.push(D); return {sootG: 4.9, regen: 'FILTER HOT'}; }
    });
    const handle = c.signals({watch(iface, id, fields) { rpm = fields.statusEngineSpeed2; return 42; }});
    assert.strictEqual(handle.watch('de.bmw.infotainment.vehicle.CDS', '1',
        {statusEngineSpeed2() { forwarded++; }}), 42);
    const fire = (n = 3200) => rpm({actualValueRPMEngineCrankshaft: n});
    const frame = name => c.widget(name, diag, () => shown);
    const texts = view => {
        const labels = [];
        view.data.keeperDraw({fillRect() {}, roundRect() {}, textWidth() {return 80;}, text(s) {labels.push(s);}});
        return labels;
    };
    assert.deepStrictEqual(c.pages(), [H,D]);
    assert(texts(frame(H)).includes('Waiting for engine'));
    now = 1200;
    [0,640,65535].forEach(n => {fire(n); frame(H);});
    assert.strictEqual(forwarded, 3);
    assert.deepStrictEqual(calls, []);
    fire(); frame('media'); frame(D); now += 450; frame(H);
    assert.deepStrictEqual(calls, []); // quick BC taps
    now += 900; fire(); frame(H);
    assert.deepStrictEqual(calls, [H]);
    shown = false; assert.strictEqual(active(), false);
    assert.strictEqual(frame(H), null);
    shown = true; frame(D); now += 900; fire(); frame(D);
    assert.deepStrictEqual(calls, [H]); // serial transport
    release({main:{soc:99}}); await tick();
    frame(D); await tick();
    assert(texts(frame(D)).includes('4.9 g'));
    assert.deepStrictEqual(calls, [H,D]);
    now += 2600;
    assert(texts(frame(D)).includes('Waiting for engine'));
    fire(); frame(H); now += 900; frame(H);
    assert.deepStrictEqual(calls, [H,D]); // changing pages cannot defeat per-page throttle
    now += 10000; fire(); frame(H); release({main:{soc:84,amps:-7.1},aux:{amps:-0.001}});
    await tick();
    const s = texts(frame(H));
    for (const val of ['84%','Charging','7.10 A','0.00 A']) assert(s.includes(val));
    now += 12000; fire(); frame(H);
    assert.strictEqual(active(), true);
    assert.strictEqual(frame(null), null); // upstream alert
    assert.strictEqual(active(), false);
    release({main:{soc:55}}); await tick();
    cfg.enabled = false; now += 4000; fire();
    assert.deepStrictEqual(c.pages(), []);
    assert.strictEqual(c.layout(), null);
    assert.strictEqual(frame(H), null);
    assert.strictEqual(calls.length, 4);
    console.log('BC cards: RPM, cancellation, page isolation, timing and current sign passed');
}
run().catch(e => { console.error(e); process.exitCode = 1; });
