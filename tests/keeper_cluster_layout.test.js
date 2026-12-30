'use strict';

// Offline integration test. Unpack Cluster Functions under work as below or
// pass one or more paths to the releases' javascript/full_map.js files.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { createRequire } = require('module');
const { EventEmitter } = require('events');
const { transform } = require('../components/cluster-light-keeper-helper/files/cluster-layout');

class Renderer extends EventEmitter {
    constructor(texts) {
        super();
        this.ready = true;
        this.texts = texts;
        this.layers = new Map();
        this.hosts = [];
        this.seq = 0;
    }
    set(ref, values) { Object.assign(this.layers.get(ref), values); }
    connect() {}
    close() {}
    unhost() {}
    host(target, spec) { assert.strictEqual(target, 'panel'); this.hosts.push(spec); }
    cutout(target, rect) { assert.strictEqual(target, 'panel'); this.window = rect; }
    image(spec) { this.layers.set(++this.seq, spec); return this.seq; }
    asset(spec) { return this.image(spec); }
    bind() {}
    animate() {}
    effect(spec) { return this.image(spec); }
    font(spec) { return this.image(spec); }
    text(spec) { return this.image(spec); }
    setText(ref, text) { this.layers.get(ref).text = text; }
    uniform() {}
    pixels() { return true; }
    drop(ref) {
        for (const layer of this.layers.values()) assert.notStrictEqual(layer.font, ref, 'dropped a font still in use');
        assert(this.layers.delete(ref), 'unknown layer');
    }
}

// Run the donor's actual button handler and widget dispatch with no car,
// transport or diagnostic session. Check the real pixel buffer, not just
// the settings flags or the list of registered page names.
function checkBc(file, version, m, fallback) {
    const patch = require('../components/cluster-light-keeper-helper/files/cluster-patch');
    const app = fallback || patch.build('app.js',fs.readFileSync(path.join(path.dirname(file),'app.js')),version).toString();
    const cfg = {enabled:true,health:true,dpf:true,feather:128,speed:'compact',x:-24,y:16};
    const keeperExtras = require('../components/cluster-light-keeper-helper/files/cluster-cards').create({
        settings:()=>cfg,readNight:()=>0
    });
    const cr = new Renderer(true), map = new m.FullMap({cr});
    const full = {map, page:'power', bcAt:0};
    const noop = ()=>{}, off = ()=>false;
    let now = 1000;
    const context = {
        full, keeperExtras, FULL_ITEMS:[['power','fullPower']], fullItemOn:()=>true,
        Date:{now:()=>now}, BC_MS:220, log:{info:noop}, settings:{get:k=>k==='clusterFull'},
        more:{left:off}, call:{watch:noop,busy:off}, ctl:{clusterOn:()=>true,renderStatus:{state:'showing'},hideGuidance:off},
        dest:{watch:noop,now:noop}, bcWatch:noop, tvSlot:noop, fuelWatch:noop,
        car:{data:()=>({speed:12})}, G:{isNum:Number.isFinite}, powerKw:noop, fullAlert:noop,
        keeperQuiet:off, camShows:off, diag:null, kind:()=> 'ice', hv:{installed:off},
        mLook:off, t:s=>s, mView:off, callsYield:()=>true, fullSpeed:()=>12, mLogoShows:noop, assist:{state:noop}, mSetupOn:off, shapeOf:()=>({}), sketchShown:()=>({}),
        fullWidget:()=>({key:'empty',data:{}}), edgeOf:noop, peakNote:noop
    };
    context.more.checkControl = off;
    const block = pattern => { const match=app.match(pattern); assert(match, String(pattern)); return match[0]; };
    const press = new Function(...Object.keys(context),[
        block(/    const fullPages = .*?;/),
        block(/    const fullOn = \(\) => \{[\s\S]*?\n    \};/),
        block(/    function bcPress\(from\) \{[\s\S]*?\n    \}/),
        block(/    function toFull\(\) \{[\s\S]*?\n    \}/),
        'return bcPress;'
    ].join('\n'))(...Object.values(context));
    const frames = [];
    for (const page of ['keeperHealth','keeperDpf','none']) {
        now += 500;
        press('stalk');
        assert.strictEqual(full.page,page);
        assert.strictEqual(cr.hosts.length,1);
        if (page === 'none') { assert(!map.layers.widget); break; }
        assert.strictEqual(map.want.page,page);
        if (typeof map._reveal === 'function') {
            if (page === 'keeperHealth') {
                assert.strictEqual(cr.layers.get(map.layers.widget.ref).visible,false);
                cr.emit('target','panel','shown');
            }
            assert(map.shown && cr.layers.get(map.layers.widget.ref).visible !== false);
        }
        assert.strictEqual(typeof map.want.widget.keeperDraw,'function');
        const pixels = Buffer.from(map.layers.widget.px);
        assert(pixels.some(v=>v));
        frames.push(pixels);
    }
    assert(!frames[0].equals(frames[1]),'battery and DPF must draw different cards');
    map.close();
    console.log('BC: battery, DPF, map only passed:',version);
}

