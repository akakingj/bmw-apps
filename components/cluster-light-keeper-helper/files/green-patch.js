'use strict';

// Compile only into an exact, replayed GreenLight implementation. All code
// inserted below is bundled with THE 7. We never import the installed app.
const crypto = require('crypto');
const path = require('path');
const checkout = path.basename(path.dirname(__dirname)) === 'cluster-light-keeper-helper';
const {requestPoc} = require('./mini-client');
const pocRequest = checkout ? require('../../../apps/cluster_light_keeper/poc-request') : require('./poc-request');

// These functions are embedded in green_light.js and run as Cluster Functions,
// never as the privileged background check. The receipt is diagnostic only.
function greenReceipt(token, result, route) {
    try {
        const entry = {token, result, route, pid:process.pid, at:Math.floor(Date.now()/1000)};
        require('fs').writeFileSync(__dirname + '/../../data/the7-green.json', JSON.stringify(entry), {mode:0o600});
    } catch (_) { /* playback must not depend on diagnostic storage */ }
}
async function automaticPoc(host, token) {
    const session = host.timer, event = host.lastGo, start = Date.now();
    const active = () => {
        const speed = host.speed(), age = Date.now() - start;
        return session && host.timer === session && host.lastGo === event && age >= 0 && age < 1200 &&
            host.state && host.state.go && Number.isFinite(speed) && speed >= 0 && host._slow();
    };
    if (!active()) return;
    let speedWatch, low, sent = false;
    try {
        // The dashboard speed has no timestamp. Ask for a new observation
        // for this event only; never start a poller or act on a late answer.
        speedWatch = await host.signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
            statusCarSpeed2(value) {
                const raw = value && value.speedVehicleCentreOfGravity;
                low = Number.isFinite(raw) && raw >= 0 && raw <= 640;
            }
        }, host.log);
        for (let i=0; i<10 && low === undefined && active(); ++i)
            await new Promise(resolve => setTimeout(resolve, 90));
        if (!low || !active()) return greenReceipt(token, 'blocked');
        // Use the same player, app identity and PLAYING confirmation as Test gong.
        // Once the helper has received any request never try a second player.
        const playback = await requestPoc(start, () => low && active());
        if (playback !== 'offline') return greenReceipt(token, playback, 'preview-poc');
        if (!active() || !low) return greenReceipt(token, 'blocked');
        if (!host.gong) host.gong = await host.signals.proxy(GONG, '1');
        const proxy = host.gong;
        if (!proxy || (proxy.isAvailable && !proxy.isAvailable())) return greenReceipt(token, 'unavailable');
        if (!active() || !low) return greenReceipt(token, 'blocked');
        host.gongHandle = (host.gongHandle + 1) & 255;
        sent = true;
        await host.signals.call(proxy, 'requestGong', pocRequest(host.gongHandle), 1150);
        // This app may call requestGong but cannot subscribe to PLAYING.
        greenReceipt(token, 'requested', 'direct-poc');
    } catch (_) {
        greenReceipt(token, sent ? 'unconfirmed' : 'unavailable', 'direct-poc');
    } finally {
        if (speedWatch && speedWatch.shutdown) await speedWatch.shutdown();
    }
}

// The three exact originals in the Store archives. Digest and version must
// both match. Display compatibility is intentionally a separate decision.
const versions = new Set([
    '0.9.162','0.9.163','0.9.166','0.9.167','0.10.3','0.10.4','0.10.5','0.10.6','0.10.7',
    '0.11.0','0.12.0','0.12.1','0.13.0','0.13.1','0.13.2','0.14.0','0.14.1','0.15.0',
    '0.15.1','0.15.2','0.15.3','0.15.4','0.15.5','0.15.6','0.16.0','0.17.0','0.17.1',
    '0.17.2','0.18.0','0.18.1','0.18.2','0.18.3','0.18.4'
]);
const hashes = [
    'a5fecc952d606cf151033b336049b910ea4003c51d123e430bf76cd826c949b0',
    '8976e33fe64b8e6980127e3b3540d9a6cf65df85c673a5241961e4a52fad3358',
    'f3b523f5410a41956901f7cee0abcf9616733f3268aa79a22300114c616ad24d'
];
function family(v) {
    if (!versions.has(v)) return -1;
    const [,minor,fix] = v.split('.').map(Number);
    if (minor === 18 || v === '0.17.2') return 2;
    return minor > 15 || (minor === 15 && fix > 0) ? 1 : 0;
}
const numeric = 'const GONG_CALL = { location: 0, identifier: 208, duration: 0, type: 16, distance: 0, angle: 0 };';
const sample = numeric.replace('0, type: 16', "'SINGLE', type: 'SAMPLE_GONG'");
const declarations = [numeric, numeric.replace('duration: 0', "duration: '0'"), sample];
const stockGuard = 'if (!this.gong || !this.signals.call) return;';
const call = "this.signals.call(this.gong, 'requestGong', Object.assign({ handle: this.gongHandle }, GONG_CALL), 2500)";
const stockBody = [stockGuard, 'this.gongHandle = (this.gongHandle + 1) & 255;',
    'Promise.resolve(' + call + ')'].join('\n        ');

