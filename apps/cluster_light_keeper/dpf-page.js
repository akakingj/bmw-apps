'use strict';

// Seven hosts the same Sport pages as the standalone DPF Monitor. The parent
// owns the kit event handlers and frame clock; this page never starts an app.
const fs = require('fs');
const UI = require('./interface');
const { theme } = require('./kit/themes');
const { createSession } = require('./dpf-session');
const Sport = require('./sport');

const FIELDS = [
    ['regenTarget', 'End soot target', 6, [4,5,6,7,8,10], ' g'],
    ['liveInterval', 'Refresh interval', 2, [1,2,3,5,10], ' s'],
    ['tempUnit', 'Temperature', 'C', ['C','F'], ['Celsius','Fahrenheit']],
    ['theme', 'Colour theme', 'm_tricolour', ['m_tricolour','ice','amber','m_red'], ['Sport orange','Ice white','Night amber','M red']],
    ['variantPolicy', 'DDE compatibility', 'verified', ['verified','compatible'], ['Verified only','Try unverified DDE']],
    ['demo', 'Data source', 'off', ['off','on'], ['Vehicle','Demo']]
];
const TABS = ['< Home', 'Sport', 'Regeneration', 'History', 'Health', 'Details', 'Settings'];
const OFFER = '/var/opt/mgu-cluster-light-keeper/dpf-preferences.json';

function preferences(settings) {
    const saved = settings.get('dpfPreferences') || {};
    const prefs = {};
    for (const [key,,,values] of FIELDS) if (values.includes(saved[key])) prefs[key] = saved[key];
    if (saved.imported === true) prefs.imported = true;
    if (prefs.imported || typeof process.getuid !== 'function') return prefs;
    // The helper offers only presentation/refresh settings, never diagnostic
    // policy, demo mode, readings or history. Keep any local edits made first.
    try {
        const uid = process.getuid(), file = fs.lstatSync(OFFER);
        if (!file.isFile() || file.uid !== 0 || file.gid !== uid || file.nlink !== 1 ||
            (file.mode & 0o777) !== 0o440 || file.size > 4096) return prefs;
        const offer = JSON.parse(fs.readFileSync(OFFER, 'utf8'));
        if (offer.schema !== 1 || offer.uid !== uid || !offer.settings) return prefs;
        for (const [key,,,values] of FIELDS) {
            if (!['liveInterval','regenTarget','tempUnit','theme'].includes(key)) continue;
            const value = offer.settings[key];
            if (prefs[key] === undefined && values.includes(value)) prefs[key] = value;
        }
        prefs.imported = true;
        settings.set('dpfPreferences', prefs);
    } catch (_) { /* no standalone preferences yet; check on next entry */ }
    return prefs;
}

