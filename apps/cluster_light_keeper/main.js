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
const g12 = require('./g12');
const { T } = UI;
const DEFAULTS = { enabled: false, feather: 40, speed: 'standard', x: 0, y: 0, health: true, dpf: true, regen: true };
const SWITCH = [false, true];
const FIELDS = [
    ['enabled', 'Cluster display', SWITCH, ['Off', 'On']],
    ['feather', 'Map edge blend', [40, 64, 96, 128], ['40 px', '64 px', '96 px', '128 px']],
    ['speed', 'Speed digits', ['standard', 'bold', 'compact'], ['Standard', 'Bold', 'Compact']],
    ['x', 'Widget position', [-24, 0, 24], ['Left 24', 'Centre', 'Right 24']],
    ['y', 'Widget height', [-16, 0, 16], ['Up 16', 'Centre', 'Down 16']],
    ['health', 'Battery page', SWITCH, ['Off', 'On']],
    ['dpf', 'DPF page', SWITCH, ['Off', 'On']],
    ['regen', 'DPF alerts', SWITCH, ['Off', 'On']],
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
        case 'verify': return ['Verifying release', T.dim, 'Keep the Store online. Allow about 5 minutes.'];
        case 'offline': return ['Verification failed', T.amber, 'Go online. Switch off, wait for Off, then on.'];
        case 'interface': return ['Display changed', T.amber, 'This build needs a THE 7 update.'];
        case 'version': return ['Version not supported', T.amber, 'Check the Store for updates to THE 7.'];
        case 'missing': return ['Files missing', T.amber, 'Reinstall Cluster Functions from the Store.'];
        case 'permissions': return ['File access blocked', T.amber, 'Check the Cluster Functions installation.'];
        case 'backup': return ['Backup mismatch', T.amber, 'Reinstall the original Cluster Functions build.'];
        case 'files': return ['Files do not match', T.amber, 'Check for changes to the original app files.'];
        default: return ['Check required', T.amber, 'Update THE 7 background check.'];
        }
    }
    if (d.phase === 'error') return ['Check failed', T.amber, 'The background check will try again shortly.'];
    if (d.phase === 'retry') return ['Checking again', T.amber, 'Waiting for Cluster Functions to finish updating.'];
    if (status.phase === 'not_installed') return ['Not installed', T.amber, 'Install Cluster Functions from the Store.'];
    if (!cfg.enabled && d.phase === 'ready' && d.night)
        return ['Off', T.dim, 'Turn on to apply your display settings.'];
    if (!cfg.enabled && (!d.phase || d.phase === 'off'))
        return ['Off', T.dim, 'Turn on to apply your display settings.'];
    if (cfg.enabled && d.phase === 'ready' && matches) {
        if (d.adapted && (!d.layout || (!d.alerts && cfg.regen))) {
            const note = d.layout ? 'No alerts' : d.alerts || !cfg.regen ? 'Stock layout' : 'Stock layout, no alerts';
            return ['Ready: ' + note, T.amber, 'Restart Cluster Functions to load the pages.'];
        }
        return ['Ready', T.green, 'Restart Cluster Functions to load changes.'];
    }
    return ['Waiting for the next check', T.amber, 'The check can take up to 40 seconds.'];
}

function statusPage(cv, s, test, testing, message) {
    const view = Object.prototype.hasOwnProperty.call(PHASES, s.phase) ? PHASES[s.phase] : WAITING;
    const saved = s.phase === 'watching' && s.pinned;
    UI.panel(cv,346,0,609,520);
    cv.text('Green light alert',381,59,39,T.text);
    UI.speaker(cv,894,45,testing ? T.orange : T.dim);
    UI.rule(cv,362,87,575);
    cv.text('BMW gong',381,152,36,T.text);
    UI.lines(cv,'Plays once when Cluster Functions detects a green light.',381,207,30,518,T.dim);
    UI.keyFace(cv,375,309,551,103,false);
    cv.quad([[415,345],[439,361],[415,377],[415,361]],testing ? T.dim : T.orange);
    cv.text(testing ? 'Playing test...' : 'Test gong',469,374,36,testing ? T.dim : T.text);
    if(cv.own && !testing) cv.target(375,309,551,103,test,'TEST',1);

    // The car and light here illustrate the configuration; no live signal feed.
    UI.intersection(cv,saved,g12);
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
    const result = s.greenEvent && s.greenEvent.result;
    let hint = gong[0], colour = gong[1];
    if (s.alertsOff) {
        hint = 'In Cluster Functions, enable Green light alert on the HUD or cluster.';
        colour = T.amber;
    } else if (s.gong === 'ready') {
        if (!s.mini) hint = 'Automatic gong unavailable. You can still test the gong.';
        else if (result === 'loaded') hint = 'BMW POC loaded in Cluster Functions.';
        else if (result === 'requested') hint = 'Last green light: BMW POC requested.';
        else if (result === 'blocked') hint = 'Last alert skipped: speed or alert changed.';
        else if (result === 'unavailable') hint = 'Last alert: BMW gong unavailable.';
        else if (result === 'unconfirmed') hint = 'Last alert: no reply from BMW gong.';
        else hint = 'POC saved. Restart Cluster Functions when parked.';
        if (result !== 'loaded' && result !== 'requested') colour = T.amber;
    }
    UI.lines(cv, message || hint,996,448,27,565,message ? T.text : colour);

}

