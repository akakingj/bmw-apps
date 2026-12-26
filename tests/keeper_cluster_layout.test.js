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
    connect() {}
    close() {}
    unhost() {}
    host(target, spec) { assert.strictEqual(target, 'panel'); this.hosts.push(spec); }
    cutout(target, rect) { assert.strictEqual(target, 'panel'); this.window = rect; }
    image(spec) { this.layers.set(++this.seq, spec); return this.seq; }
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

function run(file) {
    const source = fs.readFileSync(file, 'utf8');
    assert([
        '053c8678e6d6e6dc3741b3174db38221ed2eb1322c69b281aed336e73adec782',
        '5829597c7594524cfd98265b79d28001de01d37ac5a1eab953fcedff20b095c2',
        '6f7cfd984f2e6de0b37b030a721e35eb93a2c037a3aaf797c86bfd753b173d29',
        '67fd93ab981b80bbf2413d4532dd55124379ac4310a858d4c5f4b43101182515',
        '71005f3770b148f4477e6eac41ff8f20619a26d5da49fc0dd7834f93d249ba24'
    ].includes(createHash('sha256').update(source).digest('hex')));
    const version = require(path.resolve(path.dirname(file),'../package.json')).version;
    const patched = require('../components/cluster-light-keeper-helper/files/cluster-patch')
        .build('full_map.js',Buffer.from(source),version).toString();
    assert.throws(() => transform(patched));
    assert.throws(() => transform(source.replace('glowCells(from, extra)', 'changed()')));
    const mod = { exports: {} };
    new Function('module', 'require', patched)(mod, createRequire(file));
    const m = mod.exports, stock = require(file);
    const cr = new Renderer(true), fm = new m.FullMap({ cr });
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
    if (['0.10.4','0.10.5','0.10.6','0.10.7','0.11.0'].includes(version)) {
        // The 0.10.4 signs switch now includes eDRIVE. Reuse the same
        // renderer to catch a stale mask when the switch changes mid-drive.
        for (const signs of [true, false, true]) {
            update({feather:128, speed:'compact', x:-24, y:16}, {signs});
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
const files = explicit.length ? explicit.map((f) => path.resolve(f)) : ['0.9.162', '0.9.163', '0.9.166', '0.9.167', '0.10.3', '0.10.4', '0.10.5', '0.10.6', '0.10.7', '0.11.0']
    .map((v) => path.resolve(__dirname, '../work/robertn_waze_cluster@' + v + '/javascript/full_map.js')).filter(fs.existsSync);
assert.throws(() => transform('unrecognised'));
if (!files.length) console.log('SKIP rendering: supply supported Cluster Functions full_map.js files');
files.forEach(run);
