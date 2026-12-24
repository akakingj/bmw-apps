'use strict';

// Packaged alongside the exact DPF Monitor decoder, verified DDE list and estimates.
// The host owns the single TASU proxy and determines whether the DPF card is live.
const D = require('./dpf');
const C = require('./catalog');
const ECU = 0x12;
const LIVE_MS = 15000;
const STATS_MS = 45000;
const READ = { maxRetries: 0, callTimeoutMs: 750, pendingTimeoutMs: 900, hardTimeoutMs: 1000 };
const SAMPLES = ['44BE', '4502', '44EF', '44BF', '44C7', '44B7', '44BB', '467E'];
const feeds = new WeakMap();
const empty = () => ({ sootG: null, tempC: null, regen: null, sinceKm: null, nextKm: null, nextMin: null });

function receive(feed, u) {
    if (!u || u[0] !== 0x62 || u.length < 4 || u.length > 32 ||
        !u.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return;
    const id = ((u[1] << 8) | u[2]).toString(16).toUpperCase();
    const now = Date.now();
    if (id === 'F150') {
        if (u.length < 6) return;
        const variant = Buffer.from(u.slice(3, 6)).toString('hex').toUpperCase();
        if (variant !== feed.variant) {
            feed.records = {};
            feed.history = [];
            feed.temperature = '4502';
        }
        feed.variant = variant;
        return;
    }
    if (!C.variants[feed.variant] || SAMPLES.indexOf(id) === -1) return;
    const value = D.decode(id, u);
    if (!value.ok) {
        delete feed.records[id];
        return;
    }
    feed.records[id] = { ok: true, at: now, value: value.value };
    if (id === '44BE') {
        const last = feed.history[feed.history.length - 1];
        if (last && (now < last.t || now - last.t > 30000)) feed.history = [];
        if (!feed.history.length || now - last.t >= 5000) {
            feed.history.push({ t: now, soot: value.value });
            feed.history = feed.history.slice(-61);
        }
    }
}

function createFeed(diag) {
    const feed = { variant: null, temperature: '4502', records: {}, history: [], watchUntil: 0, nextRead: 0 };
    // TASU also broadcasts DPF Monitor's live replies. Reuse those, never saved
    // history or demo values. This observer never starts work or sends a request.
    if (typeof diag.on === 'function') diag.on('frame', (f) => {
        if (f.ecu === ECU && Date.now() <= feed.watchUntil) receive(feed, f.uds);
    });
    feeds.set(diag, feed);
    return feed;
}

function snapshot(feed) {
    const result = empty();
    if (!C.variants[feed.variant]) return result;
    const now = Date.now();
    function value(id) {
        const r = feed.records[id];
        return D.fresh(r, now, C.records[id].live ? LIVE_MS : STATS_MS) ? r.value : null;
    }
    result.sootG = value('44BE'); // never present the simulated soot channel as measured soot
    result.tempC = value('4502');
    if (result.tempC === null) result.tempC = value('44EF');
    result.sinceKm = value('44BF');
    if (result.sinceKm > 10000) result.sinceKm = null;
    if (result.sootG === null || result.tempC === null) return result;
    // Reuse live replies from the monitor or alert watcher without issuing additional reads.
    const flags = C.variants[feed.variant] === 'D83BX7C0' &&
        D.regenFlags(feed.records['44BB'], feed.records['467E'], now);
    const state = flags || D.regenState(null, result.tempC, D.trend(feed.history, 5));
    result.regen = flags ? (flags.active ? 'ACTIVE' : flags.requested ? 'REQUESTED' : 'INACTIVE') : state.text;
    const next = D.nextRegenEstimate({ active: state.active, requested: state.requested, distanceSinceKm: result.sinceKm,
        averageIntervalKm: value('44C7'), operatingSeconds: value('44B7') });
    if (next.ready) {
        result.nextKm = next.remainingDistance;
        result.nextMin = next.etaMinutes;
    }
    return result;
}

async function readDpf(diag, active) {
    const enabled = () => diag && diag.available !== false && typeof active === 'function' && active() === true;
    if (!enabled()) return empty();
    const feed = feeds.get(diag) || createFeed(diag);
    const start = Date.now();
    feed.watchUntil = start + LIVE_MS;
    if (feed.busy || start < feed.nextRead) return snapshot(feed);
    feed.busy = true;
    feed.nextRead = start + 5000;
    try {
        // Only one named ECU, no discovery/session, no retries. Refresh the slow
        // counters less frequently than the two changing live values.
        let sent = false;
        for (const id of ['F150', '44BE', feed.temperature, '44BF', '44C7', '44B7']) {
            if (id === 'F150' && feed.variant) continue;
            if (id !== 'F150' && !C.variants[feed.variant]) break;
            const maxAge = id === '44C7' ? 30000 : id === '44BF' || id === '44B7' ? 25000 : 5000;
            if (D.fresh(feed.records[id], Date.now(), maxAge)) continue;
            if (sent) await new Promise((resolve) => setTimeout(resolve, 120));
            if (!enabled()) return empty();
            if (Date.now() - start > 4000) break;
            const did = parseInt(id, 16);
            const bytes = [did >> 8, did & 255];
            const match = (u) => (u[0] === 0x62 && u[1] === bytes[0] && u[2] === bytes[1]) ||
                (u[0] === 0x7F && u[1] === 0x22);
            sent = true;
            const response = await diag.physical(ECU, 0x22, bytes, 750, match, READ);
            if (!enabled()) return empty();
            if (!response || !match(response)) break;
            if (response[0] === 0x7F) {
                delete feed.records[id];
                if (response[2] !== 0x31) break;
                if (id === '4502') feed.temperature = '44EF';
                continue;
            }
            receive(feed, response);
        }
    } catch (_) {
        // A busy or unavailable shared transport never warrants another attempt here.
    } finally { feed.busy = false; }
    return enabled() ? snapshot(feed) : empty();
}

module.exports = { readDpf };
