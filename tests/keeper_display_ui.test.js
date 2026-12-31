'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {Recorder, play} = require('../kit/runtime/record');
const {Canvas} = require('../kit/runtime/canvas');
const app = '../apps/cluster_light_keeper/';
const source = fs.readFileSync(require.resolve(app + 'main.js'), 'utf8');
const declared = require(app + 'app.json').screens[0].buttons.map(b => b[0]);
const defaults = {enabled: false, feather: 40, speed: 'standard', x: 0, y: 0, health: true, dpf: true, regen: true};

// Run both the kit-owned canvas and the native iDrive bar against the same app.
function screen(own, saved, savedLevel) {
    const shown = {};
    let tick, time = 5000, frame;
    const buttons = {}, texts = [], writes = [], levels = [], enabled = {}, tests = [], restarts = [];
    const status = {phase: 'watching', pinned: true, version: '0.9.163', restored: 2,
        gong: 'ready', greenInstance:'a'.repeat(24), mini: true, clips: { 6:'verified' }, display: {phase: 'off', config: defaults}};
    const ctx = {
        focus: true, app: {on() {}},
        settings: {
            get: key => key === 'keeperExtras' ? saved : key === 'gongMode' ? savedLevel : undefined,
            set(key, cfg) {
                if (key === 'gongMode') return levels.push(cfg);
                assert.strictEqual(key, 'keeperExtras');
                writes.push(JSON.parse(JSON.stringify(cfg)));
            },
        },
        ui: {
            text() {}, isVisible: () => true, hasFocus: () => ctx.focus, onVisible() {}, onFocus(fn) { ctx.notify = fn; },
            onClick(id, fn) { assert(declared.includes(id)); buttons[id] = fn; },
            visible(id, value) { shown[id] = value; },
            enabled(id, value) { enabled[id] = value; },
            image(id, cv) { frame = cv; },
        },
        loop(id, fps, fn) { tick = fn; }, onLayout() {}, hideButton() {}, onTouch() {},
        canvas(w, h) {
            const cv = new Recorder(w, h);
            cv.own = own;
            texts.length = 0;
            cv.text = function (label, x, y, size, color, options) {
                texts.push(label);
                return Recorder.prototype.text.apply(this, arguments);
            };
            return cv;
        },
    };
    const imports = {
        ...require('./keeper_home_fixture'),
        fs: {statSync: () => ({size: 250}), readFileSync: () => JSON.stringify(status)},
        './kit/mgu': {run: app => app.start(ctx)},
        './interface': require(app + 'interface'),
        './green-restart': {available:require(app+'green-restart').available,restart(_, read, active) {
            assert.strictEqual(read().version, status.version);
            restarts.push(active);
            return Promise.resolve('Cluster Functions restarted. BMW POC loaded.');
        }},
        './mini-preview': {preview(ctx, cancelled) {
            assert.strictEqual(arguments.length, 2);
            tests.push({cancelled});
            return Promise.resolve('Requested');
        }},
    };
    vm.runInNewContext(source, {require: name => imports[name], Date: {now: () => time}});
    tick();
    return {
        status, ctx, writes, levels, enabled, tests, shown, restarts,
        get frame() { return frame; },
        shows: str => texts.some(line => line.includes(str)),
        refresh() { time += 1100; tick(); },
        press(key) {
            const trigger = own ? frame.targets.find(t => t.key === key).run : buttons[key];
            trigger();
            tick();
        },
        preview(name) {
            if (!process.argv[2]) return;
            const canvas = new Canvas(frame.w, frame.h);
            play(frame.words(), canvas);
            fs.writeFileSync(path.join(process.argv[2], name + '.png'), canvas.png());
        },
    };
}

