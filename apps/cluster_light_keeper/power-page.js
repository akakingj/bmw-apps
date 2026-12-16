'use strict';

const { Diag } = require('./kit/diag');
const UI = require('./interface');
const { T } = UI;
const sedan = require('./sedan');
const { createController } = require('./power-controller');

const ITEMS = [
    ['park', 'Gear', 'In Park', 'Out of Park'],
    ['brake', 'Parking brake', 'Applied', 'Not applied'],
    ['engineOff', 'Engine', 'Off', 'Running'],
    ['stationary', 'Speed', '0 km/h', 'Vehicle moving']
];
const PHASE = {
    idle: ['Parked shutdown', T.dim],
    checking: ['Checking vehicle', T.dim],
    ready: ['Ready to power down', T.dim],
    blocked: ['Power down unavailable', T.amber],
    rechecking: ['Checking again', T.dim],
    sending: ['Requesting shutdown', T.dim],
    accepted: ['Request accepted', T.green],
    rejected: ['Request refused', T.red],
    uncertain: ['No confirmation', T.amber]
};
const MIN_CONFIRM_DELAY_MS = 500;

// Constructed once, on first visit. The single-send latch survives every page switch.
function createPowerPage(ctx, visible, redraw) {
    const { ui, log } = ctx;
    const diag = new Diag(ctx.signals, log);
    diag.quiet = true;
    let starting = null, session = 0;
    const transport = {
        physical(...args) {
            // Bind TASU only on an explicit check. Subsequent requests, including
            // confirmation, go directly to the controller's no-retry transport.
            if (!starting && diag.p && !diag.error) return diag.physical(...args);
            if (diag.error || args[1] !== 0x22) throw new Error('Diagnostics unavailable');
            const ticket = session;
            if (!starting) starting = diag.init().then(() => { starting = null; });
            return starting.then(() => {
                if (diag.error || ticket !== session || !visible()) throw new Error('Check cancelled');
                return diag.physical(...args);
            });
        }
    };
    let speedProxy = null;
    async function readSpeed() {
        if (!speedProxy) speedProxy = await ctx.signals.proxy('de.bmw.infotainment.vehicle.Vehicle2', '1');
        const value = await speedProxy.getValue('statusCarSpeed2', 900);
        return value && typeof value === 'object' ? value.speedVehicleCentreOfGravity : null;
    }

    let lastSeconds = 0, phase = null, readyAt = null, readyTimer = null, nativeMask = '';
    const verifier = ctx.spec.config && ctx.spec.config.vehicleVerifier;
    const controller = createController({ diag: transport, verifier, visible, readSpeed, update });

    function update() {
        // Rendering runs on the next visible UI tick, after the state change completes.
        redraw();
    }

    function syncPhase(next) {
        if (phase === next) return;
        phase = next;
        if (readyTimer !== null) clearTimeout(readyTimer);
        readyTimer = null;
        readyAt = next === 'ready' ? Date.now() : null;
        if (readyAt !== null) readyTimer = setTimeout(() => { readyTimer = null; update(); }, MIN_CONFIRM_DELAY_MS);
    }

    function allowed(s) {
        syncPhase(s.phase);
        if (!visible()) return { check: false, cancel: false, confirm: false };
        return {
            check: s.phase === 'idle' || s.phase === 'blocked',
            cancel: s.phase === 'checking' || s.phase === 'ready' || s.phase === 'rechecking',
            confirm: s.phase === 'ready' && s.seconds > 0 && readyAt !== null && Date.now() - readyAt >= MIN_CONFIRM_DELAY_MS
        };
    }

    function invoke(action) {
        const enabled = allowed(controller.state());
        if (!enabled[action]) return;
        if (action === 'cancel') {
            invalidateView();
            return;
        }
        const task = action === 'check' ? controller.check() : controller.powerDown();
        return Promise.resolve(task).catch(() => {
            log.warn('Power check unavailable');
            invalidateView();
        });
    }

    function invalidateView() {
        session++;
        controller.invalidate();
        syncPhase(null);
        nativeMask = '';
        update();
    }

    function render(cv) {
        const s = controller.state(), r = s.results || {};
        const p = PHASE[s.phase] || PHASE.idle;
        const ink = p[1];
        const enabled = allowed(s);
        const mask = JSON.stringify(enabled);
        if (mask !== nativeMask) {
            nativeMask = mask;
            ui.enabled('BTN_CHECK', enabled.check);
            ui.enabled('BTN_CANCEL', enabled.cancel);
            ui.enabled('BTN_POWER_DOWN', enabled.confirm);
        }

        lastSeconds = s.seconds;
        const idle = s.phase === 'idle', ready = s.phase === 'ready';
        const showHint = idle && !s.message.includes('expired');
        const message = showHint ? 'Select Park, apply the parking brake and switch off the engine.' :
            ready ? 'The car will be checked again before it powers down.' : s.message;
        UI.road(cv);
        sedan(cv, 1115, 14);
        cv.text(p[0], 406, 79, 45, T.text);
        UI.lines(cv, message, 408, 139, 31, 648, ink);
        cv.fillRect(404, 245, 1148, 1, T.line);

        ITEMS.forEach(([key, label, yes, no], i) => {
            const x = 408 + i * 296, value = r[key];
            if (i) cv.fillRect(x-30, 274, 1, 84, T.line);
            cv.text(label, x, 300, 28, T.dim);
            if (value === true) {
                cv.polyline([[x+2,341],[x+10,349],[x+27,329]], 4, T.green);
            }
            cv.text(value === true ? yes : value === false ? no : idle ? 'Unchecked' : 'Unverified',
                x+(value === true ? 43 : 0), 352, 34, value === true ? T.text : value === false ? T.amber : T.dim);
        });

        if (cv.own) {
            if (enabled.check) UI.action(cv, 406, 388, 'Check vehicle', 'CHECK', () => invoke('check'), true);
            if (enabled.cancel) UI.action(cv, 406, 388, 'Cancel', 'CANCEL', () => invoke('cancel'));
            if (enabled.confirm) UI.action(cv, 1150, 402, 'Power down', 'POWER_DOWN', () => invoke('confirm'), true);
        } else if (enabled.check || enabled.cancel) {
            cv.text(enabled.check ? 'Select Check vehicle in the bar.' :
                ready ? 'Select Power down or Cancel.' : 'Select Cancel to stop.', 406, 455, 30, T.dim);
        }
        if (ready) {
            cv.text(s.seconds + ' s', 1014, 454, 33, T.text, UI.RIGHT);
            cv.arc(1060, 444, 23, 27, 0, 360, T.line);
            cv.arc(1060, 444, 23, 27, 0, s.seconds * 30, T.orange);
        } else if (enabled.check && cv.own) {
            cv.text('Power down requires confirmation.', 1552, 455, 29, T.dim, UI.RIGHT);
        }
    }

    function countdownChanged() {
        return phase === 'ready' && lastSeconds !== controller.state().seconds;
    }

    return { render, invoke, invalidate: invalidateView, countdownChanged };
}

module.exports = { createPowerPage };
