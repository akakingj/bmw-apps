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
const defaults = {enabled: false, feather: 40, speed: 'standard', x: 0, y: 0, health: true, dpf: true};

// Run both the kit-owned canvas and the native iDrive bar against the same app.
function screen(own, saved, savedLevel) {
    let tick, time = 5000, frame;
    const buttons = {}, texts = [], writes = [], levels = [], enabled = {};
    const status = {phase: 'watching', pinned: true, version: '0.9.163', restored: 2,
        gong: 'ready', mini: true, display: {phase: 'off', config: defaults}};
    const ctx = {
        focus: true,
        settings: {
            get: key => key === 'keeperExtras' ? saved : key === 'pocLevel' ? savedLevel : undefined,
            set(key, cfg) {
                if (key === 'pocLevel') return levels.push(cfg);
                assert.strictEqual(key, 'keeperExtras');
                writes.push(JSON.parse(JSON.stringify(cfg)));
            },
        },
        ui: {
            isVisible: () => true, hasFocus: () => ctx.focus, onVisible() {},
            onClick(id, fn) { assert(declared.includes(id)); buttons[id] = fn; },
            enabled(id, value) { enabled[id] = value; },
            image(id, cv) { frame = cv; },
        },
        loop(id, fps, fn) { tick = fn; }, onLayout() {}, hideButton() {},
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
        fs: {statSync: () => ({size: 250}), readFileSync: () => JSON.stringify(status)},
        './kit/mgu': {run: app => app.start(ctx)},
        './kit/gauges': require('../kit/runtime/gauges'),
    };
    vm.runInNewContext(source, {require: name => imports[name], Date: {now: () => time}});
    tick();
    return {
        status, ctx, writes, levels, enabled,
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

const ui = screen(true);
assert(ui.shows('Profile protected') && ui.shows('POC selected') && ui.shows('Green 2, red 0'));
ui.preview('keeper-status');
assert(ui.shows('GONG: +4 DB'));
for (let i = 0; i < 4; i++) ui.press('GONG');
assert.deepStrictEqual(ui.levels, [5, 0, 2, 4]);
ui.press('DISPLAY');
ui.press('enabled:false');
assert.strictEqual(ui.writes.length, 0, 'opening settings does not enable display changes');
ui.press('enabled:true');
assert.deepStrictEqual(ui.writes[0], Object.assign({}, defaults, {enabled: true}));
ui.status.display = {phase: 'ready', config: ui.writes[0]};
ui.refresh();
assert(ui.shows('Ready'));
ui.preview('keeper-display');
ui.press('feather:96');
assert(ui.shows('Waiting'), 'a previous ready status is not acknowledgement of this change');
['speed:bold', 'x:-24', 'y:16', 'health:false', 'dpf:false'].forEach(key => ui.press(key));
assert.deepStrictEqual(ui.writes[6], {enabled: true, feather: 96, speed: 'bold', x: -24, y: 16, health: false, dpf: false});
ui.status.display.phase = 'unsupported';
ui.refresh();
assert(ui.shows('not supported'));
ui.press('enabled:false');
assert.strictEqual(ui.writes[7].enabled, false);
ui.press('STATUS');
assert(ui.shows('POC selected'));

const native = screen(false, {enabled: 'true', x: 300, feather: 999, speed: 'huge'});
assert(screen(false, defaults, 0).shows('Gong: Original'));
native.press('BTN_GONG');
assert(native.shows('Gong: +5 dB'));
assert.strictEqual(native.enabled.BTN_CHANGE, false);
native.press('BTN_VIEW');
native.press('BTN_GONG');
assert.deepStrictEqual(native.levels, [5]);
native.press('BTN_NEXT');
native.press('BTN_CHANGE');
assert.deepStrictEqual(native.writes[0], Object.assign({}, defaults, {feather: 64}));
native.press('BTN_PREV');
native.ctx.focus = false;
native.press('BTN_CHANGE');
assert.strictEqual(native.writes.length, 1, 'ignored a press after losing focus');
console.log('Keeper display: status, opt-in, helper acknowledgement, touch and native bar passed.');