function createDpfPage(ctx, visible, redraw, home) {
    let prefs = {}, active = false, started = false, stopped = false;
    let options = false, cursor = 0, lastFrame = 0;
    const here = () => active && !stopped && visible();
    const settings = { get(key) {
        return prefs[key] === undefined ? FIELDS.find(f => f[0] === key)[2] : prefs[key];
    } };
    const colours = () => theme(settings.get('theme'));
    const live = () => here() && settings.get('demo') !== 'on';
    const signals = Object.create(ctx.signals || null);
    // Also guard retries already inside the TASU transport when focus changes.
    signals.call = (...args) => {
        if (!live()) throw new Error('DPF reader paused');
        return ctx.signals.call(...args);
    };
    const vehicle = {}, subscriptions = [];
    const session = createSession({settings, theme:colours, signals, log:ctx.log, dataDir:ctx.dataDir},
        {data:() => vehicle});
    const reader = session.reader;

    // Subscribe once to the two passive fields. The kit Car simulator is not
    // needed: DPF Monitor has its own explicit, isolated demonstration data.
    function watch(iface, field, key, read) {
        ctx.signals.watch('de.bmw.infotainment.vehicle.' + iface, '1', {
            [field]: v => { vehicle[key] = v ? read(v) : null; }
        }, ctx.log).then(sub => {
            if (stopped) return sub.shutdown();
            subscriptions.push(sub);
        }).catch(e => ctx.log.warn('DPF ' + field + ': ' + e));
    }
    function syncReader() {
        const on = live();
        if (reader.visible !== on) reader.setVisible(on);
        if (!on || started) return;
        started = true;
        watch('CDS', 'statusEngineTemperature', 'coolant', v => {
            const n = v.temperatureEngineDrive;
            return Number.isFinite(n) && n >= 0 && n < 255 ? n - 48 : null;
        });
        watch('Vehicle2', 'statusCarSpeed2', 'speed', v => {
            const n = v.speedVehicleCentreOfGravity;
            return Number.isFinite(n) && n >= 0 && n < 65535 ? n / 64 : null;
        });
        reader.init().catch(e => ctx.log.warn('DPF diagnostic link: ' + e));
    }
    function setActive(on) {
        active = !!on && !stopped;
        syncReader();
        if (active) redraw();
    }
    function select(index) {
        if (!here() || !Number.isInteger(index) || index < 0 || index >= Sport.count) return;
        options = false;
        session.open(index);
        redraw();
    }
    function open(index = 0) {
        if (!visible() || stopped) return;
        prefs = preferences(ctx.settings);
        active = true;
        cursor = 0;
        select(index);
        syncReader();
    }
    function change(row, i) {
        if (!options || !here()) return;
        const [key,,,values] = FIELDS[row];
        cursor = row;
        prefs = Object.assign({}, prefs, { [key]:values[i] });
        ctx.settings.set('dpfPreferences', prefs);
        syncReader();
        redraw();
    }
    function back() {
        if (!here()) return;
        if (options) { options = false; redraw(); }
        else if (session.page()) select(0);
        else home();
    }
    function tab(i) {
        if (!here()) return;
        if (i === 0) return home();
        if (i === TABS.length - 1) { options = true; redraw(); }
        else select(i-1);
    }
    function native(action) {
        if (!here()) return;
        if (action === 'back') return back();
        if (action === 'change') {
            if (!options) return tab(TABS.length-1);
            const [key,,,values] = FIELDS[cursor];
            return change(cursor, (values.indexOf(settings.get(key))+1) % values.length);
        }
        const step = action === 'prev' ? -1 : action === 'next' ? 1 : 0;
        if (!step) return;
        if (!options) return select((session.page() + step + Sport.count) % Sport.count);
        cursor = (cursor + step + FIELDS.length) % FIELDS.length;
        redraw();
    }
    function drawOptions(cv) {
        const { T } = UI;
        UI.panel(cv,0,0,1600,520);
        UI.keyFace(cv,0,0,402,76,false);
        UI.arrow(cv,40,38,'left',T.text,13);
        UI.fit(cv, 'DPF Monitor', 79,50,37,300,T.orange);
        if (cv.own) cv.target(0,0,402,76,back,'DPF_BACK',2);
        UI.fit(cv,'DPF settings',448,50,37,700,T.text);
        if (session.demo()) UI.fit(cv,'Demo data',1566,50,31,340,T.amber,UI.RIGHT);
        UI.rule(cv,0,76,1600);
        FIELDS.forEach(([key,label,,values,format],row) => {
            const y = 81 + row * 73, chosen = !cv.own && cursor === row;
            if (chosen) UI.highlight(cv,0,y,404,69);
            UI.fit(cv,label,35,y+46,34,350,chosen ? T.orange : T.text);
            const choices = typeof format === 'string' ? values.map(n => n + format) : format;
            UI.segments(cv,416,y,1163,69,choices,values.indexOf(settings.get(key)),
                i => change(row,i), i => 'DPF_' + key + ':' + i);
        });
    }
    function render(cv) {
        lastFrame = Date.now();
        if (options) drawOptions(cv);
        else Sport.draw(cv, colours(), session.page(), session.snapshot(), select);
        if (cv.chrome) {
            const badges = options ? [] : cv.chrome.tabs.badges;
            // Trend is reached from Sport; the diagnostic link lives in Details.
            const sel = options ? TABS.length - 1 : [1,2,3,4,5,1,5][session.page()];
            cv.chrome.tabs = { tabs:TABS, sel, badges };
        }
    }
    function tick() {
        if (reader.visible !== live()) syncReader();
        if (here() && !options && Date.now() - lastFrame >= 500) redraw();
    }
    function shutdown() {
        stopped = true;
        setActive(false);
        return Promise.all(subscriptions.splice(0).map(sub => sub.shutdown()));
    }
    return { open, setActive, native, tab, tick, render, shutdown,
        bar: () => options ? ['Previous setting','Next setting','Change'] : ['Previous page','Next page','DPF settings'] };
}

module.exports = { createDpfPage };
