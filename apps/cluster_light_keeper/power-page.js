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
    idle: ['Before powering down', T.dim],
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

// Keep the parked car on a studio floor rather than the driving illustration.
function parkedCar(cv) {
    UI.studio(cv, 956, 0, 644, 520);
    // Soft tyre contact and light guides reflected on the studio floor.
    // Layer low-opacity ramps so the edges feather in the software renderer too.
    for (let i = 0; i < 8; i++) {
        const w = 283 - 12 * i, h = 33 - 3 * i;
        cv.rampRect(1278 - w, 433 - h, 2 * w, 2 * h, h,
            ['#00010300', '#00010354', '#00010365', '#00010354', '#00010300']);
        for (const x of [1159, 1397]) {
            const span = 116 - 10 * i;
            cv.rampRect(x - span, 455 - h, span * 2, 2 * h, h,
                ['#ca0a1400', '#e5111114', '#fa101626', '#e5111114', '#ca0a1400']);
        }
    }
    cv.gradientRect(956, 430, 644, 90, [[0,'#0b0d1000'], [0.7,'#0b0d10dc'], [1,T.bg]]);
    sedan(cv, 1068, 245);
}

function conditions(cv, s) {
    const r = s.results || {};
    ITEMS.forEach(([key, label, yes, no], i) => {
        const y = 96 + i * 82, value = r[key];
        if (i) UI.rule(cv, 357, y, 587);
        cv.text(label, 381, y+52, 35, T.text);
        if (value === true) {
            cv.text(yes, 874, y+52, 33, T.text, UI.RIGHT);
            cv.polyline([[891,y+40],[902,y+50],[922,y+28]], 4, T.orange);
        } else if (value === false) {
            cv.text(no, 921, y+52, 33, T.amber, UI.RIGHT);
        } else {
            cv.text(s.phase === 'blocked' ? 'Unverified' : '—', 921, y+52, 33, T.dim, UI.RIGHT);
        }
    });
}

