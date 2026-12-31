'use strict';

const VEHICLE = 'de.bmw.infotainment.vehicle.Vehicle2';
const GONG = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';
let handle = Date.now() & 255;
// The SDK exposes some byte fields as decimal strings or enum wrappers.
// In particular, never turn a missing handle or an empty string into handle 0.
function unwrap(v) {
    if (v && typeof v === 'object') v = v.value === undefined ? v._value : v.value;
    return typeof v === 'string' && /^\d{1,3}$/.test(v) ? Number(v) : v;
}
const T = 1150;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// The gong player owns the mix and volume. Never acquire a media connection
// here, or retry a possibly accepted request through the file player.
async function bmwPoc(ctx, safe, sleep, options) {
    const sig = ctx.signals;
    handle = (handle + 1) & 255;
    const params = require('./poc-request')(handle);
    let playing = false, declined = false, unavailable = false, sent = false;
    const sub = await sig.watch(GONG, '1', {
        reportGongAvailability(v) {
            if (!v || !['POC', 12].includes(unwrap(v.gongType))) return;
            unavailable = ['UNAVAILABLE', 'SYSTEM_DEFECT', 1, 2].includes(unwrap(v.gongAvailability));
        },
        gongStatusChangeAndConfirmation(v) {
            if (!sent || !v || unwrap(v.identifier) !== params.identifier ||
                unwrap(v.gongHandle) !== params.handle) return;
            const state = unwrap(v.gongStatus);
            if (state === 'PLAYING' || state === 2) playing = true;
            if (['ERROR', 'INTERRUPTED', 0, 3].includes(state)) declined = true;
        }
    }, ctx.log);
    try {
        const ready = () => sub.proxy && sub.proxy.isAvailable();
        for (let i=0; i<10 && !ready() && safe(); ++i) await sleep(70);
        if (!safe()) return 'Test cancelled.';
        if (unavailable || !ready()) return 'BMW gong unavailable.';
        if (options.beforeRequest) options.beforeRequest();
        sent = true;
        await sig.call(sub.proxy, 'requestGong', params, T);
        // requestGong returning only acknowledges the RPC. The matching
        // PLAYING broadcast can arrive before or after that reply.
        for (let i=0; i<8 && safe() && !playing && !declined; ++i) await sleep(80);
        if (declined) return 'BMW interrupted or declined the gong.';
        if (!playing) return 'BMW POC requested. Playback not confirmed.';
        if (options.accepted) options.accepted('BMW gong');
        return 'BMW reported POC playback.';
    } finally {
        if (sub.shutdown) await sub.shutdown();
    }
}

// The socket helper passes its automatic cue callbacks as the fifth argument.
async function preview(ctx, cancelled, _unused, sleep = delay, options = {}) {
    const sig = ctx.signals;
    let speedWatch;
    let speedAt = -Infinity, lowSpeed = false;
    const automatic = options.automatic === true;
    // Only the automatic green-light event depends on a fresh speed sample.
    // The manual button plays one cue while its page retains focus.
    const motionOK = () => lowSpeed && Date.now() - speedAt < 2500;
    const safe = () => !cancelled() && (!automatic || motionOK());
    try {
        if (automatic) {
            speedWatch = await sig.watch(VEHICLE,'1',{
                statusCarSpeed2(v) {
                    const raw = v && v.speedVehicleCentreOfGravity;
                    lowSpeed = Number.isFinite(raw) && raw >= 0 && raw <= 640;
                    speedAt = Date.now();
                }
            },ctx.log);
            for (let i=0; i<10 && !safe() && !cancelled(); i++) await sleep(120);
            if (!safe()) throw new Error('Fresh low-speed reading required');
        } else if (cancelled()) return 'Test cancelled.';
        return await bmwPoc(ctx, safe, sleep, options);
    } catch (e) {
        return e && typeof e.message === 'string' ? e.message : 'BMW gong unavailable.';
    } finally {
        if (speedWatch && speedWatch.shutdown) await speedWatch.shutdown();
    }
}

module.exports = {preview};
