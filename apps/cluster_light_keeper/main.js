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

const UI = require('./interface');
const { T } = UI;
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
    if (d.phase === 'unsupported') return ['Version not supported', T.amber];
    if (d.phase === 'error') return ['Check failed. Keeper will try again.', T.amber];
    if (d.phase === 'retry') return ['Waiting to recheck Cluster Functions.', T.amber];
    if (!cfg.enabled && (!d.phase || d.phase === 'off')) return ['Off', T.dim];
    if (cfg.enabled && d.phase === 'ready' && matches) return ['Ready', T.green];
    return ['Waiting for the next check', T.amber];
}

function statusPage(cv, s, level, setLevel, test, testing, message) {
    const view = Object.prototype.hasOwnProperty.call(PHASES, s.phase) ? PHASES[s.phase] : WAITING;
    const protectedProfile = s.phase === 'watching' && s.pinned;
    UI.signal(cv, protectedProfile);
    cv.text(view[0], 406, 79, cv.textWidth(view[0], 45) > 654 ? 38 : 45, T.text);
    if (protectedProfile) {
        cv.text('Profile B', 408, 139, 32, T.dim);
        cv.fillRect(550, 114, 1, 28, T.line);
        cv.text('Green 2, red 0', 579, 139, 32, T.text);
        const count = Number.isInteger(s.restored) ? s.restored : 0;
        cv.text('Cluster Functions ' + version(s.version, '') + '   /   ' + count +
            (count === 1 ? ' restore' : ' restores'), 408, 198, 29, T.dim);
    } else {
        UI.lines(cv, view[1], 408, 140, 30, 648, T.amber);
    }
    cv.fillRect(404, 245, 1148, 1, T.line);
    cv.text('Gong volume', 406, 298, 35, T.text);
    const gong = Object.prototype.hasOwnProperty.call(GONG_PHASES, s.gong) ? GONG_PHASES[s.gong] : GONG_WAITING;
    const hint = s.gong !== 'ready' ? gong[0] : !s.mini ? 'Automatic POC unavailable. Test in Park.' :
        level === 'bmw' ? 'BMW controls the volume. Test in Park.' : 'Recorded POC. CarPlay uses the BMW gong during playback.';
    UI.lines(cv, message || hint, 408, 340, 27, 1128, message ? T.text : gong[1]);
    UI.segments(cv, 406, 400, 820, 88, GONG_LEVELS.map(levelName), GONG_LEVELS.indexOf(level),
        testing ? null : i => setLevel(GONG_LEVELS[i]), i => 'GONG:' + GONG_LEVELS[i]);
    if (cv.own) UI.action(cv, 1252, 300, testing ? 'Testing...' : 'Test gong', 'TEST', testing ? null : test);
    else cv.text('Test gong in bar', 1402, 455, 30, T.dim, UI.MID);
}

const TIPS = [
    'Restart Cluster Functions after switching the display on or off. Allow up to 40 seconds.',
    'A wider blend softens the transition between the map and the instrument cluster.',
    'Choose how the speed appears on the full-screen map.',
    'Move the widget left or right from the centre of its usual position.',
    'Move the widget up or down from its usual height.',
    'With the engine running, press BC on the full-screen map to view the battery page.',
    'With the engine running, press BC on the full-screen map to view the DPF page.'
];

function settingsPage(cv, cfg, state, cursor, focus, change) {
    FIELDS.forEach(([field, title, values, names], i) => {
        const y = 8 + i*72;
        if (cursor === i) UI.highlight(cv, 374, y, 543, 72);
        else if (i > 0 && cursor !== i-1) cv.fillRect(394, y, 500, 1, T.line);
        cv.text(title, 406, y+47, 31, T.text);
        cv.text(names[values.indexOf(cfg[field])], 876, y+47, 31, cursor === i ? T.text : T.dim, UI.RIGHT);
        if (cv.own) cv.target(374, y, 543, 72, () => focus(i), 'FIELD:' + field, 2);
    });
    const [field, title, values, names] = FIELDS[cursor];
    cv.text(title, 974, 80, 44, T.text);
    UI.lines(cv, TIPS[cursor], 976, 142, 30, 566, T.dim);
    UI.segments(cv, 976, 264, 574, 84, names, values.indexOf(cfg[field]),
        i => change(cursor, values[i]), i => field + ':' + values[i]);
    cv.fillRect(976, 396, 574, 1, T.line);
    cv.text('Display status', 976, 439, 27, T.dim);
    cv.text(state[0], 976, 482, 29, state[1]);
}

