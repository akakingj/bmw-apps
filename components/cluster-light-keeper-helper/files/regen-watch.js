'use strict';

// Hosted by Cluster Functions' existing display tick. No timer, wakeup, session
// changes or retry loop. Only the D83's individual read-only records are used.
const D = require('./dpf');
const C = require('./catalog');
const ECU = 0x12, POLL = 5000, BACKOFF = 30000, FRESH = 12000, REUSE = 2500;
const BANNER = 6000, REARM = 90000;
const OPTS = { maxRetries: 0, callTimeoutMs: 750, pendingTimeoutMs: 850, hardTimeoutMs: 900 };

// Latch each phase, not each sample. A brief interruption can take the DDE
// back to "requested"; it must not replay either banner or imply success.
function cycle() {
    let phase = null, last = null, lastActive = null, quiet = null;
    let baseline = null, status = null, notice = null, until = 0;
    function hide() {
        status = null;
        notice = quiet = null;
    }
    function forget() {
        hide();
        phase = baseline = lastActive = last = null;
    }
    function announce(next, now) {
        phase = notice = next;
        until = now + BANNER;
    }
    function sample(flags, now, observedAt) {
        if (last !== null && (now < last || now - last >= REARM)) forget();
        if (last !== null && now - last > FRESH) hide();
        last = observedAt;
        status = flags;
        if (flags.active) {
            quiet = null;
            lastActive = now;
            if (phase !== 'active') announce('active', now);
            return baseline === null;
        }
        if (notice === 'active') notice = null;
        if (flags.requested) {
            quiet = null;
            if (!phase) announce('requested', now);
        } else {
            if (notice === 'requested') notice = null;
            if (quiet === null) quiet = now;
            if (now - quiet >= REARM) phase = lastActive = baseline = null;
        }
        if (lastActive === null || now - lastActive > REARM) baseline = null;
        return baseline !== null;
    }
    function count(value, now) {
        if (!status) return;
        if (status.active) baseline = value;
        else if (baseline !== null && value !== baseline) {
            // A reset or jump is not confirmation of this particular cycle.
            if (value === baseline + 1) announce('complete', now);
            baseline = null;
        }
    }
    function current(now, priority) {
        if (last === null || now < last || now - last > FRESH) hide();
        if (priority || now >= until) notice = null;
        return priority || !status ? null : { active: status.active, requested: status.requested, notice };
    }
    return { sample, count, current, hide, forget };
}

function create(options) {
    const clock = (options && options.clock) || Date.now;
    const state = cycle();
    let source = null, bus = null, permitted = null, variant = null, cache = {};
    let next = 0, counterDue = 0, lastTick = null, ticket = 0, busy = false;

    function enabled() {
        return bus && bus.available !== false && permitted && permitted() === true;
    }
    function stop() {
        if (bus && typeof bus.removeListener === 'function') bus.removeListener('frame', frame);
        ticket++;
        bus = permitted = null;
        cache = {};
        state.hide();
    }
    function receive(u) {
        if (!u || u[0] !== 0x62 || u.length < 3 || u.length > 32 ||
            typeof u.every !== 'function' || !u.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return false;
        const id = ((u[1] << 8) | u[2]).toString(16).toUpperCase();
        if (id === 'F150') {
            if (u.length < 6) return false;
            const code = Buffer.from(u.slice(3, 6)).toString('hex').toUpperCase();
            if (variant !== code) {
                state.forget();
                cache = {};
                variant = code;
            }
            return true;
        }
        if (C.variants[variant] !== 'D83BX7C0' || !['44BB', '467E', '44B8'].includes(id)) return false;
        const parsed = D.decode(id, u);
        if (!parsed.ok || parsed.raw === Math.pow(256, parsed.bytes) - 1) {
            delete cache[id];
            // A passive error can arrive between ticks. Immediately retire the
            // icon rather than displaying a superseded good flag for 5 seconds.
            if (id !== '44B8') state.hide();
            return false;
        }
        cache[id] = { ok: true, at: clock(), value: parsed.value };
        return true;
    }
    // TASU forwards other readers' live frames. Never use saved or demo values.
    function frame(f) {
        if (f && f.ecu === ECU && enabled()) receive(f.uds);
    }

    async function poll(start, id) {
        const valid = () => id === ticket && enabled() && clock() >= start && clock() - start < 4000;
        async function read(key) {
            if (!valid()) return false;
            if (D.fresh(cache[key], clock(), REUSE)) return true;
            const number = parseInt(key, 16);
            const bytes = [number >> 8, number & 255];
            const match = (u) => u && ((u[0] === 0x62 && u[1] === bytes[0] && u[2] === bytes[1]) ||
                (u[0] === 0x7f && u[1] === 0x22));
            const response = await bus.physical(ECU, 0x22, bytes, 750, match, OPTS);
            return valid() && match(response) && receive(response);
        }
        try {
            if (!variant && !(await read('F150'))) throw Error('No DDE identifier');
            if (C.variants[variant] !== 'D83BX7C0') return;
            if (!(await read('44BB')) || !(await read('467E'))) throw Error('No DPF flags');
            const req = cache['44BB'], mode = cache['467E'];
            const flags = D.regenFlags(req, mode, clock());
            if (!flags || !valid()) throw Error('Stale DPF flags');
            const needCounter = state.sample(flags, clock(), Math.min(req.at, mode.at));
            if (!needCounter || clock() < counterDue) return;
            // Do not suppress a valid active icon if only the count is missing.
            // A cached count from the prior poll cannot prove completion.
            counterDue = clock() + BACKOFF;
            if (await read('44B8').catch(() => false) && valid() && cache['44B8']) {
                state.count(cache['44B8'].value, clock());
                counterDue = 0;
            }
        } catch (_) {
            if (id === ticket) {
                state.hide();
                next = clock() + BACKOFF;
            }
        } finally { busy = false; }
    }

    function tick(diag, eligible) {
        const now = clock();
        if (lastTick !== null && now < lastTick) {
            stop();
            state.forget();
            next = counterDue = 0;
        }
        lastTick = now;
        if (!diag || diag.available === false || typeof eligible !== 'function' || eligible() !== true) {
            if (bus) stop();
            return;
        }
        if (source !== diag) {
            stop();
            state.forget();
            next = counterDue = 0;
            variant = null;
            source = diag;
        }
        if (!bus) {
            bus = diag;
            if (typeof bus.on === 'function') bus.on('frame', frame);
        }
        permitted = eligible;
        if (busy || now < next || (variant && C.variants[variant] !== 'D83BX7C0')) return;
        busy = true;
        next = now + POLL;
        return poll(now, ticket);
    }
    function current(priority) {
        if (!enabled()) {
            if (bus) stop();
            return null;
        }
        return state.current(clock(), priority);
    }
    return { tick, current, stop };
}

module.exports = { create };
