'use strict';

// Run the real installed HUD/cluster renderer offline, replacing only its
// transport and the car's diagnostic replies. Exercise all supported builds.
const assert = require('assert');
const {EventEmitter} = require('events');
const fs = require('fs'), os = require('os'), path = require('path');
const src = path.resolve(__dirname, '../components/cluster-light-keeper-helper');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dpf-render-'));
process.on('exit', () => fs.rmSync(root, {recursive:true, force:true}));
for (const file of require(path.join(src, 'component.json')).files) {
    const dest = path.join(root, file.path);
    fs.mkdirSync(path.dirname(dest), {recursive:true});
    fs.copyFileSync(path.join(src, file.from || 'files/' + file.path), dest);
}
const {create} = require(path.join(root, 'cluster-cards'));
const reply = (did, raw) => Array.from(Buffer.from('62' + did + raw, 'hex'));
async function run(folder) {
    const api = require(path.resolve(folder, 'javascript/hud_overlay.js'));
    const cr = Object.assign(new EventEmitter(), {
        image: opts => opts, connect() {}, close() {}, drop() {}, set() {},
        pixels(ref, boxes, data) { assert(data.length); return true; }
    });
    let now = 100000, rpm, calls = 0;
    const cfg = {enabled:true, regen:true, dpf:false};
    const cards = create({settings:()=>cfg, clock:()=>now});
    const env = {live:true, cluster:true, hud:true, priority:false};
    cards.signals({watch(iface, id, fields) { rpm = fields.statusEngineSpeed2; }})
        .watch('de.bmw.infotainment.vehicle.CDS', '1', {statusEngineSpeed2() {}});
    const sample = {F150:'0F2670', '44BB':'04', '467E':'00000000', '44B8':'0123'};
    const diag = {available:true, async physical(ecu, sid, bytes) {
        calls++;
        const did = Buffer.from(bytes).toString('hex').toUpperCase();
        return reply(did, sample[did]);
    }};
    const hud = new api.HudOverlay({client:cr});
    clearInterval(hud.timer);
    const host = cards.attachRegen(hud, diag, api, ()=>env);
    const normal = [{kind:'value',label:'OIL',text:'81'}];
    const layers = hud.layers, cl = 'keeper-dpf-cluster', hu = 'keeper-dpf-hud';
    async function tick(ms, raw=3200) {
        now += ms;
        rpm({actualValueRPMEngineCrankshaft:raw});
        host.tick();
        await new Promise(resolve=>setImmediate(resolve));
        hud.panel(normal, true, false);
        hud.update({data:normal, speed:60});
        assert.strictEqual(hud.want.data, normal);
        assert.strictEqual(hud.panelItems, normal);
        assert(layers.speed);
    }
    function both(key) {
        assert.strictEqual(layers[cl].key, key);
        assert.strictEqual(layers[hu].key, key);
        assert.strictEqual(layers[cl].target, 'panel');
        assert.strictEqual(layers[hu].target, 'hud');
    }
    function ordinary() {
        assert(!layers[cl] && !layers[hu] && !layers['keeper-dpf-readings']);
        assert(layers.panel && layers.data);
    }
    await tick(0,0);
    ordinary();
    assert.strictEqual(calls,0);
    await tick(50);
    both('requested');
    assert(!layers.panel && !layers.data);
    sample['467E'] = '00000002';
    await tick(5000);
    both('active');
    await tick(6100);
    both('icon');
    assert(layers.panel && layers['keeper-dpf-readings']);
    hud.panel(normal, false, false);
    assert.strictEqual(layers[cl].target, 'map');
    env.priority = true;
    await tick(50);
    ordinary();
    env.priority = false;
    await tick(50);
    both('icon');
    hud.panel([{kind:'value',warn:true,label:'OIL',text:'123'}], true, false);
    ordinary();
    await tick(50);
    both('icon');
    sample['467E'] = '00000000';
    sample['44BB'] = '00';
    sample['44B8'] = '0124';
    await tick(5000);
    both('complete');
    await tick(6200);
    ordinary();
    sample['467E'] = '00000002';
    await tick(5000);
    both('active');
    now += 3000;
    hud._draw();
    ordinary();
    const before = calls;
    cfg.regen = false;
    await tick(5000);
    ordinary();
    assert.strictEqual(calls,before);
    console.log('Cluster and HUD playback passed:', path.basename(folder));
}
const dirs = process.argv.slice(2);
if (!dirs.length) for (const v of ['0.9.162','0.9.163','0.9.166','0.9.167','0.10.3','0.10.4','0.10.5','0.10.6','0.10.7','0.11.0']) {
    const folder = path.resolve(__dirname, '../work/robertn_waze_cluster@'+v);
    if (fs.existsSync(folder)) dirs.push(folder);
}
if (!dirs.length) console.log('SKIP: pass unpacked Cluster Functions release directories.');
(async () => { for (const dir of dirs) await run(dir); })().catch(err=>{ console.error(err); process.exitCode = 1; });
