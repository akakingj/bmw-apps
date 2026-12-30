'use strict';

// Only the original TheoneLT83 builds checked in the offline replay are eligible.
// No settings, paths or source text from the UI are interpolated into the hooks.
const crypto = require('crypto');
const vm = require('vm');
const layout = require('./cluster-layout');
const releases = require('./cluster-releases.json');
function hashesFor(version) {
    return Object.prototype.hasOwnProperty.call(releases, version) ? releases[version] : null;
}
// A newer stable tag may reuse a complete, replayed display build. Never
// reinterpret a pinned version, a prerelease or a mixture of two releases.
const displayFiles = ['full_map.js', 'app.js'];
function resolveVersion(version, fingerprints) {
    const matches = v => Object.keys(releases[v]).every(k => releases[v][k] === fingerprints[k]);
    if (hashesFor(version)) return matches(version) ? version : null;
    if (!/^(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})$/.test(version)) return null;
    const [major, minor, fix] = version.split('.').map(Number);
    if (!major && (minor < 11 || (minor === 11 && !fix))) return null;
    return Object.keys(releases).find(matches) || null;
}
function knownOriginal(name, digest) {
    return Object.keys(releases).some(v => releases[v][name] === digest);
}
function once(text, anchor, next) {
    if (text.split(anchor).length !== 2) throw new Error('Unrecognized anchor: ' + anchor);
    return text.replace(anchor, () => next);
}

function addLayout(text) {
    const mapOptions = text.includes('shapeOf(settings), sketchShown(settings)')
        ? 'widgetKey: JSON.stringify(wd.key),' : 'edge: edgeOf(settings), bites:';
    return once(text, mapOptions, 'keeperLayout: keeperExtras && keeperExtras.layout(), ' + mapOptions);
}

function transformApp(text, basic) {
    const start = "    const car = new Car(Object.assign({}, bg, { log }),";
    text = once(text, start, [
        "    let keeperExtras = null;",
        "    try {",
        "        if (require('./full_map').keeperCards === true)",
        "            keeperExtras = require('/var/opt/mgu-cluster-light-keeper/current/cluster-cards.js').create();",
        "    } catch (_) { log.warn('Keeper display unavailable; using standard pages'); }",
        "    const car = new Car(Object.assign({}, bg, { log, signals: keeperExtras ? keeperExtras.signals(bg.signals) : bg.signals }),"
    ].join('\n'));
    const pages = ".map(([p]) => p).concat(['none']);";
    text = once(text, pages, ".map(([p]) => p).concat(keeperExtras ? keeperExtras.pages() : [], ['none']);");
    // 0.18 removed fuelWatch. Keep teardown in the confirmed map-off branch.
    const off = '            fuelWatch(false);';
    if (text.includes(off)) text = once(text, off, '            if (keeperExtras) keeperExtras.stop();\n' + off);
    else {
        const closing = '        dest.watch(on);\n        if (!on) {\n';
        const timer = '            if (full.tick) { clearInterval(full.tick); full.tick = null; }';
        text = once(text, closing + timer, closing + '            if (keeperExtras) keeperExtras.stop();\n' + timer);
    }
    const widget = "        const wd = fullWidget(full.alert ? 'tyres' : full.page, real);";
    text = once(text, widget, [
        "        const extra = keeperExtras && keeperExtras.widget(full.alert ? null : full.page, diag, () =>",
        "            !!full.map && !full.map.cr.quarantine && !full.alert && !camShows() && !call.busy() &&",
        "            !more.left() && settings.get('clusterFull') === true && ctl.clusterOn() === true &&",
        "            !!ctl.renderStatus && ctl.renderStatus.state === 'showing' && !car.data().demo);",
        "        const wd = extra || fullWidget(full.alert ? 'tyres' : full.page, real);"
    ].join('\n'));
    if (!basic) text = addLayout(text);
    // Keep the host's warm-up / turbo subscriptions intact.
    const rpm = text.match(/rpm: screenShown \|\| has\('rpm'(?:, '(?:warm|turbo)')?\) \|\| power \|\| guess \|\| auto,/);
    if (!rpm) throw new Error('Unrecognized RPM subscription');
    return once(text, rpm[0], rpm[0].slice(0, -1) + " || fullPage('keeperHealth') || fullPage('keeperDpf'),");
}

