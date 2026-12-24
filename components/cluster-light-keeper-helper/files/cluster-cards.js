'use strict';

// Runs inside Cluster Functions, never in the privileged timer. No polling
// timer: the host drives the visible widget and the optional background alerts.
const fs = require('fs');
const { config } = require('./cluster-preferences');
const HEALTH = 'keeperHealth', DPF = 'keeperDpf';
const STATUS = '/var/opt/mgu-cluster-light-keeper/status.json';
const STATUS_MS = 3000, BATTERY_MS = 5000, DPF_MS = 10000, DWELL_MS = 800, RPM_MS = 2500;

function readSettings() {
    if (fs.statSync(STATUS).size > 4096) return null;
    const s = JSON.parse(fs.readFileSync(STATUS, 'utf8'));
    return s.display && s.display.phase === 'ready' ? s.display.config : null;
}

function create(options) {
    const opt = options || {}, clock = opt.clock || Date.now;
    let prefs, checked, runningAt = null, page = null, entered = 0, ticket = 0, busy = false;
    const last = Object.create(null);
    let result = null, received = 0, shared = null, checkedAt = null;
    const readShared = opt.shared || require('./battery-share').read;
    // Night Panel has its own short-lived opt-in. The layout preference still
    // gates all optional pages and diagnostic sampling, including DPF alerts.
    const share = require('./night-share');
    const readNight = opt.readNight || share.read, ackNight = opt.ackNight || share.ack;
    let lease = 0, checkedNight, reportedAt, reportedLease;
    function night() {
        const now = clock();
        if (checkedNight === undefined || now < checkedNight || now - checkedNight >= 100) {
            checkedNight = now;
            try { lease = readNight(now); } catch (_) { lease = 0; }
        }
        return Number.isSafeInteger(lease) && lease > 0;
    }
    // Driven by the existing panel tick. A failed feedback write cannot hold
    // a map hidden or interrupt a redraw during a warning.
    function nightFeedback(state) {
        if (!night()) return;
        const now = clock();
        if (lease === reportedLease && now >= reportedAt && now - reportedAt < 400) return;
        reportedAt = now;
        reportedLease = lease;
        try { ackNight('cluster', lease, state, now); } catch (_) {}
    }
    let regen;
    function attachRegen(hud, diag, api, env, log) {
        regen = require('./regen-host').attach({hud, diag, api, env, log, clock, layout, running});
        return regen;
    }
    function stop() {
        if (page) ticket++;
        page = null; result = null; shared = checkedAt = null;
    }
    function layout() {
        const now = clock();
        if (!prefs || now < checked || now - checked >= STATUS_MS) {
            checked = now;
            try { prefs = config((opt.settings || readSettings)()); }
            catch (_) { prefs = config(null); }
            if (!prefs.enabled || (page === HEALTH && !prefs.health) || (page === DPF && !prefs.dpf)) stop();
        }
        return prefs.enabled ? prefs : null;
    }
    function pages() {
        const p = layout(), list = [];
        if (p && p.health) list.push(HEALTH);
        if (p && p.dpf) list.push(DPF);
        return list;
    }
    function signals(host) {
        // Observe the existing RPM callback. A speed, clock or temperature
        // update cannot make a stopped or stale engine look alive.
        return { watch(iface, id, fields, log, opts) {
            if (iface === 'de.bmw.infotainment.vehicle.CDS' && fields.statusEngineSpeed2) {
                const original = fields.statusEngineSpeed2;
                fields = Object.assign({}, fields, { statusEngineSpeed2(v) {
                    const raw = v && v.actualValueRPMEngineCrankshaft;
                    runningAt = Number.isInteger(raw) && raw >= 1600 && raw < 65535 ? clock() : null;
                    return original(v);
                }});
            }
            return host.watch(iface, id, fields, log, opts);
        }};
    }
    function running() {
        const age = clock() - runningAt;
        return runningAt !== null && age >= 0 && age < RPM_MS;
    }
    async function sample(key, diag, allowed) {
        const id = ticket;
        const active = () => ticket === id && page === key && running() && allowed() === true;
        busy = true;
        try {
            const read = key === HEALTH ? (opt.health || require('./batteries').readBatteries) :
                (opt.dpf || require('./dpf-feed').readDpf);
            const data = await read(diag, active);
            if (active()) { result = data; received = clock(); }
        } catch (_) {
            if (ticket === id) result = null;
        } finally { busy = false; }
    }
    function widget(key, diag, allowed) {
        if ((key !== HEALTH && key !== DPF) || !pages().includes(key) || !allowed()) {
            stop(); return null;
        }
        const now = clock();
        if (key !== page || now < entered) { stop(); page = key; entered = now; }
        const live = running();
        if (key === HEALTH && live) {
            if (checkedAt === null || now < checkedAt || now-checkedAt >= 250) {
                checkedAt = now;
                shared = readShared(now);
            }
            if (shared) {
                // Invalidate any outstanding local read. Don't let its late
                // reply replace the monitor's sample when the page closes.
                if (busy) ticket++;
                result = null;
                const data = shared.data;
                return {key:[key, data || 'Waiting for monitor'],
                    data:{keeperDraw:cv => draw(cv, key, data, 'Waiting for monitor')}};
            }
        } else { shared = checkedAt = null; }
        const period = key === HEALTH ? BATTERY_MS : DPF_MS;
        const due = last[key] === undefined || now < last[key] || now - last[key] >= period;
        if (!live || !diag || diag.available === false) {
            result = null; if (busy) ticket++;
        } else if (!busy && now - entered >= DWELL_MS && due) {
            last[key] = now;
            sample(key, diag, allowed);
        }
        if (now < received || now - received > 15000) result = null;
        const flags = key === DPF && result && regen && regen.flags();
        const values = flags ? Object.assign({}, result, {
            regen: flags.active ? 'ACTIVE' : flags.requested ? 'REQUESTED' : 'NOT DETECTED'
        }) : result;
        const msg = !live ? 'Waiting for engine' : !diag || diag.available === false ? 'Diagnostics unavailable' :
            !busy && !due && !values ? 'Waiting for next reading' : 'Reading...';
        return { key: [key, values || msg], data: { keeperDraw: cv => draw(cv, key, values, msg) } };
    }
    return { layout, pages, signals, stop, widget, attachRegen, night, nightFeedback };
}

