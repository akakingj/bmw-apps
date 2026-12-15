'use strict';

const mgu = require('./kit/mgu');
const { Diag } = require('./kit/diag');
const G = require('./kit/gauges');
const { createController } = require('./controller');

const W = 1600, H = 520;
const MAIN = 'MAIN';
const PALETTE = {
    bg: '#0e151d', panel: '#1b2633', line: '#375066', text: '#edf4fa',
    dim: '#bdcbd9', accent: '#6ac5ff', ok: '#68db9c', warn: '#f5bc76',
    crit: '#ff7584', red: '#c62946'
};
const ITEMS = [
    ['park', 'Gear', 'In Park', 'Out of Park'],
    ['brake', 'Parking brake', 'Applied', 'Not applied'],
    ['engineOff', 'Engine', 'Off', 'Running'],
    ['stationary', 'Speed', '0 km/h', 'Vehicle moving']
];
const PHASE = {
    idle: ['Parked shutdown', 'Check the vehicle first, then confirm power down.', 'accent'],
    checking: ['Checking the vehicle', 'Reading Park, parking brake, engine and speed.', 'accent'],
    ready: ['Ready to power down', 'Press Power down now to confirm the parked shutdown.', 'ok'],
    blocked: ['Power down unavailable', 'Resolve the conditions below and check the vehicle again.', 'warn'],
    rechecking: ['Checking again before shutdown', 'Keep the car in Park, with the brake engaged and engine off.', 'accent'],
    sending: ['Requesting shutdown', 'Waiting for the body controller to respond.', 'warn'],
    accepted: ['Shutdown request accepted', 'iDrive may switch off. The app cannot verify whether the car goes to sleep.', 'ok'],
    rejected: ['Shutdown request refused', 'The vehicle did not accept the request.', 'crit'],
    uncertain: ['Shutdown could not be confirmed', 'The vehicle may already be switching off. The request will not be repeated.', 'warn']
};
const MIN_CONFIRM_DELAY_MS = 500;

function wrap(cv, text, width, maxLines) {
    const words = String(text).trim().split(/\s+/);
    const lines = [];
    let line = '';
    for (const word of words) {
        const next = line ? line + ' ' + word : word;
        if (line && cv.textWidth(next, 26) > width) {
            lines.push(line);
            if (lines.length === maxLines) break;
            line = word;
        } else {
            line = next;
        }
    }
    if (line && lines.length < maxLines) lines.push(line);
    return lines;
}

mgu.run({ start(ctx) {
    const { ui, log } = ctx;
    const visible = () => ui.isVisible(MAIN) && ui.hasFocus(MAIN);
    const diag = new Diag(ctx.signals, log);
    diag.quiet = true;
    let speedProxy = null;
    async function readSpeed() {
        if (!speedProxy) speedProxy = await ctx.signals.proxy('de.bmw.infotainment.vehicle.Vehicle2', '1');
        const value = await speedProxy.getValue('statusCarSpeed2', 900);
        return value && typeof value === 'object' ? value.speedVehicleCentreOfGravity : null;
    }

    let phase = null, readyAt = null, readyTimer = null, dirty = true, nativeMask = '';
    const verifier = ctx.spec.config && ctx.spec.config.vehicleVerifier;
    const controller = createController({ diag, verifier, visible, readSpeed, update });

    function update() {
        // Rendering runs on the next visible UI tick, after the state change completes.
        dirty = true;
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
            confirm: s.phase === 'ready' && readyAt !== null && Date.now() - readyAt >= MIN_CONFIRM_DELAY_MS
        };
    }

    function invoke(action) {
        const enabled = allowed(controller.state());
        if (!enabled[action]) return;
        if (action === 'cancel') {
            controller.invalidate();
            update();
            return;
        }
        const task = action === 'check' ? controller.check() : controller.powerDown();
        return Promise.resolve(task).catch((err) => {
            log.warn('Vehicle Power Down: ' + err);
            controller.invalidate();
            update();
        });
    }

    function invalidateView() {
        controller.invalidate();
        syncPhase(null);
        update();
    }

    function render() {
        if (!dirty || !ui.isVisible(MAIN)) return;
        dirty = false;
        const s = controller.state(), r = s.results || {};
        const p = PHASE[s.phase] || PHASE.idle;
        const ink = PALETTE[p[2]];
        const enabled = allowed(s);
        const mask = JSON.stringify(enabled);
        if (mask !== nativeMask) {
            nativeMask = mask;
            ui.enabled('BTN_CHECK', enabled.check);
            ui.enabled('BTN_CANCEL', enabled.cancel);
            ui.enabled('BTN_POWER_DOWN', enabled.confirm);
        }

        const cv = ctx.canvas(W, H).clear(PALETTE.bg);
        cv.roundRect(44, 32, 1512, 148, 14, PALETTE.panel);
        cv.fillRect(44, 49, 5, 113, ink);
        cv.text(p[0], 80, 92, 48, ink, { font: 'bold' });
        const message = s.message || p[1];
        wrap(cv, message, 1410, 2).forEach((line, i) => cv.text(line, 80, 130 + i * 31, 26, PALETTE.text));

        ITEMS.forEach(([key, label, yes, no], i) => {
            const x = 44 + i * 384;
            const value = r[key];
            const color = value === true ? PALETTE.ok : value === false ? PALETTE.warn : PALETTE.dim;
            cv.roundRect(x, 210, 360, 134, 12, PALETTE.panel);
            cv.strokeRoundRect(x, 210, 360, 134, 12, 1, PALETTE.line);
            cv.text(label, x + 24, 256, 27, PALETTE.dim);
            cv.text(value === true ? yes : value === false ? no : 'Not verified', x + 24, 309, 31, color, { font: 'bold' });
        });

        if (cv.own) {
            G.button(cv, PALETTE, 44, 405, 380, 66, 'Check vehicle', () => invoke('check'),
                { key: 'CHECK', color: PALETTE.accent, busy: !enabled.check });
            G.button(cv, PALETTE, 458, 405, 270, 66, 'Cancel', () => invoke('cancel'),
                { key: 'CANCEL', busy: !enabled.cancel });
            G.button(cv, PALETTE, 1106, 405, 450, 66, 'Power down', () => invoke('confirm'),
                { key: 'POWER_DOWN', color: PALETTE.red, primary: enabled.confirm, busy: !enabled.confirm });
        }
        return ui.image('MAIN_GFX', cv);
    }

    [['BTN_CHECK', 'check'], ['BTN_CANCEL', 'cancel'], ['BTN_POWER_DOWN', 'confirm']].forEach(([name, action]) => {
        ui.enabled(name, false);
        ui.onClick(name, () => invoke(action));
        ctx.hideButton(name);
    });
    ui.onVisible((name, on) => {
        if (name !== MAIN) return;
        nativeMask = '';
        if (!on) invalidateView();
        else update();
    });
    ui.onFocus((name, on) => {
        if (name !== MAIN) return;
        if (!on) invalidateView();
        else update();
    });
    ctx.onLayout(() => {
        nativeMask = '';
        invalidateView();
    });
    ctx.loop(MAIN, 4, render);
    return diag.init();
} });