// Recognize exact pre-alert, alert and 0.6.23 builds for in-place upgrades.
// The caller authenticates the saved original against the release pair first.
function isPrevious(name, original, current) {
    const source = original.toString('utf8');
    if (name === 'full_map.js') {
        const map = transformMap(source);
        const night = nightMap(map);
        return current.equals(Buffer.from(map)) || current.equals(Buffer.from(night)) ||
            (source.includes('const TITLE_RECT') && !source.includes('const g = this.geomOf;') &&
             current.equals(Buffer.from(withHostFeedback(night))));
    }
    if (name !== 'app.js') return false;
    const beforeAlerts = transformApp(source), alerts = withRegen(beforeAlerts);
    return current.equals(Buffer.from(beforeAlerts)) || current.equals(Buffer.from(alerts)) ||
        current.equals(Buffer.from(nightApp(alerts)));
}

function withRegen(text) {
    const timer = '    let hudAt = 0, panelAt = 0;';
    text = once(text, timer, [
        "    let keeperRegen = null;",
        "    try {",
        "        if (keeperExtras && keeperExtras.attachRegen) keeperRegen = keeperExtras.attachRegen(",
        "            hud, diag, require('./hud_overlay.js'), () => ({",
        "                live: !more.left() && !car.data().demo,",
        "                cluster: panelOn() && !(full.map && full.map.cr.quarantine),",
        "                hud: settings.get('hudOn') !== false && hudOk() && !given(),",
        "                priority: !!full.alert || more.checkControl() || camShows() || call.busy(),",
        "            }), log);",
        "    } catch (_) { log.warn('Keeper DPF alerts unavailable'); }",
        timer
    ].join('\n'));
    text = once(text, '        panelAt = now;', '        panelAt = now;\n        if (keeperRegen) keeperRegen.tick();');
    return once(text, "|| fullPage('keeperDpf'),",
        "|| fullPage('keeperDpf') || !!(keeperRegen && keeperRegen.enabled()),");
}

function transformMap(text) {
    return cardMap(layout.transform(text));
}

// Preserve the exact 0.6.21/22 transformations above for verified in-place
// upgrades. Never build on top of a patched file.
function nightApp(text) {
    text = once(text, '    const toPanel = () => {', [
        '    function keeperQuiet() {',
        '        if (!keeperExtras || !keeperExtras.night || more.left() || !keeperExtras.night()) return false;',
        '        const readings = car.data() || {};',
        '        return !!(!readings.demo && !(readings.oil >= HOT.oil || readings.coolant >= HOT.coolant ||',
        '            more.gearbox() >= HOT.gearbox || more.lowTyre().length) &&',
        '            !camShows() && !call.busy() && !more.checkControl() && !full.alert &&',
        '            !(hud.goWant && hud.goWant.cluster) && !(hud.cr && hud.cr.quarantine));',
        '    }',
        '    const toPanel = () => {'
    ].join('\n'));
    // A hidden map producer may stop reporting "showing". Keep only an
    // existing hidden host alive, never start one or re-enable a disabled map.
    const hold = "        if (camShows() && full.map) { full.since = Date.now(); return true; }";
    text = once(text, hold, hold + "\n        if (full.map && full.map.hosted === 'night' && ctl.clusterOn() === true && keeperQuiet()) { full.since = Date.now(); return true; }");
    text = once(text, 'keeperLayout: keeperExtras && keeperExtras.layout(),',
        'keeperLayout: keeperExtras && keeperExtras.layout(), keeperNight: keeperQuiet(),');
    text = once(text, 'keeperExtras.widget(full.alert ? null : full.page,',
        'keeperExtras.widget(full.alert || keeperQuiet() ? null : full.page,');
    return once(text, 'const w = panelWarn(), items = w.length ? w : panelItems();',
        'const w = panelWarn(), items = w.length ? w : keeperQuiet() ? panelItems().filter(x => x && (x.warn || x.hot || x.kind === "tyrewarn")) : panelItems();');
}

function nightMap(text) {
    // Keep an unmodified frame for redraw, so normal widgets and the original
    // host return on the next update. Never create an opaque panel layer.
    text = once(text, '        const w = this.want;', '        let w = this.want;');
    const away = text.includes("} else if (this.hosted !== (cam ? 'cam' : 'map')) {");
    const start = away ? '        if (away) {' : "        if (this.hosted !== (cam ? 'cam' : 'map')) {";
    text = once(text, start, [
        "        const quiet = w.keeperNight === true && !w.cam && !w.alert && !w.checkControl && !this.cr.quarantine;",
        "        const hostMode = cam ? 'cam' : quiet && this.cr.ready && this.cr.hostHide && this.cr.hostLayers ? 'night' : 'map';",
        "        if (this.keeperQuiet !== quiet) {",
        "            this.glow = this.wlast = this.drawn = null;",
        "            this.keeperQuiet = quiet;",
        "        }",
        "        if (quiet) w = Object.assign({}, w, {page:'none', widget:null, song:null, oil:null, coolant:null,",
        "            soc:null, grid:false, sketch:null, dest:null});",
        away ? start : "        if (this.hosted !== hostMode) {"
    ].join('\n'));
    if (away) text = once(text, "} else if (this.hosted !== (cam ? 'cam' : 'map')) {", "} else if (this.hosted !== hostMode) {");
    text = once(text, "this.hosted = cam ? 'cam' : 'map';", "this.hosted = hostMode;");
    return once(text, "this.geom.src, this.geom.shape));",
        "this.geom.src, this.geom.shape, hostMode === 'night' ? {shown:false,hide:true} : {}));");
}

