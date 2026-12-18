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
    waiting_confirmation: ['Waiting for a verified profile', 'Confirm green 2 and red 0 in Cluster Functions.', '#eeb66d'],
    unsupported: ['Camera profile changed', 'This version does not support the saved profile.', '#eeb66d'],
    settings_unreadable: ['Settings cannot be read', 'Settings will be checked again shortly.', '#eeb66d'],
    different_mapping: ['The learned colours differ', 'Check paused. Review the colours in Cluster Functions.', '#eeb66d'],
    error: ['Check interrupted', 'The check will run again automatically.', '#eeb66d'],
});

const GONG_PHASES = Object.freeze({
    ready: ['Gong request ready. Takes effect the next time Cluster Functions starts.', '#53d897'],
    unsupported: ['Gong unavailable on this version.', '#eeb66d'],
    retry: ['Gong: waiting for the next check.', '#eeb66d'],
    error: ['Gong check interrupted. Retrying shortly.', '#eeb66d'],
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
    if (d.phase === 'unsupported') {
        switch (d.reason) {
        case 'version': return ['Version not supported', T.amber, 'Check for a Cockpit Tools update in the Store.'];
        case 'missing': return ['Files missing', T.amber, 'Reinstall Cluster Functions from the Store.'];
        case 'permissions': return ['File access blocked', T.amber, 'Check the Cluster Functions installation.'];
        case 'backup': return ['Backup mismatch', T.amber, 'Reinstall the original Cluster Functions build.'];
        case 'files': return ['Files do not match', T.amber, 'Check for changes to the original app files.'];
        default: return ['Check required', T.amber, 'Update the Cockpit Tools background check.'];
        }
    }
    if (d.phase === 'error') return ['Check failed', T.amber, 'The background check will try again shortly.'];
    if (d.phase === 'retry') return ['Checking again', T.amber, 'Waiting for Cluster Functions to finish updating.'];
    if (status.phase === 'not_installed') return ['Not installed', T.amber, 'Install Cluster Functions from the Store.'];
    if (!cfg.enabled && (!d.phase || d.phase === 'off'))
        return ['Off', T.dim, 'Turn on to apply your display settings.'];
    if (cfg.enabled && d.phase === 'ready' && matches)
        return ['Ready', T.green, 'Restart Cluster Functions to load changes.'];
    return ['Waiting for the next check', T.amber, 'The check can take up to 40 seconds.'];
}

function statusPage(cv, s, level, setLevel, test, testing, message) {
    const view = Object.prototype.hasOwnProperty.call(PHASES, s.phase) ? PHASES[s.phase] : WAITING;
    const saved = s.phase === 'watching' && s.pinned;
    UI.panel(cv,346,0,609,520);
    cv.text('Gong volume',381,48,36,T.text);
    UI.speaker(cv,894,36,testing ? T.orange : T.dim);
    const selected = GONG_LEVELS.indexOf(level);
    GONG_LEVELS.forEach((value,i) => {
        const y=70+i*61, on=i===selected;
        if(on) UI.highlight(cv,346,y,608,61);
        else if(i!==selected+1) UI.rule(cv,358,y,582);
        cv.arc(399,y+31,11,13.4,0,360,on ? T.text : '#c1c4c6');
        if(on) cv.circle(399,y+31,7,T.orange);
        cv.text(levelName(value),436,y+42,33,T.text);
        if (i===0) cv.text('Vehicle setting',910,y+40,26,on ? T.text : T.dim,UI.RIGHT);
        else {
            for(let k=0;k<5;k++) {
                const h=7+k*5;
                cv.fillRect(786+26*k,y+44-h,21,h,k<i ? (on?T.orange:'#b3bac1') : '#141719');
            }
        }
        if(cv.own && !testing) cv.target(347,y,606,61,()=>setLevel(value),'GONG:'+value,1);
    });
    if (selected !== 5) UI.rule(cv,358,436,582);
    cv.quad([[390,463],[413,478],[390,493],[390,478]],testing ? T.dim : T.orange);
    cv.text(testing ? 'Playing test...' : 'Test gong',436,490,34,testing ? T.dim : T.text);
    if(cv.own && !testing) cv.target(347,437,606,82,test,'TEST',1);

    // The car and light here illustrate the configuration; no live signal feed.
    UI.intersection(cv,saved);
    UI.divider(cv,955,0,520);
    UI.fit(cv,view[0],995,56,39,573,T.text);
    if (saved) {
        cv.text('Profile B',996,105,29,T.dim);
        cv.fillRect(1120,82,1,25,T.line);
        cv.text('Green 2, red 0',1145,105,29,T.dim);
        const release = version(s.version, '');
        const count = Number.isInteger(s.restored) ? s.restored : 0;
        UI.fit(cv,'Cluster Functions ' + release + '   /   '+ count + (count===1?' restore':' restores'),996,146,26,419,T.dim);
    } else {
        UI.lines(cv,view[1],996,102,28,422,T.dim);
    }
    UI.rule(cv,984,402,585);
    const gong = Object.prototype.hasOwnProperty.call(GONG_PHASES, s.gong) ? GONG_PHASES[s.gong] : GONG_WAITING;
    const hint = s.gong !== 'ready' ? gong[0] : !s.mini ? 'Automatic POC unavailable. You can still test the gong.' :
        level === 'bmw' ? 'BMW controls volume. Sound settings > Volume settings > Gong' : 'Recorded POC. CarPlay uses BMW volume for tests and green lights.';
    UI.lines(cv, message || hint,996,448,27,565,message ? T.text : s.gong==='ready'? T.text : gong[1]);
}

const TIPS = [
    null, // Cluster display shows the installed version and the next step.
    'Adjust how gradually the map fades into the instrument cluster.',
    'Choose the weight and size of the speed digits on the map.',
    'Move the widget left or right from its usual position.',
    'Move the widget up or down from its usual position.',
    'With the engine running, press BC on the full map for battery readings.',
    'With the engine running, press BC on the full map for the particulate filter.'
];

function settingsPage(cv, cfg, status, cursor, focus, change) {
    const [label, colour, hint] = displayState(status, cfg);
    UI.panel(cv,346,0,609,520);
    FIELDS.forEach(([field,title,values,names],i)=>{
        const y=Math.round(i*520/FIELDS.length);
        const h=Math.round((i+1)*520/FIELDS.length)-y;
        const selected = cursor===i;
        if(selected) UI.highlight(cv,346,y,608,h);
        else if(i && cursor!==i-1) UI.rule(cv,358,y,582);
        if(values===SWITCH) UI.check(cv,396,y+37,cfg[field]);
        cv.text(title,values===SWITCH?435:379,y+49,34,T.text);
        if(values!==SWITCH) {
            cv.text(names[values.indexOf(cfg[field])],886,y+48,32,selected ? T.text : T.dim,UI.RIGHT);
            UI.arrow(cv,922,y+37,'right',selected ? T.orange : T.dim,9);
        }
        if(cv.own) cv.target(347,y,606,h,()=>focus(i),'FIELD:'+field,1);
    });
    const [field,title,values,names]=FIELDS[cursor];
    UI.divider(cv,955,0,520);
    cv.text(title,994,47,37,T.text);
    if (field === 'enabled') {
        UI.fit(cv, 'Cluster Functions ' + version(status.version, ''), 995, 87, 27, 575, T.dim);
        UI.fit(cv, hint, 995, 120, 27, 575, T.dim);
    } else UI.lines(cv,TIPS[cursor],995,87,27,575,T.dim);
    UI.cluster(cv,cfg,field);
    UI.segments(cv,988,353,580,80,names,values.indexOf(cfg[field]),
        i=>change(cursor,values[i]), i=>field+':'+values[i]);
    cv.text('Display status',994,490,28,T.dim);
    UI.fit(cv,label,1560,490,28,384,colour,UI.RIGHT);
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
        message = 'Requesting gong...';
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
    function invalidateView(layoutOnly = false) {
        cancelTest();
        // Switching between the GPU and iDrive's fallback canvas changes the
        // layout, not the page. Keep only the focused, read-only session.
        const keepMonitor = layoutOnly && page === 'power' && power.monitoring() && visible();
        if (power && !keepMonitor) power.invalidate();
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
    ui.onClick('BTN_BATTERIES', () => page === 'power' && power.batteries());
    const powerActions = {BTN_CHECK: 'check', BTN_CANCEL: 'cancel', BTN_POWER_DOWN: 'confirm'};
    for (const id of Object.keys(powerActions)) {
        ui.enabled(id, false);
        ui.onClick(id, () => {
            if (page === 'power' && visible()) return power.invoke(powerActions[id]);
        });
    }
    const controls = ['BTN_PREV', 'BTN_NEXT', 'BTN_CHANGE'];
    for (const id of ['BTN_VIEW', 'BTN_GONG', 'BTN_TEST', 'BTN_POWER', 'BTN_REAR', 'BTN_CABIN', 'BTN_STOP'].concat(controls, 'BTN_BATTERIES', Object.keys(powerActions))) ctx.hideButton(id);
    function resume() {
        if (page === 'rear' && visible()) rear.setActive(true);
        dirty = true;
    }
    ctx.onLayout(() => { barPage = ''; invalidateView(true); resume(); });
    ctx.app.on('shutdown', () => invalidateView());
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
        if (page === 'power') power.tick();
        if (!dirty && !(page === 'power' && power.countdownChanged())) return;
        dirty = false;
        const cv = ctx.canvas(1600, 520).clear(T.bg);
        const isRear = page === 'rear';
        const subpage = isRear && rear.section();
        const hasControls = isRear || page === 'display';
        const monitor = page === 'power' && power.monitoring();
        const barKey = page + ':' + subpage + ':' + cv.own + ':' + monitor;
        if (barPage !== barKey) {
            barPage = barKey;
            // Keep the fallback button set current even when the native
            // bar is hidden. The runtime defers those writes until handoff.
            for (const id of ['BTN_GONG', 'BTN_TEST']) ui.visible(id, page === 'status');
            for (const id of controls) ui.visible(id, hasControls);
            ui.visible('BTN_CABIN', !!subpage);
            ui.visible('BTN_STOP', subpage === 2);
            ui.visible('BTN_BATTERIES', page === 'power');
            for (const id of Object.keys(powerActions)) ui.visible(id, page === 'power' && !monitor);
            ui.text('BTN_VIEW', page === 'display' ? 'Green light' : 'Display settings');
            ui.text('BTN_POWER', page === 'power' ? 'Green light' : 'Vehicle power');
            ui.text('BTN_REAR', isRear ? 'Green light' : 'Rear control');
            ui.text('BTN_CHANGE', isRear ? 'Select' : 'Change');
            for (const id of controls) ui.enabled(id, hasControls);
            if (page !== 'power') for (const id of Object.keys(powerActions)) ui.enabled(id, false);
        }
        ui.enabled('BTN_GONG', page === 'status' && !testing);
        ui.enabled('BTN_TEST', page === 'status' && !testing);
        if (!subpage && !monitor) UI.menu(cv, page, selectPage);
        if (isRear) rear.render(cv);
        else if (page === 'power') power.render(cv);
        else if (page === 'display') settingsPage(cv, cfg, status, cursor, focus, change);
        else statusPage(cv, status, level, setLevel, testGong, testing, message);
        return ui.image('MAIN_GFX', cv);
    });
}});
