'use strict';

const fs = require('fs');
const mgu = require('./kit/mgu');
const audio = require('./mini-preview');

const STATUS = '/var/opt/mgu-cluster-light-keeper/status.json';
const WAITING = ['Waiting for the first check', 'The background check starts on the next full iDrive boot.', '#eeb66d'];
const PHASES = Object.freeze({
    watching: ['Profile protected', 'The saved camera profile will be restored if an update resets it.', '#53d897'],
    not_installed: ['Cluster Functions is not installed', 'Install Cluster Functions from its original Store source.', '#eeb66d'],
    waiting_install: ['Waiting for Cluster Functions', 'The installed app files are not ready for a check.', '#eeb66d'],
    waiting_confirmation: ['Waiting for a verified profile', 'This keeper needs the green 2, red 0 profile to be set and confirmed first.', '#eeb66d'],
    unsupported: ['Profile has changed upstream', 'This version does not advertise the expected camera profile.', '#eeb66d'],
    settings_unreadable: ['Settings cannot be read', 'The helper will retry when the settings file can be read.', '#eeb66d'],
    different_mapping: ['The learned colours differ', 'The helper paused because the camera reported a different mapping.', '#eeb66d'],
    error: ['The background check hit a problem', 'The helper will retry on its next check.', '#eeb66d'],
});

const GONG_PHASES = Object.freeze({
    ready: ['Gong request ready. Takes effect the next time Cluster Functions starts.', '#53d897'],
    unsupported: ['Gong: this build or its audio interface was not recognized.', '#eeb66d'],
    retry: ['Gong: waiting to recheck the installed build.', '#eeb66d'],
    error: ['Gong: the check could not finish. The helper will retry.', '#eeb66d'],
});
const GONG_WAITING = ['Gong: waiting for the background check.', '#adbaca'];

function readStatus() {
    try {
        if (fs.statSync(STATUS).size > 4096) return {};
        return JSON.parse(fs.readFileSync(STATUS, 'utf8')) || {};
    } catch (_) { return {}; }
}

const SAFE_VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}([+-][A-Za-z0-9.-]{1,20})?$/;
function version(value, fallback) {
    return typeof value === 'string' && SAFE_VERSION.test(value) ? value : fallback;
}

const G = require('./kit/gauges');
const T = { accent: '#2379b8', text: '#f2f6fa', dim: '#adbaca', green: '#53d897', amber: '#eeb66d' };
const BOLD = {font: 'bold'};
const DEFAULTS = { enabled: false, feather: 40, speed: 'standard', x: 0, y: 0, health: true, dpf: true };
const SWITCH = [false, true];
const GONG_LEVELS = ['bmw', 0, 2, 4, 5, 6];
function levelName(n) { return n === 'bmw' ? 'BMW' : n === 0 ? 'Original' : '+' + n + ' dB'; }
const FIELDS = [
    ['enabled', 'Cluster display', SWITCH, ['Off', 'On']],
    ['feather', 'Map edge blend', [40, 64, 96, 128], ['40 px', '64 px', '96 px', '128 px']],
    ['speed', 'Speed digits', ['standard', 'bold', 'compact'], ['Standard', 'Bold', 'Compact']],
    ['x', 'Widget position', [-24, 0, 24], ['Left 24', 'Centre', 'Right 24']],
    ['y', 'Widget height', [-16, 0, 16], ['Up 16', 'Centre', 'Down 16']],
    ['health', 'Battery page', SWITCH, ['Off', 'On']],
    ['dpf', 'DPF page', SWITCH, ['Off', 'On']],
];

function preferences(raw) {
    const cfg = Object.assign({}, DEFAULTS);
    for (const [field, , values] of FIELDS) {
        if (raw && values.includes(raw[field])) cfg[field] = raw[field];
    }
    return cfg;
}

function displayState(status, cfg) {
    const d = status.display || {};
    const matches = d.config && FIELDS.every(([field]) => d.config[field] === cfg[field]);
    if (d.phase === 'unsupported') return ['This Cluster Functions version is not supported.', T.amber];
    if (d.phase === 'error') return ['Check failed. Keeper will try again.', T.amber];
    if (d.phase === 'retry') return ['Waiting to recheck Cluster Functions.', T.amber];
    if (!cfg.enabled && (!d.phase || d.phase === 'off')) return ['Off', T.dim];
    if (cfg.enabled && d.phase === 'ready' && matches) return ['Ready', T.green];
    return ['Waiting for the next check', T.amber];
}