// Exercise the real kit placement, rotary dispatch and touch path. The preview
// also includes the heading and focus overlay (the car supplies its own icons).
const {Display, HMI} = require('../kit/runtime/display');
const spec = require(app + 'app.json');
const routed = screen(true);
for (const own of [false, true]) {
    const d = Object.assign(Object.create(Display.prototype), {
        gpu:{ready:true,screen:HMI.screen,place(){}}, spec, screen:spec.screens[0],
        settings:{get(){}}, log:{info(){},error(e){throw e;}}, recorders:new Map(),
        own:()=>own, ownable:()=>own, buttons:()=>[], layoutHandlers:[],
        _grab(){}, _hmiBar(){}, _repaint(){}, theme:require('../kit/runtime/themes').theme,
        pageTargets:routed.frame.targets
    });
    d._place();
    const p = d.place;
    const assertInside = rect => {
        assert(rect.y >= d.headH() && rect.y+rect.h <= p.h-d.barH(), 'chrome overlaps a control');
        assert(rect.x >= HMI.left && rect.x+rect.w <= p.w, 'control outside the page');
    };
    for (const t of d.pageTargets) assertInside(d._rectOf({tgt:t}));
    if (!own) continue;
    const knob = (n,press=0) => d._ccu({frontRotaryEncoderOperation:n,
        frontRotaryEncoderPushButton:press, frontRotaryEncoderDeflection:0});
    routed.ctx.display=d;
    routed.refresh();
    assert.strictEqual(d.focusKey,'tgt:HOME:monitor');
    assert.strictEqual(d.pageTargets.length,6);
    knob(0);
    knob(1);
    assert.strictEqual(d.focusKey,'tgt:HOME:layout');
    knob(1,1);
    routed.refresh();
    assert(routed.shows('Map edge blend'));
    d.pageTargets = routed.frame.targets;
    const rect = d._rectOf(d._ring().find(row=>row.k==='tgt:enabled:true'));
    assertInside(rect);
    for(const phase of [1,3]) d._touch(phase,(rect.x+rect.w/2-p.ox)/p.scale,(rect.y+rect.h/2-p.oy)/p.scale);
    assert.strictEqual(routed.writes[0].enabled,true);
    routed.refresh();
    d._drawChrome(new Recorder(1600,520));
    if(process.argv[2]) {
        const canvas = new Canvas(p.w,p.h).clear('#090909');
        const page = new Canvas(1600,520);
        play(routed.frame.words(),page);
        canvas.drawImage(page.d,page.w,page.h,p.ox,p.oy,page.w*p.scale,page.h*p.scale);
        // The GPU uses clipped clears only for transparent system cutouts.
        // Software playback ignores clip, so leave those two areas black.
        canvas.clear = () => canvas;
        play(d.chromeRec.words(),canvas);
        fs.writeFileSync(path.join(process.argv[2],'keeper-1920.png'),canvas.png());
    }
}

const pending = screen(true);
pending.press('HOME:layout');
pending.press('CL:2');
Object.assign(pending.status,{phase:'waiting_confirmation',pinned:false,gong:'unsupported'});
pending.refresh();
assert(!pending.shows('Profile protected') && pending.shows('Gong unavailable'));
assert(!pending.enabled.BTN_CHANGE && !pending.frame.targets.some(t=>t.key==='RESTART_CLUSTER_FUNCTIONS'));
pending.preview('keeper-waiting');

const ui = screen(true);
assert(!ui.shows('Night Panel') && !ui.shown.BTN_NIGHT);
ui.preview('home-driver');
ui.press('HOME:layout');
ui.press('CL:2');
assert(ui.shows('Profile protected') && ui.shows('BMW gong') && ui.shows('Green 2, red 0'));
ui.preview('keeper-status');
ui.status.greenEvent={result:'pending'};
ui.refresh();
assert(ui.shows('In Park') && ui.shows('Restart Cluster Functions') && !ui.shows('BMW gong ready'));
assert(ui.enabled.BTN_CHANGE && ui.frame.targets.some(t=>t.key==='RESTART_CLUSTER_FUNCTIONS'));
delete ui.status.greenInstance;
ui.refresh();
assert(ui.shows('Let iDrive sleep') && !ui.enabled.BTN_CHANGE);
ui.status.greenInstance='a'.repeat(24);
ui.status.greenEvent={result:'loaded'};
ui.refresh();
assert(ui.shows('POC loaded') && ui.shows('Restart Cluster Functions'));
ui.status.greenEvent={result:'requested'};
ui.refresh();
assert(ui.shows('POC requested') && !ui.shows('playback confirmed'));
ui.status.greenEvent={result:'playing'};
ui.refresh();
assert(ui.shows('BMW confirmed POC'));
ui.status.alertsOff=true;
ui.refresh();
assert(ui.shows('enable Green') && !ui.shows('BMW gong ready'));
assert(ui.enabled.BTN_CHANGE && ui.frame.targets.some(t=>t.key==='RESTART_CLUSTER_FUNCTIONS'));
ui.status.alertsOff=false;
ui.refresh();
assert(ui.shows('Test gong') && !ui.shows('Park'));
assert(!declared.includes('BTN_GONG') && !ui.shows('dB'));
assert(!ui.frame.targets.some(t => t.key.startsWith('GONG:')));
const recovery = screen(true);
recovery.press('HOME:layout');
recovery.press('CL:2');
recovery.press('RESTART_CLUSTER_FUNCTIONS');
assert(recovery.restarts.length===1 && recovery.restarts[0]() && !recovery.enabled.BTN_TEST);
recovery.press('CL:0');
assert(!recovery.restarts[0]());
ui.press('CL:0');
ui.press('enabled:false');
assert.strictEqual(ui.writes.length, 0, 'opening settings does not enable display changes');
ui.press('enabled:true');
assert.deepStrictEqual(ui.writes[0], Object.assign({}, defaults, {enabled: true}));
ui.status.display = {phase: 'ready', config: ui.writes[0]};
ui.refresh();
assert(ui.shows('Ready') && ui.shows('Restart Cluster Functions'));
ui.preview('keeper-display');
ui.press('FIELD:feather');
ui.press('feather:96');
ui.preview('keeper-blend');
assert(ui.shows('Waiting'), 'a previous ready status is not acknowledgement of this change');
['speed:bold', 'x:-24', 'y:16', 'health:false', 'dpf:false'].forEach(key => {
    if(key==='health:false')ui.press('CL:1');
    ui.press('FIELD:' + key.split(':')[0]);
    ui.press(key);
    ui.preview('keeper-'+key.split(':')[0]);
});
assert.deepStrictEqual(ui.writes[6], {enabled: true, feather: 96, speed: 'bold', x: -24, y: 16, health: false, dpf: false, regen: true});
ui.press('CL:3');
assert(ui.shows('DPF alerts') && ui.shows('Regeneration active') && ui.shows('HUD'));
ui.preview('keeper-regen');
ui.status.version = '0.11.0';
ui.status.display = {phase:'unsupported', reason:'version'};
ui.refresh();
assert(ui.shows('Cluster Functions 0.11.0') && ui.shows('Version not supported') && ui.shows('Store'));
assert.strictEqual(ui.writes.length, 7);
ui.status.display = {phase:'ready', config:ui.writes[6]};
ui.refresh();
assert(ui.shows('Ready') && ui.shows('HUD') && !ui.shows('Version not supported'));
ui.status.display = {phase:'ready',config:ui.writes[6],adapted:true,layout:false,alerts:false};
ui.refresh();
assert(ui.shows('Stock layout, no alerts'));
ui.status.display = {phase:'ready',config:ui.writes[6]};
ui.press('regen:false');
assert(!ui.shows('Regeneration active'));
assert.deepStrictEqual(ui.writes[7], Object.assign({}, ui.writes[6], {regen:false}));
ui.press('CL:0');
ui.status.display.phase = 'unsupported';
ui.status.version = '0.9.999';
for (const [reason, label] of [['version', 'not supported'], ['files', 'Files do not match'],
    ['missing', 'Files missing'], ['backup', 'Backup mismatch'], ['verify','Verifying release'], ['interface','Display changed'], ['offline','Verification failed'], ['permissions', 'File access blocked'],
    [undefined, 'Check required']]) {
    ui.status.display.reason = reason;
    ui.refresh();
    assert(ui.shows(label) && ui.shows('Cluster Functions 0.9.999'));
    assert(!ui.shows('Ready') && !ui.shows('restart') && !ui.shows('Restart'));
    if (reason === 'version') ui.preview('keeper-unsupported');
}
ui.press('enabled:false');
assert.strictEqual(ui.writes[8].enabled, false);
assert.strictEqual(ui.writes[8].regen, false);

