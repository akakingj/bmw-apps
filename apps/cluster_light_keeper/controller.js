'use strict';

const FRONT = 'de.bmw.infotainment.controlelements.FrontCCU';
const FIELD = 'statusRotaryEncoderState';
const PUSH = { KEINE_BETAETIGUNG: 0, DREHGEBER_KURZ_GEDRUECKT: 1, DREHGEBER_LANG_GEDRUECKT: 2 };
const TILT = { MITTELSTELLUNG: 0, NORD_KURZ_GEDRUECKT: 1, NORD_LANG_GEDRUECKT: 2,
    OST_KURZ_GEDRUECKT: 4, OST_LANG_GEDRUECKT: 5, SUED_KURZ_GEDRUECKT: 7,
    SUED_LANG_GEDRUECKT: 8, WEST_KURZ_GEDRUECKT: 10, WEST_LANG_GEDRUECKT: 11 };
function code(v, names) {
    return typeof v === 'number' ? v : names[v];
}

// Only the full-screen canvas needs a fallback. The HMI owns its own button
// bar, SETTINGS, popups and Back. Both feeds carry the same absolute counter.
function bindController(ctx) {
    const { display, signals, app, log } = ctx;
    let proxy, stopped = false, route = '', at = 0, logged = '';
    function reset() {
        route = '';
        display.ccuLast = null;
    }
    function sample(v, source) {
        if (stopped || !display.own() || !display.active('MAIN') || !display.gpu.visible ||
            display.gpu.onScreen !== true) return reset();
        const k = v && v.frontRotaryEncoderOperation;
        if (!Number.isInteger(k) || k < 0 || k > 65535) return;
        const p = code(v.frontRotaryEncoderPushButton, PUSH);
        const t = code(v.frontRotaryEncoderDeflection, TILT);
        const havePush = p === 0 || p === 1 || p === 2;
        const haveTilt = [0,1,2,4,5,7,8,10,11].includes(t);
        if (!havePush && !haveTilt) return;
        const previous = display.ccuLast;
        const pb = havePush ? p : previous ? previous.pb : 0;
        let df = haveTilt ? t : previous ? previous.df : 0;
        // Outside a grab iDrive itself takes north (menu) and west (Back).
        if (source === 'FrontCCU' && !display.gpu.grabbing && [1,2,10,11].includes(df)) df = 0;
        if (!previous) {
            // The first sample may be the push that opened the app.
            display.ccuLast = { k, pb, df };
            return;
        }
        const now = Date.now();
        // Keep a complete gesture on one transport. Late echoes cannot
        // rewind a turn or click a second target after the page changes.
        if (route && route !== source && now - at < 600) return;
        if (previous.k === k && previous.pb === pb && previous.df === df) return;
        route = source;
        at = now;
        if (logged !== route) {
            logged = route;
            log.info('iDrive input: ' + route);
        }
        display._ccu({ frontRotaryEncoderOperation:k, frontRotaryEncoderPushButton:pb,
            frontRotaryEncoderDeflection:df });
    }

    display.onCanvasCcu = v => sample(v, 'renderer');
    let epoch = 0;
    function seed() {
        reset();
        const ticket = ++epoch;
        if (!stopped && proxy && display.own() && display.active('MAIN')) {
            // A late getter must never act as a turn or a press.
            proxy.getValue(FIELD, 800).then(v => {
                if (ticket === epoch && !display.ccuLast) sample(v, 'FrontCCU');
            }).catch(() => {});
        }
    }
    ctx.onLayout(seed);
    ctx.ui.onFocus(seed);
    ctx.ui.onVisible(seed);
    const close = p => Promise.resolve().then(() => p.shutdown()).catch(() => {});
    app.on('shutdown', () => {
        stopped = true;
        reset();
        if (proxy) return close(proxy);
    });
    return signals.proxy(FRONT, '1').then(async p => {
        if (stopped) return close(p);
        proxy = p;
        await signals.on(p, FIELD, v => sample(v, 'FrontCCU'), log);
        if (!stopped) seed();
    }).catch(e => log.warn('iDrive direct input unavailable: ' + e.message));
}

module.exports = { bindController };