// A hidden phone feed can stop reporting "showing". Keep the existing info
// bar's speed, warning and regen paths alive on the same panel while hosted.
function withNightFeedback(text) {
    text = once(text, "ctl.renderStatus.state === 'showing') || barAlone());",
        "(ctl.renderStatus.state === 'showing' || (full.map && full.map.hosted === 'night'))) || barAlone());");
    text = once(text, 'x.warn || x.hot || x.kind === "tyrewarn"',
        'x.warn || x.hot || x.kind === "tyrewarn" || x.label === "KM/H" || x.label === "MPH"');
    // The donor's slow tick can skip a second when there is no active map.
    // Check an active lease on the regular 200 ms tick in that case as well.
    text = once(text, '&& !full.map && !(panelOn() && panelKinds().some(',
        '&& !full.map && !(keeperExtras && keeperExtras.night && keeperExtras.night()) && !(panelOn() && panelKinds().some(');
    const panel = '    const toPanel = () => {\n        toFull();';
    return once(text, panel, [
        panel,
        '        if (keeperExtras && keeperExtras.nightFeedback && keeperExtras.night()) {',
        '            const m = full.map;',
        "            keeperExtras.nightFeedback(!keeperQuiet() || (m && m.cr.quarantine) ? 'warning' :",
        "                !m || !m.cr.ready ? 'waiting' :",
        "                !m.cr.hostLayers || !m.cr.hostHide || m.keeperHideRefused ? 'unsupported' :",
        "                m.hosted === 'night' && m.keeperMapHidden ? 'map' : 'quiet');",
        '        }'
    ].join('\n'));
}

// A host request can be refused, or lose priority to another app. Only the
// renderer's host event confirms that the producer has been hidden. Never
// cover the panel or hide a different client's graphics to force a result.
function withHostFeedback(text) {
    // Preserve the host's own lock handling and delayed reveal after reconnect.
    const legacy = "        this.cr.on('ready', () => this._draw());";
    const ready = "        this.cr.on('ready', () => {";
    const simple = text.includes(legacy);
    text = once(text, simple ? legacy : ready, [
        "        this.cr.on('host', (target, ev) => {",
        "            if (target === 'map') this.keeperMapHidden = this.hosted === 'night' &&",
        "                ev.into === 'panel' && (ev.shown === 0 || ev.shown === false);",
        '        });',
        "        this.cr.on('refused', op => {",
        "            if (op === 'host' && this.hosted === 'night') this.keeperHideRefused = true;",
        '        });',
        "        this.cr.on('disconnected', () => { this.keeperMapHidden = false; });",
        "        this.cr.on('ready', () => {",
        '            if (this.keeperHideRefused) this.hosted = null;',
        '            this.keeperHideRefused = false;',
        simple ? '            this._draw();\n        });' : ''
    ].join('\n'));
    // Restore the ordinary host after a refusal instead of caching an
    // imaginary hidden host until the end of the session.
    text = once(text, "        const hostMode = cam ? 'cam' : quiet && this.cr.ready",
        "        if (!w.keeperNight) this.keeperHideRefused = false;\n" +
        "        const hostMode = cam ? 'cam' : quiet && !this.keeperHideRefused && this.cr.ready");
    text = once(text, '            this.hosted = hostMode;',
        "            if (hostMode !== 'night') this.keeperMapHidden = false;\n            this.hosted = hostMode;");
    text = once(text, "            this.cr.host('panel',", "            const accepted = this.cr.host('panel',");
    const end = "hostMode === 'night' ? {shown:false,hide:true} : {}));";
    return once(text, end, end + "\n            if (hostMode === 'night' && accepted === false) this.keeperHideRefused = true;");
}

