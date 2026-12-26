'use strict';

// Only the original TheoneLT83 builds checked in the offline replay are eligible.
// No settings, paths or source text from the UI are interpolated into the hooks.
const crypto = require('crypto');
const vm = require('vm');
const layout = require('./cluster-layout');
const originalPair = {
    'full_map.js': '053c8678e6d6e6dc3741b3174db38221ed2eb1322c69b281aed336e73adec782',
    'app.js': '52595fe3132b26c5f3f5fdbc4e5590c7519441ff07126b2d71c8fbb1baeffaea'
};
const releases = {
    '0.9.162': originalPair,
    '0.9.163': originalPair,
    '0.9.166': {
        'full_map.js': '5829597c7594524cfd98265b79d28001de01d37ac5a1eab953fcedff20b095c2',
        'app.js': 'a7f7ba795fff4c024553f9a48e5a15ca941d76172e29cd31c313c038f89319a1'
    },
    '0.9.167': {
        'full_map.js': '5829597c7594524cfd98265b79d28001de01d37ac5a1eab953fcedff20b095c2',
        'app.js': 'ad0aec82d63cdf42b17f92080c00a48650bfd8c82c839648e9328da773e6b092'
    },
    '0.10.3': {
        'full_map.js': '5829597c7594524cfd98265b79d28001de01d37ac5a1eab953fcedff20b095c2',
        'app.js': '0fe397dc2f97402ae3b6691fb54c4746976dd1d3288c50c597d94fa4ca0ec892'
    },
    '0.10.4': {
        'full_map.js': '6f7cfd984f2e6de0b37b030a721e35eb93a2c037a3aaf797c86bfd753b173d29',
        'app.js': '987b3cff68ec608fd2ce38b1de865df990dd024b4524a98087a286b05258a83d'
    },
    '0.10.5': {
        'full_map.js': '6f7cfd984f2e6de0b37b030a721e35eb93a2c037a3aaf797c86bfd753b173d29',
        'app.js': '987b3cff68ec608fd2ce38b1de865df990dd024b4524a98087a286b05258a83d'
    },
    '0.10.6': {
        'full_map.js': '67fd93ab981b80bbf2413d4532dd55124379ac4310a858d4c5f4b43101182515',
        'app.js': '6a99a20f688a92b48579ef82d62e19133c3c9d5f9c883d016fdc46d88ca9402a'
    },
    '0.10.7': {
        'full_map.js': '67fd93ab981b80bbf2413d4532dd55124379ac4310a858d4c5f4b43101182515',
        'app.js': '0ece1430526d724462bf48a329ff9fe9768d43dccf3f8819240f8f21a288dc57'
    },
    '0.11.0': {
        'full_map.js': '71005f3770b148f4477e6eac41ff8f20619a26d5da49fc0dd7834f93d249ba24',
        'app.js': '191715ee60166274af38d3b0ab3781ee750086bb28db43d731165ba5db957476'
    }
};
function hashesFor(version) {
    return Object.prototype.hasOwnProperty.call(releases, version) ? releases[version] : null;
}
function once(text, anchor, next) {
    if (text.split(anchor).length !== 2) throw new Error('Unrecognized anchor: ' + anchor);
    return text.replace(anchor, () => next);
}

function transformApp(text) {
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
    text = once(text, '            fuelWatch(false);', '            if (keeperExtras) keeperExtras.stop();\n            fuelWatch(false);');
    const widget = "        const wd = fullWidget(full.alert ? 'tyres' : full.page, real);";
    text = once(text, widget, [
        "        const extra = keeperExtras && keeperExtras.widget(full.alert ? null : full.page, diag, () =>",
        "            !!full.map && !full.map.cr.quarantine && !full.alert && !camShows() && !call.busy() &&",
        "            !more.left() && settings.get('clusterFull') === true && ctl.clusterOn() === true &&",
        "            !!ctl.renderStatus && ctl.renderStatus.state === 'showing' && !car.data().demo);",
        "        const wd = extra || fullWidget(full.alert ? 'tyres' : full.page, real);"
    ].join('\n'));
    text = once(text, 'edge: edgeOf(settings), bites:', 'keeperLayout: keeperExtras && keeperExtras.layout(), edge: edgeOf(settings), bites:');
    return once(text, "rpm: screenShown || has('rpm') || power || guess || auto,",
        "rpm: screenShown || has('rpm') || power || guess || auto || fullPage('keeperHealth') || fullPage('keeperDpf'),");
}

// Recognize exact pre-alert, alert and 0.6.23 builds for in-place upgrades.
// The caller authenticates the saved original against the release pair first.
function isPrevious(name, original, current) {
    const source = original.toString('utf8');
    if (name === 'full_map.js') {
        const map = transformMap(source);
        return current.equals(Buffer.from(map)) || current.equals(Buffer.from(nightMap(map)));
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
    const anchor = "    else if (page === 'power') drawPower(cv, d.power || {});";
    return once(layout.transform(text), anchor,
        "    else if ((page === 'keeperHealth' || page === 'keeperDpf') && typeof d.keeperDraw === 'function') d.keeperDraw(cv);\n" + anchor) +
        '\nmodule.exports.keeperCards = true;\n';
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
    text = once(text, "        if (this.hosted !== (cam ? 'cam' : 'map')) {", [
        "        const quiet = w.keeperNight === true && !w.cam && !w.alert && !w.checkControl && !this.cr.quarantine;",
        "        const hostMode = cam ? 'cam' : quiet && this.cr.ready && this.cr.hostHide && this.cr.hostLayers ? 'night' : 'map';",
        "        if (this.keeperQuiet !== quiet) {",
        "            this.glow = this.wlast = this.drawn = null;",
        "            this.keeperQuiet = quiet;",
        "        }",
        "        if (quiet) w = Object.assign({}, w, {page:'none', widget:null, song:null, oil:null, coolant:null,",
        "            soc:null, grid:false, sketch:null, dest:null});",
        "        if (this.hosted !== hostMode) {"
    ].join('\n'));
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
    text = once(text, "        this.cr.on('ready', () => this._draw());", [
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
        '            this._draw();',
        '        });'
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

function hash(data) { return crypto.createHash('sha256').update(data).digest('hex'); }
function build(name, original, version) {
    const hashes = hashesFor(version);
    if (!hashes || hash(original) !== hashes[name]) throw new Error('Unknown original ' + name);
    const text = original.toString('utf8');
    const next = name === 'app.js' ? withNightFeedback(nightApp(withRegen(transformApp(text)))) :
        withHostFeedback(nightMap(transformMap(text)));
    new vm.Script(next, { filename: name });
    return Buffer.from(next, 'utf8');
}
module.exports = { hashesFor, hash, build, isPrevious };