const TIPS = [
    null, // Cluster display shows the installed version and the next step.
    'Adjust how gradually the map fades into the instrument cluster.',
    'Choose the weight and size of the speed digits on the map.',
    'Move the widget left or right from its usual position.',
    'Move the widget up or down from its usual position.',
    'With the engine running, press BC on the full map for battery readings.',
    'With the engine running, press BC on the full map for the particulate filter.',
    'Show regeneration alerts on the cluster and HUD. The filter icon stays on during regeneration.'
];

function settingsPage(cv, cfg, status, cursor, focus, change) {
    const [label, colour, hint] = displayState(status, cfg);
    UI.panel(cv,346,0,609,520);
    FIELDS.forEach(([field,title,values,names],i)=>{
        const y=Math.round(i*520/FIELDS.length);
        const h=Math.round((i+1)*520/FIELDS.length)-y;
        const mid=y+Math.round(h/2);
        const selected = cursor===i;
        if(selected) UI.highlight(cv,346,y,608,h);
        else if(i && cursor!==i-1) UI.rule(cv,358,y,582);
        if(values===SWITCH) UI.check(cv,396,mid,cfg[field]);
        cv.text(title,values===SWITCH?435:379,mid+12,34,T.text);
        if(values!==SWITCH) {
            cv.text(names[values.indexOf(cfg[field])],886,mid+11,32,selected ? T.text : T.dim,UI.RIGHT);
            UI.arrow(cv,922,mid,'right',selected ? T.orange : T.dim,9);
        }
        if(cv.own) cv.target(347,y,606,h,()=>focus(i),'FIELD:'+field,1);
    });
    const [field,title,values,names]=FIELDS[cursor];
    UI.divider(cv,955,0,520);
    cv.text(title,994,47,37,T.text);
    if (field === 'enabled' || (status.display && status.display.phase === 'unsupported')) {
        UI.fit(cv, 'Cluster Functions ' + version(status.version, ''), 995, 87, 27, 575, T.dim);
        UI.fit(cv, hint, 995, 120, 27, 575, T.dim);
    } else {
        const tip = field === 'regen' && !cfg.enabled
            ? 'Turn on Cluster display to show regeneration alerts in the cluster and HUD.'
            : TIPS[cursor];
        UI.lines(cv,tip,995,87,27,575,T.dim);
    }
    UI.cluster(cv,cfg,field);
    UI.segments(cv,988,353,580,80,names,values.indexOf(cfg[field]),
        i=>change(cursor,values[i]), i=>field+':'+values[i]);
    cv.text('Display status',994,490,28,T.dim);
    UI.fit(cv,label,1560,490,28,384,colour,UI.RIGHT);
}