// Constructed once, on first visit. The single-send latch survives every page switch.
function createPowerPage(ctx, visible, redraw) {
    const { ui, log } = ctx;
    function createLink() {
        const link = new Diag(ctx.signals, log);
        link.quiet = true;
        return link;
    }
    let diag = createLink();
    let starting = null, session = 0;
    async function bounded(pending, ms) {
        let timer;
        try {
            return await Promise.race([pending, new Promise((_,reject)=>{
                timer=setTimeout(()=>reject(Error('Read timed out')),ms);
            })]);
        } finally { clearTimeout(timer); }
    }
    async function waitForProvider(proxy, ticket) {
        for (let i=0; i<20; i++) {
            if (ticket!==session || !showing || !visible()) return false;
            if (!proxy.isAvailable || proxy.isAvailable()) return true;
            await new Promise(resolve=>setTimeout(resolve,50));
        }
        return false;
    }
    const transport = {
        physical(...args) {
            // Bind TASU on an explicit check or monitor visit. Subsequent reads and
            // confirmation go directly to the controller's no-retry transport.
            if (!starting && diag.p && !diag.error && (!showing || !diag.p.isAvailable || diag.p.isAvailable()))
                return diag.physical(...args);
            if (args[1] !== 0x22) throw new Error('Diagnostics unavailable');
            // init() stores its error on the instance. A new monitor sample
            // may rebind a failed link; shutdown commands never take this path.
            if (showing && !starting && diag.error) {
                const old = diag.p;
                diag = createLink();
                if (old && old.shutdown) Promise.resolve().then(()=>old.shutdown()).catch(()=>{});
            }
            if (diag.error) throw new Error('Diagnostics unavailable');
            const ticket = session;
            if (!starting && !diag.p) starting = diag.init().then(() => { starting = null; });
            return bounded(starting, 1800).then(async () => {
                if (showing && (diag.error || !await waitForProvider(diag.p, ticket)))
                    throw new Error('Diagnostics unavailable');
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

    // The monitor owns the transport only while this subpage is open. It
    // cannot run while a shutdown check is armed or a send is in progress.
    let monitor=null, showing=false;
    async function readPark() {
        const ticket = session;
        try {
            if (!speedProxy) speedProxy = await bounded(ctx.signals.proxy('de.bmw.infotainment.vehicle.Vehicle2', '1'),1000);
            if (await waitForProvider(speedProxy,ticket))
                return await bounded(speedProxy.getValue('statusControlParkConsumer', 700),900);
        } catch (_) { /* Optional on older head units. */ }
        return null;
    }
    function batteries() {
        if (!visible()) return;
        if (showing) return invalidateView();
        if (!allowed(controller.state()).check) return;
        if (!monitor) {
            const cabin=require('./power-cabin').createCabin(ctx.signals);
            monitor=require('./power-monitor').createMonitor({
                diag:transport, log, visible:()=>showing && visible(), redraw, readPark,
                readBatteries:require('./batteries').readBatteries,
                readAux:require('./power-aux').readAux,
                readCabin:active=>cabin.read(active)
            });
        }
        log.info('Battery monitor: opened');
        session++;
        showing=true;
        nativeMask='';
        monitor.reset();
        redraw();
    }
    function tick() {
        if (showing && visible()) return monitor.poll();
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
        if (!visible() || showing || (monitor && monitor.state().busy)) return { check: false, cancel: false, confirm: false };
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
        if (showing) log.info('Battery monitor: closed');
        session++;
        showing=false;
        if (monitor) monitor.reset();
        controller.invalidate();
        syncPhase(null);
        nativeMask = '';
        update();
    }

    function render(cv) {
        const s = controller.state();
        const p = PHASE[s.phase] || PHASE.idle;
        const enabled = allowed(s);
        const monitorState=showing ? monitor.state() : null;
        const mask = JSON.stringify([showing,enabled]);
        if (mask !== nativeMask) {
            nativeMask = mask;
            ui.enabled('BTN_BATTERIES', showing || enabled.check);
            ui.text('BTN_BATTERIES', showing ? 'Back to vehicle power' : 'Battery monitor');
            ui.enabled('BTN_CHECK', enabled.check);
            ui.enabled('BTN_CANCEL', enabled.cancel);
            ui.enabled('BTN_POWER_DOWN', enabled.confirm);
        }

        if (showing) {
            require('./power-view').render(cv, monitorState, batteries);
            return;
        }
        lastSeconds = s.seconds;
        const idle = s.phase === 'idle', ready = s.phase === 'ready';
        const showHint = idle && !s.message.includes('expired');
        const message = showHint ? 'Select Park, apply the parking brake and switch off the engine.' :
            ready ? 'The vehicle will be checked again before switching off.' : s.message;
        parkedCar(cv);
        cv.text(idle && !showHint ? 'Check expired' : p[0], 1001, 63, 39, T.text);
        UI.lines(cv, message, 1002, 118, 32, 554, p[1]);
        let hint;
        if (!cv.own && enabled.check) hint = 'Select Check vehicle in the bar.';
        else if (!cv.own && enabled.cancel) hint = ready ? 'Select Power down or Cancel in the bar.' : 'Select Cancel in the bar to stop.';
        else if (ready) hint = 'Select Power down to confirm.';
        else if (showHint) hint = 'Power down requires confirmation.';
        if (hint) cv.text(hint, 1002, 210, 30, T.text);

        if (enabled.check) {
            UI.keyFace(cv, 990, 432, 576, 79, false);
            cv.strokeRoundRect(1019, 458, 42, 26, 3, 2, T.orange);
            cv.fillRect(1062, 464, 4, 14, T.orange);
            for (let i=0;i<3;i++) cv.fillRect(1025+10*i,464,7,14,T.orange);
            cv.text('Battery monitor',1092,483,34,T.text);
            UI.arrow(cv,1529,472,'right');
            if (cv.own) cv.target(990,432,576,79,batteries,'BATTERIES',2);
        }
        UI.panel(cv, 346, 0, 608, 520);
        conditions(cv, s);
        // Check and Cancel share the top row. A repeat tap there can never
        // become a shutdown request, even after the confirmation delay.
        const active = enabled.check || enabled.cancel;
        UI.keyFace(cv, 346, 0, 608, 96, enabled.check);
        cv.text(enabled.cancel ? 'Cancel' : 'Check vehicle', 381, 61, 38, active ? T.text : T.dim);
        if (active) UI.arrow(cv, 909, 48, enabled.check ? 'right' : 'left');
        if (cv.own && active) {
            const action = enabled.check ? 'check' : 'cancel';
            cv.target(346, 0, 608, 96, () => invoke(action), enabled.check ? 'CHECK' : 'CANCEL', 2);
        }

        UI.keyFace(cv, 346, 424, 608, 96, enabled.confirm);
        cv.text('Power down', 381, 485, 38, enabled.confirm ? T.text : '#93989d');
        if (ready) {
            cv.text(s.seconds + ' s left', 923, 485, 34, T.text, UI.RIGHT);
            cv.fillRect(346, 514, 608 * s.seconds / 12, 6, T.orange);
            if (cv.own && enabled.confirm) cv.target(346, 424, 608, 96, () => invoke('confirm'), 'POWER_DOWN', 2);
        } else {
            UI.tabIcon(cv, 'power', 906, 472, '#93989d');
        }
        UI.divider(cv, 955, 0, 520);
    }

    function countdownChanged() {
        return phase === 'ready' && lastSeconds !== controller.state().seconds;
    }

    return { render, invoke, invalidate: invalidateView, countdownChanged, batteries, tick, monitoring:()=>showing };
}

module.exports = { createPowerPage };