// Recognise previously shipped wrappers only for migration. None of their
// fallbacks is present in the new event path or in the restored backup.
function legacyBody(prefix, condition, guard) {
    return stockBody.replace(stockGuard, guard || stockGuard).replace('Promise.resolve(' + call + ')',
        'Promise.resolve((() => { ' + prefix + 'const fallback = () => ' + condition + call +
        "; let clip; try { clip = require('/var/opt/mgu-cluster-light-keeper/current/mini-client.js'); } " +
        'catch (_) { return fallback(); } return clip.play(fallback); })())');
}
const timer = 'const session = this.timer; if (!session) return; ';
const oldBodies = [legacyBody('', ''), legacyBody(timer, 'this.timer === session && '),
    legacyBody(timer, 'this.timer === session && this.gong && this.signals.call && this._slow() && ', 'if (!this.timer) return;')];
const start = '    async start() {';
const hooked = start + '\n        listenGreen(this, THE7_GREEN, "/run/mgu-cluster-light-keeper-green", "/run/mgu-cluster-light-keeper-green-reply");';
const direct = 'automaticPoc(this, THE7_GREEN)';
function runtime(token) {
    return ["const THE7_GREEN = '" + token + "';", pocRequest, requestPoc, greenReceipt, automaticPoc,
        "greenReceipt(THE7_GREEN, 'loaded');"].join('\n').replace(/\r\n/g, '\n');
}
function build(version, text, token) {
    const n = family(version);
    if (n < 0 || !/^[a-f0-9]{24}$/.test(token)) return null;
    const tagged = /^const THE7_GREEN = '([a-f0-9]{24})';$/m.exec(text);
    let original = text;
    if (tagged) {
        // 0.8.23–0.9.1: only accept the exact shipped direct-player block.
        // Replace its per-install nonce for hashing and issue a new one on upgrade.
        const end = "greenReceipt(THE7_GREEN, 'loaded');";
        const previous = text.slice(tagged.index, text.indexOf(end, tagged.index) + end.length);
        const digest = crypto.createHash('sha256').update(previous.replace(tagged[1], '0'.repeat(24))).digest('hex');
        if (digest === 'c968782d7ab8b4e918e12d6e1245f357793929d760dc6adc3c916f5699f42631') {
            original = text.replace(previous, declarations[n]).replace(direct, stockBody);
        } else if (digest === 'afa9473a3eafc46bd284770de08008a453f502a1f72cd6b3beda504e98fdaf82') {
            // 0.9.2 included an alert-only restart listener. Remove it on migration.
            original = text.replace(previous, declarations[n]).replace(direct, stockBody).replace(hooked, start);
        } else {
            token = tagged[1];
            original = text.replace(runtime(token), declarations[n]).replace(direct, stockBody);
        }
    } else {
        for (const def of [sample, sample.replace("'SAMPLE_GONG'", "'POC'")])
            original = original.replace(def, declarations[n]);
        for (const body of oldBodies) original = original.replace(body, stockBody);
    }
    if (crypto.createHash('sha256').update(original).digest('hex') !== hashes[n]) return null;
    const next = original.replace(declarations[n], () => runtime(token)).replace(stockBody, direct);
    if (!next.includes(direct)) return null;
    return {original, next, token};
}

module.exports = {build};