function statusPage(cv, s, state, switchView, level, setLevel, test, testing, message) {
    const view = Object.prototype.hasOwnProperty.call(PHASES, s.phase) ? PHASES[s.phase] : WAITING;
    cv.roundRect(44, 18, 1512, 376, 14, '#1a222b');
    cv.fillRect(44, 42, 5, 328, view[2]);
    cv.text(view[0], 82, 77, 43, view[2], BOLD);
    cv.text(view[1], 82, 119, 26, T.text);
    cv.fillRect(82, 146, 1436, 1, '#3c4753');
    cv.text('Camera profile', 82, 187, 24, T.dim);
    cv.text(s.pinned ? 'B  |  Green 2, red 0' : 'Not saved', 82, 231, 35, T.text);
    cv.text('Cluster Functions', 662, 187, 24, T.dim);
    cv.text(version(s.version, 'Unknown'), 662, 231, 35, T.text);
    cv.text('Restores', 1320, 187, 24, T.dim);
    cv.text(Number.isInteger(s.restored) ? String(s.restored) : '0', 1320, 231, 35, T.text);
    const gong = Object.prototype.hasOwnProperty.call(GONG_PHASES, s.gong) ? GONG_PHASES[s.gong] : GONG_WAITING;
    const hint = s.gong !== 'ready' ? gong[0] : !s.mini ? 'Automatic POC unavailable. Test in Park.' :
        level === 'bmw' ? 'BMW controls the volume. Test in Park.' : 'Recorded POC. Green lights use BMW when CarPlay audio is active.';
    cv.text('Green-light gong', 82, 285, 27, T.text, BOLD);
    cv.text(message || hint, 360, 285, 24, message ? T.text : gong[1]);
    GONG_LEVELS.forEach((value, i) => {
        const x = 82 + 189 * i, selected = value === level;
        cv.roundRect(x, 305, 178, 62, 10, selected ? T.accent : '#263442');
        cv.text(levelName(value), x + 89, 346, 26, selected ? '#ffffff' : '#c1d0df', {align:'center', font:'bold'});
        if (cv.own && !testing) cv.target(x, 305, 178, 62, () => setLevel(value), 'GONG:' + value);
    });
    if (cv.own) G.button(cv, T, 1236, 305, 282, 62, testing ? 'Testing...' : 'Test gong', test,
        {key:'TEST', primary:true, busy:testing});
    else cv.text(testing ? 'Testing...' : 'Test gong in bar', 1518, 346, 25, T.dim, {align:'right'});
    cv.text('Cluster display', 82, 466, 30, T.text, BOLD);
    cv.text(state[0], 354, 466, 27, state[1]);
    if (cv.own) {
        G.button(cv, T, 1150, 422, 406, 66, 'Display settings', switchView, {key: 'DISPLAY', primary: true});
    } else {
        cv.text('Switch view for settings', 1518, 466, 25, T.dim, {align: 'right'});
    }
}

function settingsPage(cv, cfg, state, cursor, change, switchView) {
    function row(index, x, y, width, offset) {
        const [field, title, values, names] = FIELDS[index];
        const focused = !cv.own && index === cursor;
        if (focused) cv.fillRect(x - 15, y + 5, 4, 50, T.green);
        cv.text(title, x, y + 40, index ? 27 : 33, focused ? T.green : T.text, BOLD);
        const gap = 9, w = (width - offset + gap) / values.length - gap;
        values.forEach((value, i) => {
            const bx = x + offset + i * (w + gap);
            const selected = value === cfg[field];
            cv.roundRect(bx, y, w, 60, 10, selected ? T.accent : '#263442');
            cv.text(names[i], bx + w / 2, y + 39, 24, selected ? '#ffffff' : '#c1d0df', {align: 'center', font: 'bold'});
            if (cv.own) cv.target(bx, y, w, 60, () => change(index, value), field + ':' + value);
        });
    }

    row(0, 64, 22, 532, 276);
    cv.text(state[0], 631, 61, 24, state[1]);
    G.button(cv, T, 1272, 22, 264, 60, 'Back to status', switchView, {key: 'STATUS'});
    cv.roundRect(44, 105, 1512, 276, 14, '#1a222b');
    cv.fillRect(799, 126, 2, 234, '#3c4753');
    for (let i = 1; i < FIELDS.length; ++i) {
        row(i, i % 2 ? 72 : 832, 127 + Math.floor((i - 1) / 2) * 86, 696, 221);
    }
    cv.text('Allow up to 40 seconds for changes. After switching on or off, restart Cluster Functions.', 64, 433, 25, T.text);
    cv.text('With the engine running, press BC on the full-screen map to cycle through the extra pages.', 64, 481, 25, T.dim);
}