// Apply last so the exact 0.8.11 map can still be recognized on upgrade.
function moveTitle(text) {
    if (!text.includes('const TITLE_RECT')) return text;
    text = once(text, 'owner.keeperX = x;', "owner._title('');\n        owner.keeperX = x;");
    text = once(text, "this._clearOf('title', TITLE_RECT)", "this._clearOf('title', keeperMove(TITLE_RECT, this))");
    return once(text, 'fs: titleFs(cv.w) }, TITLE_RECT)', 'fs: titleFs(cv.w) }, keeperMove(TITLE_RECT, this))');
}
function hash(data) { return crypto.createHash('sha256').update(data).digest('hex'); }
function build(name, original, version) {
    const hashes = hashesFor(version);
    if (!displayFiles.includes(name) || !hashes || hash(original) !== hashes[name]) throw new Error('Unknown original ' + name);
    const text = original.toString('utf8');
    const next = name === 'app.js' ? withNightFeedback(nightApp(withRegen(transformApp(text)))) :
        moveTitle(withHostFeedback(nightMap(transformMap(text))));
    return compile(name, next);
}

// Keep the trusted release identity separate from interface compatibility.
// Only stable 0.x releases newer than our last fixture may take this path.
function candidate(version) {
    if (!/^0\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})$/.test(version)) return false;
    const [,minor,fix] = version.split('.').map(Number);
    return Object.keys(releases).every(v => {
        const [a,b,c] = v.split('.').map(Number);
        return a === 0 && (minor > b || minor === b && fix > c);
    });
}
function compile(name, text) {
    new vm.Script(text, { filename: name });
    return Buffer.from(text, 'utf8');
}
function cardMap(source) {
    const anchor = "    else if (page === 'power') drawPower(cv, d.power || {});";
    return once(source, anchor,
        "    else if ((page === 'keeperHealth' || page === 'keeperDpf') && typeof d.keeperDraw === 'function') d.keeperDraw(cv);\n" + anchor) +
        '\nmodule.exports.keeperCards = true;\n';
}

// Parse only. No require/eval of installed code in the privileged helper.
// Optional styling and HUD changes must not take down independent BC pages.
function adapt(files, hashes) {
    for (const name of displayFiles.concat('hud_overlay.js')) {
        const bytes = files[name];
        if (!Buffer.isBuffer(bytes) || hash(bytes) !== hashes[name] ||
            !bytes.equals(Buffer.from(bytes.toString('utf8')))) throw Error('Release mismatch');
    }
    const app = files['app.js'].toString(), map = files['full_map.js'].toString();
    const hud = files['hud_overlay.js'].toString();
    const has = (src, list) => list.every(item => src.includes(item));
    if (!has(app, ['function bcPress(from)', 'const pages = fullPages()', 'function toFull()',
        "page: full.page, pages, alert: full.alert, widget: wd.data", 'const fullPage = (p) =>',
        'const diag = new Diag(', 'const more = new MoreData(', 'const camShows =', 'call.busy()',
        'ctl.clusterOn()', 'car.data()', 'more.left()', 'widgetKey: JSON.stringify(wd.key)']) ||
        !has(map, ['function drawWidget(cv, page, data, alert)', 'const d = data || {};',
        'if (alert) drawTyres(', 'class FullMap {', "this._paced('widget', WIDGET_HZ,",
        'const WIDGET_RECT = { x: 1244, y: 88, w: 536, h: 520 }', 'FullMap,']) ||
        /keeperExtras|keeperCards|keeperDraw|keeperUpdate/.test(app + map)) throw Error('Display interface changed');
    compile('hud_overlay.js',hud);
    let next = transformApp(app, true);
    let alerts = false;
    if (has(hud, ['_layer(name, rect, draw, key, where)', '_drop(name) {','_draw() {',
        'function dataRect(map, arrowSize)', 'function drawData(cv, x, y, w, items',
        'this.panelItems', 'this.goWant', 'this.panelOnPanel','this.panelAlone',
        'dataRect,', 'drawData,']) &&
        has(app,['const panelOn =', 'const hudOk =','const given =','more.checkControl()', 'const hud = new HudOverlay('])) {
        try {
            const withAlerts = withRegen(next);
            compile('app.js',withAlerts);
            next = withAlerts;
            alerts = true;
        } catch (_) { /* incompatible alert hook: do not touch the HUD */ }
    }
    const output = (a,m,layout) => ({
        'app.js': compile('app.js',a), 'full_map.js': compile('full_map.js',m), layout, alerts
    });
    try {
        const styled = addLayout(next);
        return output(withNightFeedback(nightApp(styled)),moveTitle(withHostFeedback(nightMap(transformMap(map)))),true);
    } catch (_) {
        // Only add the two pages, preserving the host's own map and fonts.
        return output(next,cardMap(map),false);
    }
}
module.exports = { candidate, adapt, hashesFor, hash, build, isPrevious, displayFiles, resolveVersion, knownOriginal };
