'use strict';

// Only the original TheoneLT83 builds checked in the offline replay are eligible.
// No settings, paths or source text from the UI are interpolated into the hooks.
const crypto = require('crypto');
const vm = require('vm');
const layout = require('./cluster-layout');
const hashes = {
    'full_map.js': '053c8678e6d6e6dc3741b3174db38221ed2eb1322c69b281aed336e73adec782',
    'app.js': '52595fe3132b26c5f3f5fdbc4e5590c7519441ff07126b2d71c8fbb1baeffaea'
};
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

function transformMap(text) {
    const anchor = "    else if (page === 'power') drawPower(cv, d.power || {});";
    return once(layout.transform(text), anchor,
        "    else if ((page === 'keeperHealth' || page === 'keeperDpf') && typeof d.keeperDraw === 'function') d.keeperDraw(cv);\n" + anchor) +
        '\nmodule.exports.keeperCards = true;\n';
}

function hash(data) { return crypto.createHash('sha256').update(data).digest('hex'); }
function build(name, original) {
    if (!hashes[name] || hash(original) !== hashes[name]) throw new Error('Unknown original ' + name);
    const text = original.toString('utf8');
    const next = name === 'app.js' ? transformApp(text) : transformMap(text);
    new vm.Script(next, { filename: name });
    return Buffer.from(next, 'utf8');
}
module.exports = { hashes, hash, build };