mgu.run({start(ctx) {
    const ui = ctx.ui;
    const visible = () => ui.isVisible('MAIN') && ui.hasFocus('MAIN');
    let cfg = preferences(ctx.settings.get('keeperExtras'));
    let level = ctx.settings.get('gongMode');
    if (!GONG_LEVELS.includes(level)) level = 'bmw';
    let testing = false, generation = 0, message = '', until = 0;
    let settings = false, cursor = 0, dirty = true, status = {}, key = '', lastRead = 0;
    function setLevel(value) {
        if (settings || testing || !visible() || level === value) return;
        level = value;
        ctx.settings.set('gongMode', value);
        message = '';
        dirty = true;
    }
    async function testGong() {
        if (settings || testing || !visible()) return;
        testing = true;
        dirty = true;
        message = 'Checking Park and speed...';
        const ticket = ++generation;
        const cancelled = () => generation !== ticket || settings || !visible();
        try {
            const clips = readStatus().clips || {};
            const reply = await audio.preview(ctx, cancelled, undefined, undefined, {level, assetSha:clips[level]});
            message = cancelled() ? '' : reply;
        } catch (_) {
            message = cancelled() ? '' : 'Test unavailable. Check that the Keeper helper is installed.';
        } finally {
            until = Date.now() + 6000;
            testing = false;
            dirty = true;
        }
    }
    function cancelTest() { ++generation; message = ''; dirty = true; }
    function switchView() {
        if (!visible()) return;
        cancelTest();
        settings = !settings;
        cursor = 0;
        dirty = true;
    }
    function change(index, value) {
        if (!settings || !visible()) return;
        const field = FIELDS[index][0];
        if (value === cfg[field]) return;
        cfg = Object.assign({}, cfg, { [field]: value });
        ctx.settings.set('keeperExtras', cfg);
        dirty = true;
    }

    // The HMI bar remains usable without the kit's touch and controller routing.
    function move(step) {
        if (!settings || !visible()) return;
        cursor = (cursor + step + FIELDS.length) % FIELDS.length;
        dirty = true;
    }
    ui.onClick('BTN_VIEW', switchView);
    ui.onClick('BTN_GONG', () => setLevel(GONG_LEVELS[(GONG_LEVELS.indexOf(level) + 1) % GONG_LEVELS.length]));
    ui.onClick('BTN_TEST', testGong);
    ui.onClick('BTN_PREV', () => move(-1));
    ui.onClick('BTN_NEXT', () => move(1));
    ui.onClick('BTN_CHANGE', () => {
        const [field, , values] = FIELDS[cursor];
        change(cursor, values[(values.indexOf(cfg[field]) + 1) % values.length]);
    });
    const controls = ['BTN_PREV', 'BTN_NEXT', 'BTN_CHANGE'];
    for (const id of ['BTN_VIEW', 'BTN_GONG', 'BTN_TEST'].concat(controls)) ctx.hideButton(id);
    ctx.onLayout(() => { dirty = true; });
    ui.onVisible((name, on) => {
        if (name === 'MAIN' && on) { dirty = true; lastRead = 0; }
        if (name === 'MAIN' && !on) cancelTest();
    });
    ui.onFocus((name, on) => { if (name === 'MAIN' && !on) cancelTest(); });
    ctx.loop('MAIN', 4, () => {
        if (Date.now() - lastRead >= 1000) {
            lastRead = Date.now();
            status = readStatus();
            const next = JSON.stringify(status);
            if (key !== next) { key = next; dirty = true; }
        }
        if (message && !testing && Date.now() >= until) { message = ''; dirty = true; }
        if (!dirty) return;
        dirty = false;
        for (const id of controls) ui.enabled(id, settings);
        ui.enabled('BTN_GONG', !settings && !testing);
        ui.enabled('BTN_TEST', !settings && !testing);
        const cv = ctx.canvas(1600, 520).clear('#10151b');
        const state = displayState(status, cfg);
        if (settings) settingsPage(cv, cfg, state, cursor, change, switchView);
        else statusPage(cv, status, state, switchView, level, setLevel, testGong, testing, message);
        return ui.image('MAIN_GFX', cv);
    });
}});