const existing = screen(false, {enabled:true, dpf:false});
existing.press('BTN_VIEW');
existing.press('BTN_PREV');
assert(existing.shows('Regeneration active'), 'old preferences default alerts on even with the DPF page off');
existing.press('BTN_CHANGE');
assert.deepStrictEqual(existing.writes[0], Object.assign({}, defaults, {enabled:true, dpf:false, regen:false}));
ui.press('CL:2');
assert(ui.shows('BMW gong'));
ui.press('TEST');
assert.deepStrictEqual(ui.levels, []);
ui.ctx.notify('MAIN',false);
ui.ctx.notify('MAIN',true);
assert(ui.tests[0].cancelled());

const native = screen(false, {enabled: 'true', x: 300, feather: 999, speed: 'huge'});
const parked = screen(false, defaults, 0);
parked.press('BTN_NEXT');
parked.press('BTN_CHANGE');
parked.press('BTN_VIEW');
parked.press('BTN_TEST');
parked.press('BTN_TEST');
assert.strictEqual(parked.tests.length,1);
assert.deepStrictEqual(parked.levels,[]);
assert.strictEqual(parked.enabled.BTN_TEST, false);
assert.strictEqual(native.enabled.BTN_CHANGE,true);
assert(!native.shown.BTN_TEST && !native.shown.BTN_NIGHT);
native.press('BTN_NEXT');
native.press('BTN_CHANGE');
native.press('BTN_VIEW');
assert(native.shown.BTN_TEST && !native.shown.BTN_CHECK && native.shown.BTN_CHANGE);
native.press('BTN_CHANGE');
native.press('BTN_CHANGE');
assert.strictEqual(native.restarts.length,1);
native.press('BTN_VIEW');
assert(!native.shown.BTN_TEST && native.shown.BTN_CHANGE);
native.press('BTN_NEXT');
native.press('BTN_CHANGE');
assert.deepStrictEqual(native.writes[0], Object.assign({}, defaults, {feather: 64}));
native.press('BTN_PREV');
native.status.version = '0.9.167';
native.status.display = {phase:'unsupported', reason:'files'};
native.refresh();
assert(native.shows('Cluster Functions 0.9.167') && native.shows('Files do not match'));
native.ctx.focus = false;
native.press('BTN_CHANGE');
assert.strictEqual(native.writes.length, 1, 'ignored a press after losing focus');
console.log('Keeper display: status, opt-in, helper acknowledgement, touch and native bar passed.');