function run(file) {
    const source = fs.readFileSync(file, 'utf8');
    const tag = require(path.resolve(path.dirname(file),'../package.json')).version;
    const patcher = require('../components/cluster-light-keeper-helper/files/cluster-patch');
    const files = {};
    for (const n of ['app.js','full_map.js','hud_overlay.js'])
        files[n]=patcher.hash(fs.readFileSync(path.join(path.dirname(file),n)));
    const version=patcher.resolveVersion(tag,files);
    assert(version, 'Unverified display set: '+tag);
    const releases = require('../components/cluster-light-keeper-helper/files/cluster-releases.json');
    assert.strictEqual(createHash('sha256').update(source).digest('hex'), releases[version]['full_map.js']);
    const patched = require('../components/cluster-light-keeper-helper/files/cluster-patch')
        .build('full_map.js',Buffer.from(source),version).toString();
    assert.throws(() => transform(patched));
    assert.throws(() => transform(source.replace('glowCells(from, extra', 'changed(')));
    const mod = { exports: {} };
    new Function('module', 'require', patched)(mod, createRequire(file));
    const m = mod.exports, stock = require(file);
    if (m.TITLE_RECT) checkBc(file,version,m);
    if (version === '0.15.6') {
        // Styling and HUD API drift: render the real BC cards with stock styling.
        const patch = require('../components/cluster-light-keeper-helper/files/cluster-patch');
        const files = {}, hashes = {};
        for (const n of Object.keys(releases[version])) {
            const raw = fs.readFileSync(path.join(path.dirname(file),n),'utf8');
            files[n] = Buffer.from(raw.replace('let digitWidth = null;', 'let digitWidth=null;')
                .replace('_layer(name, rect, draw, key, where)', '_layer(name,rect,draw,key,where)'));
            hashes[n] = patch.hash(files[n]);
        }
        const basic = patch.adapt(files,hashes);
        assert(!basic.layout && !basic.alerts);
        const other = {exports:{}};
        new Function('module','require',basic['full_map.js'].toString())(other,createRequire(file));
        checkBc(file, 'stock fallback', other.exports, basic['app.js'].toString());
    }
    const cr = new Renderer(true), fm = new m.FullMap({ cr, log:{info(){},warn(){}} });
    const layer = (name) => cr.layers.get(fm.layers[name].ref);
    const state = { unit: 'km/h', speed: 139.8, page: 'media', widgetKey: 'same',
        widget: { media: { title: 'Example' }, power: { torqueMax: 600, torque: 120, powerMax: 200, power: 40 } },
        song: { elapsed: 10, total: 60 } };
    const update = (keeperLayout, extra) => fm.update(Object.assign({}, state, extra, { keeperLayout }));
    const lastHost = () => cr.hosts[cr.hosts.length - 1];
    update();
    const stockHost = lastHost(), stockFont = layer('speednum').font;
    assert.strictEqual(stockHost.feather, 40);
    assert.deepStrictEqual(cr.layers.get(stockFont), stock.speedFonts().fill);
    assert.strictEqual(layer('speednum').text, '140');
    const stockShade = Buffer.from(fm.layers.speedshade.px);
    if (m.TITLE_RECT) {
        const media = {page:'media',widget:{media:{title:'A long scrolling media title '.repeat(5)}},widgetKey:'scroll'};
        for (const x of [-24,24,0]) {
            update({x, y:16, speed:'compact'},Object.assign({m:x===24, cuts:{limit:true,edrive:false}},media));
            assert.strictEqual(layer('title').x,m.TITLE_RECT.x+x);
            assert.strictEqual(layer('title').y,m.TITLE_RECT.y+16);
            assert(!m.keepOutOf(layer('title')));
            assert.strictEqual(layer('speednum').text,'140');
        }
        update({}, {page:'none'});
        assert(!fm.layers.title && !fm.titleRef);
        update();
    }
    if (version === '0.10.4' || version === '0.10.5' || m.TITLE_RECT) {
        // The 0.10.4 signs switch now includes eDRIVE. Reuse the same
        // renderer to catch a stale mask when the switch changes mid-drive.
        for (const signs of [true, false, true]) {
            update({feather:128, speed:'compact', x:-24, y:16}, {signs, cuts:signs});
            assert.deepStrictEqual(fm.geom.shape, stock.mapGeom(signs).shape);
            assert.strictEqual(lastHost().feather, 128);
            assert.strictEqual(layer('widget').x, stock.WIDGET_RECT.x - 24);
            assert.strictEqual(layer('widget').y, stock.WIDGET_RECT.y + 16);
            assert(!m.keepOutOf(layer('widget')));
        }
        update();
        assert.deepStrictEqual(lastHost(), stockHost);
    }
    // Exercise the real compositing code and its cache, including interrupted
    // night mode. The normal speed and assistance layers must remain usable.
    cr.hostLayers = cr.hostHide = true;
    const night = {keeperNight:true,assist:{wheel:true},oil:91, coolant:88, soc:50};
    update({},night);
    assert.strictEqual(lastHost().hide,true);
    assert.strictEqual(lastHost().shown,false);
    assert(!fm.keeperMapHidden, 'a command is not a confirmation');
    cr.emit('host','map',{into:'panel',shown:1});
    assert(!fm.keeperMapHidden);
    cr.emit('host','map',{into:'panel',shown:0});
    assert.strictEqual(fm.keeperMapHidden,true);
    cr.emit('host','hud',{into:'',shown:1});
    assert.strictEqual(fm.keeperMapHidden,true);
    assert.strictEqual(layer('speednum').text,'140');
    assert(fm.layers.assist && fm.layers.cover);
    for (const id of ['widget','timeline','wshade','tbar','corner','soc']) assert(!fm.layers[id],id);
    const count = cr.hosts.length;
    update({},Object.assign({},night,{speed:85,page:'power'}));
    assert.strictEqual(cr.hosts.length,count);
    assert.strictEqual(layer('speednum').text,'85');
    assert(!fm.layers.pbar0);
    update({},Object.assign({},night,{cam:true}));
    assert.strictEqual(fm.hosted,'cam');
    assert(!fm.keeperMapHidden);
    assert(!lastHost().hide);
    update({},night);
    update({},Object.assign({},night,{checkControl:true}));
    assert.deepStrictEqual(lastHost(),stockHost);
    assert.deepStrictEqual(cr.window,stock.CCM_WINDOW);
    update({},night);
    update({},Object.assign({},night,{alert:{title:'Low tyre pressure',severity:'red'}}));
    assert.deepStrictEqual(lastHost(),stockHost);
    assert(fm.layers.widget);
    update({},night);
    cr.hostHide=false;
    cr.emit('ready');
    assert.deepStrictEqual(lastHost(),stockHost,'no hide capability on reconnect');
    cr.hostHide=true;
    update({},night);
    cr.emit('host','map',{into:'panel',shown:0});
    cr.emit('disconnected');
    assert(!fm.keeperMapHidden);
    cr.emit('ready');
    cr.emit('refused','host');
    update({},night);
    assert(fm.keeperHideRefused);
    assert.deepStrictEqual(lastHost(),stockHost,'resume normal host after refusal');
    assert.strictEqual(layer('speednum').text,'140');
    const refusedCount = cr.hosts.length;
    update({},night);
    assert.strictEqual(cr.hosts.length,refusedCount,'no retry loop');
    update();
    assert(!fm.keeperHideRefused);
    update({},night);
    assert.strictEqual(lastHost().hide,true);
    update();
    assert.deepStrictEqual(lastHost(),stockHost);
    assert(fm.layers.widget && fm.layers.timeline && fm.layers.wshade);
    const hostsBeforeMovement = cr.hosts.length;
    for (const [page, parts] of [['media', ['widget', 'timeline', 'tbar']], ['power', ['widget', 'pvals', 'pbar0', 'pbar1']]]) {
        update({}, { page });
        const base = parts.map(layer);
        const shade = layer('wshade');
        const baseGlow = fm.layers.wshade.key;
        for (const [x, y] of [[-24, -16], [24, 16], [-24, 16], [24, -16], [0, 0]]) {
            update({ x, y }, { page, checkControl: true });
            assert.deepStrictEqual(cr.window, stock.CCM_WINDOW);
            assert.deepStrictEqual(layer('wshade'), shade);
            assert.strictEqual(fm.layers.wshade.key === baseGlow, x === 0 && y === 0);
            parts.forEach((name, i) => {
                const b = base[i], t = layer(name);
                assert.deepStrictEqual(t, Object.assign({}, b, { x: b.x + x, y: b.y + y }));
                assert(!m.keepOutOf(t), name + ' overlaps the gear window');
                assert(t.x >= 0 && t.y >= 0 && t.x + t.w <= m.W && t.y + t.h <= m.H);
            });
        }
    }
    assert.strictEqual(cr.hosts.length, hostsBeforeMovement, 'widget movement must not rehost the map');
    const edge = (width) => {
        update({ feather: width });
        assert.deepStrictEqual(lastHost(), Object.assign({}, stockHost, { feather: width }));
        return m.mapFade(960, m.MAP_HOST.y + 32);
    };
    assert(edge(40) > edge(64) && edge(64) > edge(96) && edge(96) > edge(128));
    update({ feather: 128 }, { cam: true });
    assert.strictEqual(lastHost().feather, 40);
    assert(!fm.layers.widget && !fm.layers.wshade && !fm.layers.timeline);
    update({ feather: 128 });
    assert.strictEqual(lastHost().feather, 128);
    const advances = [];
    for (const speed of ['bold', 'compact']) {
        update({ speed });
        assert(!cr.layers.has(stockFont));
        assert.strictEqual(layer('speednum').text, '140');
        assert(!fm.layers.speedshade.px.equals(stockShade));
        const font = layer('speednum').font;
        const atlas = cr.layers.get(font);
        const advance = Number(atlas.glyphs.split(' ')[0].split(',').pop());
        assert(advance > 40 && advance * 3 + 4 <= 152);
        advances.push(advance);
        update({ speed }, { speed: NaN, unit: 'mph' });
        assert.strictEqual(layer('speednum').font, font, 'unnecessary atlas rebuild');
        assert.strictEqual(layer('speednum').text, '--');
        assert.strictEqual(fm.layers.speedbase.key, 'mph');
    }
    assert(advances[0] > advances[1]);
    update({ x: -500, y: '16', speed: 'toString', feather: -5 });
    assert.deepStrictEqual(lastHost(), stockHost);
    assert.deepStrictEqual(cr.layers.get(layer('speednum').font), stock.speedFonts().fill);
    assert.deepStrictEqual([layer('widget').x, layer('widget').y], [stock.WIDGET_RECT.x, stock.WIDGET_RECT.y]);
    update({ speed: 'bold' }, { unit: null });
    assert(!fm.layers.speednum && !fm.layers.speed && !fm.layers.speedbase);
    fm.close();

    // Test the fallback for a renderer without text support with actual Kit pixels.
    function pixels(api, speed) {
        const f = new api.FullMap({ cr: new Renderer(false) });
        f.update({ speed: 129, unit: 'km/h', page: 'none', keeperLayout: { speed } });
        const px = f.layers.speed.px;
        f.close();
        return px;
    }
    const original = pixels(stock);
    assert(pixels(m, 'standard').equals(original));
    const bold = pixels(m, 'bold'), compact = pixels(m, 'compact');
    assert(!bold.equals(compact) && !bold.equals(original));
    for (let y = 0; y < m.SPEED_RECT.h; ++y) {
        const end = (y + 1) * m.SPEED_RECT.w * 4, start = end - (m.SPEED_RECT.w - 160) * 4;
        for (const buf of [bold, compact]) assert(buf.slice(start, end).equals(original.slice(start, end)), 'unit changed');
    }
    console.log('Keeper layout passed:', file);
}

const explicit = process.argv.slice(2);
const files = explicit.length ? explicit.map((f) => path.resolve(f)) : Object.keys(require('../components/cluster-light-keeper-helper/files/cluster-releases.json'))
    .map((v) => path.resolve(__dirname, '../work/robertn_waze_cluster@' + v + '/javascript/full_map.js')).filter(fs.existsSync);
assert.throws(() => transform('unrecognised'));
if (!files.length) console.log('SKIP rendering: supply supported Cluster Functions full_map.js files');
files.forEach(run);