mgu.run({start(ctx) {
    const ui = ctx.ui;
    const visible = () => ui.isVisible('MAIN') && ui.hasFocus('MAIN');
    let cfg = preferences(ctx.settings.get('keeperExtras'));
    let level = ctx.settings.get('gongMode');
    if (!GONG_LEVELS.includes(level)) level = 'bmw';
    let testing = false, generation = 0, message = '', until = 0;
    let page = 'status', barPage = '', power = null, rear = null;
    let cursor = 0, dirty = true, status = {}, key = '', lastRead = 0;
    function setLevel(value) {
        if (page !== 'status' || testing || !visible() || level === value) return;
        level = value;
        ctx.settings.set('gongMode', value);
        message = '';
        dirty = true;
    }
    async function testGong() {
        if (page !== 'status' || testing || !visible()) return;
        testing = true;
        dirty = true;
        message = 'Checking Park and speed...';
        const ticket = ++generation;
        const cancelled = () => generation !== ticket || page !== 'status' || !visible();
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
    function selectPage(next) {
        if (!visible() || page === next) return;
        cancelTest();
        if (page === 'power') power.invalidate();
        if (page === 'rear') rear.reset();
        if (next === 'rear' && !rear) {
            rear = require('./rear-page').createRearPage(ctx,
                () => page === 'rear' && visible(), () => { dirty = true; });
        }
        if (next === 'power' && !power) {
            power = require('./power-page').createPowerPage(ctx,
                () => page === 'power' && visible(), () => { dirty = true; });
        }
        page = next;
        if (page === 'rear') rear.setActive(true);
        cursor = 0;
        lastRead = 0;
        dirty = true;
    }
    function switchView() { selectPage(page === 'display' ? 'status' : 'display'); }
    function switchPower() { selectPage(page === 'power' ? 'status' : 'power'); }
    function invalidateView() {
        cancelTest();
        if (power) power.invalidate();
        if (rear) rear.setActive(false);
    }
    function change(index, value) {
        if (page !== 'display' || cursor !== index || !visible()) return;
        const field = FIELDS[index][0];
        if (value === cfg[field]) return;
        cfg = Object.assign({}, cfg, { [field]: value });
        ctx.settings.set('keeperExtras', cfg);
        dirty = true;
    }

    // The HMI bar remains usable without the kit's touch and controller routing.
    function focus(index) {
        if (page !== 'display' || !visible()) return;
        cursor = index;
        dirty = true;
    }
    function move(step) {
        if (page === 'rear') return rear.native(step < 0 ? 'prev' : 'next');
        if (page !== 'display' || !visible()) return;
        focus((cursor + step + FIELDS.length) % FIELDS.length);
    }
    ui.onClick('BTN_VIEW', switchView);
    ui.onClick('BTN_POWER', switchPower);
    ui.onClick('BTN_REAR', () => selectPage(page === 'rear' ? 'status' : 'rear'));
    ui.onClick('BTN_CABIN', () => page === 'rear' && rear.native('back'));
    ui.onClick('BTN_STOP', () => page === 'rear' && rear.native('stop'));
    ctx.onTouch((phase,x,y) => page === 'rear' && rear.onTouch(phase,x,y));
    ui.onClick('BTN_GONG', () => setLevel(GONG_LEVELS[(GONG_LEVELS.indexOf(level) + 1) % GONG_LEVELS.length]));
    ui.onClick('BTN_TEST', testGong);
    ui.onClick('BTN_PREV', () => move(-1));
    ui.onClick('BTN_NEXT', () => move(1));
    ui.onClick('BTN_CHANGE', () => {
        if (page === 'rear') return rear.native('change');
        const [field, , values] = FIELDS[cursor];
        change(cursor, values[(values.indexOf(cfg[field]) + 1) % values.length]);
    });
    const powerActions = {BTN_CHECK: 'check', BTN_CANCEL: 'cancel', BTN_POWER_DOWN: 'confirm'};
    for (const id of Object.keys(powerActions)) {
        ui.enabled(id, false);
        ui.onClick(id, () => {
            if (page === 'power' && visible()) return power.invoke(powerActions[id]);
        });
    }
    const controls = ['BTN_PREV', 'BTN_NEXT', 'BTN_CHANGE'];
    for (const id of ['BTN_VIEW', 'BTN_GONG', 'BTN_TEST', 'BTN_POWER', 'BTN_REAR', 'BTN_CABIN', 'BTN_STOP'].concat(controls, Object.keys(powerActions))) ctx.hideButton(id);
    function resume() {
        if (page === 'rear' && visible()) rear.setActive(true);
        dirty = true;
    }
    ctx.onLayout(() => { barPage = ''; invalidateView(); resume(); });
    ctx.app.on('shutdown', invalidateView);
    ui.onVisible((name, on) => {
        if (name !== 'MAIN') return;
        if (!on) invalidateView();
        else { resume(); lastRead = 0; }
    });
    ui.onFocus((name, on) => {
        if (name !== 'MAIN') return;
        if (!on) invalidateView();
        else resume();
    });
    ctx.loop('MAIN', 4, () => {
        if (page !== 'power' && page !== 'rear' && Date.now() - lastRead >= 1000) {
            lastRead = Date.now();
            status = readStatus();
            const next = JSON.stringify(status);
            if (key !== next) { key = next; dirty = true; }
        }
        if (message && !testing && Date.now() >= until) { message = ''; dirty = true; }
        if (!dirty && !(page === 'power' && power.countdownChanged())) return;
        dirty = false;
        const cv = ctx.canvas(1600, 520).clear(T.bg);
        const isRear = page === 'rear';
        const subpage = isRear && rear.section();
        const hasControls = isRear || page === 'display';
        const barKey = page + ':' + subpage + ':' + cv.own;
        if (barPage !== barKey) {
            barPage = barKey;
            if (!cv.own) {
                for (const id of ['BTN_GONG', 'BTN_TEST']) ui.visible(id, page === 'status');
                for (const id of controls) ui.visible(id, hasControls);
                ui.visible('BTN_CABIN', !!subpage);
                ui.visible('BTN_STOP', subpage === 2);
                for (const id of Object.keys(powerActions)) ui.visible(id, page === 'power');
            }
            ui.text('BTN_VIEW', page === 'display' ? 'Green light' : 'Display settings');
            ui.text('BTN_POWER', page === 'power' ? 'Green light' : 'Vehicle power');
            ui.text('BTN_REAR', isRear ? 'Green light' : 'Rear control');
            ui.text('BTN_CHANGE', isRear ? 'Select' : 'Change');
            for (const id of controls) ui.enabled(id, hasControls);
            if (page !== 'power') for (const id of Object.keys(powerActions)) ui.enabled(id, false);
        }
        ui.enabled('BTN_GONG', page === 'status' && !testing);
        ui.enabled('BTN_TEST', page === 'status' && !testing);
        if (!subpage) UI.menu(cv, page, selectPage);
        if (isRear) rear.render(cv);
        else if (page === 'power') power.render(cv);
        else if (page === 'display') settingsPage(cv, cfg, displayState(status, cfg), cursor, focus, change);
        else statusPage(cv, status, level, setLevel, testGong, testing, message);
        return ui.image('MAIN_GFX', cv);
    });
}});