mgu.run({start(ctx) {
    const ui = ctx.ui;
    if (ctx.display) require('./controller').bindController(ctx);
    const visible = () => ui.isVisible('MAIN') && ui.hasFocus('MAIN');
    let cfg = preferences(ctx.settings.get('keeperExtras'));
    let testing = false, generation = 0, message = '', until = 0;
    let wheels = null, page = 'home', barPage = '', power = null, rear = null, night = null, dpf = null;
    let cursor = 0, dirty = true, status = {}, key = '', lastRead = 0;
    const nightAvailable = !!(ctx.spec && ctx.spec.config && ctx.spec.config.nightPanel === true);
    const goHome = () => selectPage('home');
    const home = require('./home').create(ctx,g12.tour,route=>{
        if(page!=='home' || !visible())return;
        const [id,,next,index]=route;
        selectPage(next);
        if(next==='display')cursor=index;
        if(next==='rear')rear.open(index);
        if(next==='power')power.open(id);
    },()=>{dirty=true;});
    async function testGong() {
        if (page !== 'status' || testing || !visible()) return;
        testing = true;
        dirty = true;
        message = 'Requesting gong...';
        const ticket = ++generation;
        const cancelled = () => generation !== ticket || page !== 'status' || !visible();
        try {
            const reply = await audio.preview(ctx, cancelled);
            message = cancelled() ? '' : reply;
        } catch (_) {
            message = cancelled() ? '' : 'BMW gong unavailable.';
        } finally {
            until = Date.now() + 6000;
            testing = false;
            dirty = true;
        }
    }
    function cancelTest() { ++generation; message = ''; dirty = true; }
    function selectPage(next) {
        if (!visible() || page === next || (next==='night' && !nightAvailable)) return;
        const fromHome = page==='home';
        home.stop();
        cancelTest();
        if (ctx.display && ctx.display._focus) ctx.display._focus(null);
        if (page === 'wheels') wheels.stop();
        if (page === 'dpf') dpf.setActive(false);
        if (page === 'power') power.invalidate();
        if (page === 'rear') rear.reset();
        if (page === 'night') night.reset();
        if (next === 'dpf' && !dpf) {
            dpf = require('./dpf-page').createDpfPage(ctx,
                () => page === 'dpf' && visible(), () => { dirty = true; }, goHome);
        }
        if (next === 'night' && !night) {
            night = require('./night-page').createNightPage(ctx,
                () => page === 'night' && visible(), () => { dirty = true; }, () => selectPage('status'), readStatus);
        }
        if (next === 'rear' && !rear) {
            rear = require('./rear-page').createRearPage(ctx,
                () => page === 'rear' && visible(), () => { dirty = true; }, goHome);
        }
        if (next === 'power' && !power) {
            power = require('./power-page').createPowerPage(ctx,
                () => page === 'power' && visible(), () => { dirty = true; }, goHome);
        }
        if (next === 'power' && !fromHome) power.open('overview');
        page = next;
        if (page === 'wheels') {
            if (!wheels) wheels = require('./wheel-page').create(ctx,g12.tour,
                () => page==='wheels' && visible(), () => { dirty=true; }, goHome);
            wheels.start();
        }
        if (page === 'dpf') dpf.open();
        if (page === 'rear') { rear.setActive(true); rear.open(0); }
        cursor = 0;
        lastRead = 0;
        dirty = true;
    }
    function switchView() { selectPage(page === 'display' ? 'status' : 'display'); }
    function switchPower() { selectPage(page === 'power' ? 'status' : 'power'); }
    function invalidateView(layoutOnly = false) {
        if (page==='wheels' && !layoutOnly) wheels.stop();
        home.stop();
        cancelTest();
        // Switching between the GPU and iDrive's fallback canvas changes the
        // layout, not the page. Keep only the focused, read-only session.
        const keepMonitor = layoutOnly && page === 'power' && power.monitoring() && visible();
        if (power && !keepMonitor) power.invalidate();
        if (dpf && (!layoutOnly || !visible())) dpf.setActive(false);
        if (rear) rear.setActive(false);
        if (night && !layoutOnly) night.reset();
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
        if (!visible()) return;
        if (page === 'wheels') return wheels.move(step);
        if (page === 'home') return home.move(step);
        if (page === 'dpf') return dpf.native(step < 0 ? 'prev' : 'next');
        if (page === 'rear') return rear.native(step < 0 ? 'prev' : 'next');
        if (page !== 'display' || !visible()) return;
        focus((cursor + step + FIELDS.length) % FIELDS.length);
    }
    ui.onClick('BTN_HOME',goHome);
    ui.onClick('BTN_VIEW', switchView);
    ui.onClick('BTN_POWER', switchPower);
    ui.onClick('BTN_REAR', () => selectPage(page === 'rear' ? 'status' : 'rear'));
    ui.onClick('BTN_CABIN', () => {
        if (!visible()) return;
        if (page === 'dpf') return dpf.native('back');
        if (page === 'rear') return rear.native('back');
    });
    if (ctx.onTab) ctx.onTab(i => {
        if (page === 'dpf' && visible()) return dpf.tab(i);
    });
    ui.onClick('BTN_STOP', () => page === 'rear' && rear.native('stop'));
    ui.onClick('BTN_NIGHT', () => page === 'night' ? night.exit() : selectPage('night'));
    ui.onClick('BTN_NIGHT_TOGGLE', () => page === 'night' && night.primary());
    ui.onClick('BTN_NIGHT_SHORTCUT', () => page === 'night' && night.shortcut());
    ctx.onTouch((phase,x,y) => page === 'night' ? night.touch(phase) : page === 'rear' && rear.onTouch(phase,x,y));
    if (ctx.onBookmark) ctx.onBookmark(() => {
        if (!nightAvailable || !visible() || ctx.settings.get('nightFavorite') !== true) return;
        selectPage('night');
        return night.toggle();
    });
    ui.onClick('BTN_TEST', testGong);
    ui.onClick('BTN_PREV', () => move(-1));
    ui.onClick('BTN_NEXT', () => move(1));
    ui.onClick('BTN_CHANGE', () => {
        if (!visible()) return;
        if (page === 'dpf') return dpf.native('change');
        if (page === 'wheels') return wheels.move(1);
        if (page === 'home') return home.enter();
        if (page === 'rear') return rear.native('change');
        const [field, , values] = FIELDS[cursor];
        change(cursor, values[(values.indexOf(cfg[field]) + 1) % values.length]);
    });
    ui.onClick('BTN_BATTERIES', () => page === 'power' && power.batteries());
    const powerActions = {BTN_DNS: 'dns', BTN_UPLOAD: 'upload', BTN_PAIR:'pair', BTN_AUTO_REPORT: 'autoReport', BTN_DNS_FIX: 'fixDns', BTN_CHECK: 'check', BTN_CANCEL: 'cancel', BTN_POWER_DOWN: 'confirm'};
    for (const id of Object.keys(powerActions)) {
        ui.enabled(id, false);
        ui.onClick(id, () => {
            if (page === 'power' && visible()) return power.invoke(powerActions[id]);
        });
    }
    const controls = ['BTN_PREV', 'BTN_NEXT', 'BTN_CHANGE'];
    for (const id of ['BTN_NIGHT', 'BTN_NIGHT_TOGGLE', 'BTN_NIGHT_SHORTCUT']) ctx.hideButton(id);
    for (const id of ['BTN_HOME', 'BTN_VIEW', 'BTN_TEST', 'BTN_POWER', 'BTN_REAR', 'BTN_CABIN', 'BTN_STOP'].concat(controls, 'BTN_BATTERIES', Object.keys(powerActions))) ctx.hideButton(id);
    function resume() {
        if (page==='wheels' && visible()) wheels.start();
        if (page === 'dpf' && visible()) dpf.setActive(true);
        if (page === 'rear' && visible()) rear.setActive(true);
        dirty = true;
    }
    ctx.onLayout(() => { barPage = ''; invalidateView(true); resume(); });
    ctx.app.on('shutdown', () => {
        invalidateView();
        if (wheels) wheels.shutdown();
        if (dpf) return dpf.shutdown();
    });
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
    // Renderer pacing stays native. Software fallback can draw Wheels at
    // 8 Hz; keep its previous 4 Hz budget on other screens.
    let softwareAt=0;
    ctx.loop('MAIN', 8, () => {
        if(page!=='wheels' && ctx.display && ctx.display.ui && typeof ctx.display.active==='function' && !ctx.display.active('MAIN')){
            const now=Date.now();
            if(!dirty && now>=softwareAt && now-softwareAt<240)return;
            softwareAt=now;
        }
        if (page === 'wheels') wheels.tick();
        if (page === 'home') home.tick(Date.now(),visible());
        if ((page === 'home' || page === 'display' || page === 'status') && Date.now() - lastRead >= 1000) {
            lastRead = Date.now();
            status = readStatus();
            const next = JSON.stringify(status);
            if (key !== next) { key = next; dirty = true; }
        }
        if (message && !testing && Date.now() >= until) { message = ''; dirty = true; }
        if (page === 'power') power.tick();
        if (page === 'night') night.tick();
        if (page === 'dpf') dpf.tick();
        if (!dirty && !(page === 'power' && power.countdownChanged())) return;
        dirty = false;
        const cv = ctx.canvas(1600, 520).clear(T.bg);
        const isRear = page === 'rear';
        const isNight = page === 'night', labels = isNight ? night.bar() : [];
        const subpage = isRear && rear.section();
        const isDpf = page === 'dpf', dpfLabels = isDpf ? dpf.bar() : [];
        // The kit retains the last page's header across canvas frames.
        if (!isDpf) {
            cv.tabInfo = { tabs: [], sel: -1, badges: [] };
            if (cv.chrome) cv.chrome.tabs = cv.tabInfo;
        }
        const isWheels = page === 'wheels';
        const hasControls = isWheels || isDpf || isRear || page === 'display' || page === 'home';
        const monitor = page === 'power' && power.monitoring();
        const section = page==='power' && power.section();
        const barKey = section + ':' + page + ':' + subpage + ':' + cv.own + ':' + monitor + ':' + labels.concat(dpfLabels).join(':');
        if (barPage !== barKey) {
            barPage = barKey;
            // Keep the fallback button set current even when the native
            // bar is hidden. The runtime defers those writes until handoff.
            ui.visible('BTN_HOME', page !== 'home' && !isNight);
            ui.visible('BTN_NIGHT', nightAvailable);
            for(const id of ['BTN_VIEW','BTN_REAR','BTN_POWER'])ui.visible(id,page !== 'home' && !isNight && !isWheels && !isDpf);
            ui.visible('BTN_TEST', page === 'status');
            ui.visible('BTN_NIGHT_TOGGLE', isNight);
            ui.visible('BTN_NIGHT_SHORTCUT', isNight && !['Wake','Cancel','Restoring…'].includes(labels[0]));
            ui.text('BTN_NIGHT', isNight ? labels[2] : 'Night Panel');
            if (isNight) {
                ui.text('BTN_NIGHT_TOGGLE', labels[0]);
                ui.text('BTN_NIGHT_SHORTCUT', labels[1]);
            }
            for (const id of controls) ui.visible(id, hasControls);
            ui.visible('BTN_CABIN', !!subpage || isDpf);
            ui.text('BTN_CABIN', isDpf ? 'Back' : 'Cabin menu');
            ui.visible('BTN_STOP', subpage === 2);
            ui.visible('BTN_BATTERIES', !!monitor || section==='overview');
            for (const id of Object.keys(powerActions)) {
                // The power page shows Fix only for a current DNS finding.
                if(id==='BTN_DNS_FIX' && page==='power')continue;
                if(id==='BTN_AUTO_REPORT'||id==='BTN_PAIR'){ui.visible(id,!monitor && section==='logs');continue;}
                const route=id==='BTN_UPLOAD'?'logs':id==='BTN_DNS'?'weather':'shutdown';
                ui.visible(id,!monitor && (section==='overview'||section===route));
            }
            ui.text('BTN_VIEW', page === 'display' ? 'Green light' : 'Cluster display');
            ui.text('BTN_POWER', page === 'power' ? 'Green light' : 'Vehicle services');
            ui.text('BTN_REAR', isRear ? 'Green light' : 'Rear cabin');
            ui.text('BTN_PREV', isDpf ? dpfLabels[0] : 'Previous');
            ui.text('BTN_NEXT', isDpf ? dpfLabels[1] : 'Next');
            ui.text('BTN_CHANGE', isDpf ? dpfLabels[2] : isWheels ? 'Next view' : isRear || page==='home' ? 'Select' : 'Change');
            for (const id of controls) ui.enabled(id, hasControls);
            if (page !== 'power') for (const id of Object.keys(powerActions)) ui.enabled(id, false);
        }
        ui.enabled('BTN_TEST', page === 'status' && !testing);
        if (page!=='home' && !isNight && !isWheels && !isDpf && !subpage && !monitor) UI.menu(cv, page, selectPage);
        if (page==='home') home.render(cv,cfg,status);
        else if (isWheels) wheels.render(cv);
        else if (isDpf) dpf.render(cv);
        else if (isNight) night.render(cv);
        else if (isRear) rear.render(cv);
        else if (page === 'power') power.render(cv);
        else if (page === 'display') settingsPage(cv, cfg, status, cursor, focus, change);
        else statusPage(cv, status, testGong, testing, message);
        return ui.image('MAIN_GFX', cv);
    });
}});
