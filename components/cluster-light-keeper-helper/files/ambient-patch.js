'use strict';

// Exact Ambient Config build from the offline replay. Only control.js changes.
// The host still owns its scenes, notifications and all communication with the car.
const crypto = require('crypto');
const vm = require('vm');
const originals = Object.freeze({
    'control.js':'2dc4559f1cd44a09fc23426e293f6505d434dda321be88461f03089bd67eb5bc'
});
const dependencies = Object.freeze({
    'app.js':'17d536cc5b0baa23f51667ae390846c73e5b38451a825b0e3f25566808afca18',
    'lights.js':'e2f186e0e0dd6fd80bf455f6251dfb22801eb7e26df1e154ed3a8b208218e92a',
    'lin.js':'88af676f2cc0ed9230ff0b06cd3dc8a8bfa718b7c90f00951971cc97a736daa0',
    'scenes.js':'4488a249d8fc309d4d3695862c98759a9844be42339815ea35ab9080acedecb2'
});
const hashesFor = version => version === '2.8.24' ? originals : null;
const dependencyHashesFor = version => hashesFor(version) && dependencies;
const hash = data => crypto.createHash('sha256').update(data).digest('hex');

// This function is copied verbatim into the unprivileged host. Never evaluate
// the host in the keeper. Reuse its existing 300 ms poll and day/night dimmer.
function keeperAmbientNight(c, phase) {
    const now = Date.now();
    let share, session = 0;
    if (phase !== 'stop') {
        try {
            share = require('/var/opt/mgu-cluster-light-keeper/current/night-share.js');
            session = share.read(now);
        } catch (_) { /* no reader: normal lighting */ }
    }
    const active = session > 0 && !c._away;
    let state = 'waiting';
    try {
        if (active !== !!c._keeperNight) {
            c._keeperNight = active;
            c.night(null);
        }
        if (!session || phase === 'start') return;
        const l = c.lights;
        if (active && !l._stopped && !l._holds.size) {
            if (l.error || l._pauseTill > now) state = 'error';
            else if (!l.scene) state = 'stock';
            else if (l._dim === 0 && !(l._overs && l._overs.size) && !(l._flash && now < l._flash.until)) {
                // Acknowledged by the host, not a physical sensor reading.
                const targets = l.lights.filter(light => !l.carOwns(light));
                if (targets.length && targets.every(light => {
                    const last = l._last.get(light);
                    return last && last.bright === 0 && now >= last.at && now - last.at < last.hold * 1000;
                })) state = 'dim';
            }
        }
    } catch (_) { state = 'error'; }
    if (session) {
        try { share.ack('ambient', session, state, Date.now()); } catch (_) { /* feedback is optional */ }
    }
}

// Insertions leave the stock paths intact. dim(0) is Ambient Config's own
// daytime-dark path; Lights.at() still prioritizes warnings and car-owned lamps.
const edits = [
    ['    start() {', "    start() {\n        keeperAmbientNight(this, 'start');"],
    ['setInterval(() => this._flashFile(), 300)', 'setInterval(() => { keeperAmbientNight(this); this._flashFile(); }, 300)'],
    ['    stop() { clearInterval(this._poll);', "    stop() { clearInterval(this._poll); keeperAmbientNight(this, 'stop');"],
    ['this.lights.dim(day &&', 'this.lights.dim(this._keeperNight ? 0 : day &&'],
    ['module.exports = { Control,', keeperAmbientNight.toString().replace(/\r\n/g, '\n') + '\n\nmodule.exports = { Control,']
];
function transform(bytes, reverse) {
    let source = bytes.toString('utf8');
    for (const [before, after] of edits) {
        const match = reverse ? after : before;
        if (source.split(match).length !== 2) throw Error('Unexpected ambient source');
        source = source.replace(match, () => reverse ? before : after);
    }
    return Buffer.from(source, 'utf8');
}
function build(name, original, version) {
    const hashes = hashesFor(version);
    if (!hashes || name !== 'control.js' || !Buffer.isBuffer(original) || hash(original) !== hashes[name])
        throw Error('Unknown Ambient Config source');
    const patched = transform(original, false);
    new vm.Script(patched.toString('utf8'), {filename:name});
    return patched;
}
function restore(name, patched, version) {
    if (!Buffer.isBuffer(patched)) throw Error('Invalid Ambient Config source');
    const original = transform(patched, true);
    if (!build(name, original, version).equals(patched)) throw Error('Unexpected ambient patch');
    return original;
}
module.exports = {hashesFor, dependencyHashesFor, hash, build, restore};