function value(n, decimals, unit, signed) {
    if (!Number.isFinite(n)) return '--';
    if (Math.abs(n) < 0.5 * Math.pow(10, -decimals)) n = 0;
    return (signed && n > 0 ? '+' : '') + n.toFixed(decimals) + unit;
}
function elapsed(minutes) {
    if (!Number.isFinite(minutes)) return '--';
    const m = Math.round(minutes);
    return m >= 60 ? Math.floor(m / 60) + ' h ' + m % 60 + ' min' : m + ' min';
}
function draw(cv, key, data, message) {
    const blue = '#7ed5ff', white = '#f7fbff', muted = '#b7c8db', warm = '#ffb865';
    const label = (s, x, y, size, color, align, max) => {
        const o = { literal:true, font:'bold', align:align || 'left' };
        const fit = Math.min(size, Math.floor(size * (max || 356) / Math.max(1, cv.textWidth(s, size, o))));
        cv.text(s, x, y, fit, color, o);
    };
    const row = (name, s, y, color) => {
        label(name, 55, y, 24, color || muted, 'left', 148);
        label(s, 395, y, 30, color || white, 'right', 179);
    };
    const battery = key === HEALTH;
    cv.roundRect(32, 75, 386, 342, 22, [6, 14, 25, 222]);
    const old = battery && data && data.historical;
    label(old ? '12 V - LAST READING' : battery ? '12 V BATTERIES' : 'DPF REGENERATION',
        55, 119, 26, old ? warm : blue);
    cv.fillRect(55, 134, 340, 2, [117, 160, 201, 98]);
    if (!data) { label(message, 225, 264, 28, muted, 'center'); return; }
    if (battery) {
        const main = data.main || {}, aux = data.aux || {};
        label('Main charge', 55, 190, 26, muted);
        label(value(main.soc, 0, '%'), 395, 193, 47, white, 'right');
        row('Main voltage', value(main.volts, 2, ' V'), 234);
        const amps = Number.isFinite(main.amps) ? Math.abs(main.amps) : null;
        const direction = amps === null ? 'Current' : amps < 0.10 ? 'Balanced' :
            main.amps < 0 ? 'Charging' : 'Discharging';
        const ink = direction === 'Charging' ? '#8fd9ac' : direction === 'Discharging' ? '#ffbc68' : white;
        row(direction, value(amps, 2, ' A'), 275, ink);
        cv.fillRect(55, 295, 340, 1, [117, 160, 201, 98]);
        row('Aux circuit', value(aux.volts, 2, ' V'), 338);
        row('Aux DC/DC', value(aux.amps, 2, ' A', true), 383);
    } else {
        const hot = data.regen && data.regen !== 'NOT DETECTED' && data.regen !== 'INACTIVE';
        label(data.regen || 'Status unknown', 55, 179, 30, hot ? warm : white);
        row('Soot', value(data.sootG, 1, ' g'), 220);
        row('Exhaust', value(data.tempC, 0, '\u00b0C'), 260);
        row('Since regen', value(data.sinceKm, 0, ' km'), 300);
        row('To avg. interval', value(data.nextKm, 0, ' km'), 342);
        row('Est. time', elapsed(data.nextMin), 382);
    }
}
module.exports = { create, draw };
