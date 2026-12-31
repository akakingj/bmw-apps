'use strict';

const VEHICLE = 'de.bmw.infotainment.vehicle.Vehicle2';
const GONG = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';
let handle = Date.now() & 255;
function unwrap(v) {
    const raw = v && typeof v === 'object' ? (v.value === undefined ? v._value : v.value) : v;
    return typeof raw === 'string' && /^\d{1,3}$/.test(raw) ? Number(raw) : raw;
}
const T = 1150;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// The gong player owns the mix and volume. Never acquire a media connection
// here, or retry a possibly accepted request through the file player.
async function bmwPoc(ctx, safe, sleep, options) {
    const sig = ctx.signals;
    handle = (handle + 1) & 255;
    const params = {location:0, identifier:208, handle,
        duration:'SINGLE', type:'POC', distance:0, angle:0};
    let playing = false, failed = false, interrupted = false, unavailable = false, sent = false;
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
            if (state === 'ERROR' || state === 0) failed = true;
            if (state === 'INTERRUPTED' || state === 3) interrupted = true;
        }
    }, ctx.log);
    try {
        const ready = () => sub.proxy && (typeof sub.proxy.isAvailable === 'function'
            ? sub.proxy.isAvailable() : sub.available === true);
        const attempts = options.automatic ? 10 : 20;
        for (let i=0; i<attempts && !ready() && safe(); ++i) await sleep(70);
        if (!safe()) return 'Test cancelled.';
        if (unavailable || !ready()) return 'BMW gong unavailable.';
        if (options.beforeRequest) options.beforeRequest();
        const requestedAt = Date.now();
        sent = true;
        await sig.call(sub.proxy, 'requestGong', params, T);
        // A method reply is not a playback event. Keep the listener alive
        // until BMW reports the outcome, within the client's 1450 ms claim.
        for (let i=0; i<8 && !playing && !failed && !interrupted && safe(); ++i) {
            if (options.automatic && Date.now() - requestedAt >= 1280) break;
            await sleep(80);
        }
        if (interrupted) return 'BMW interrupted the gong.';
        if (failed && !playing) {
            // Only a matching, explicit refusal before playback can release
            // this claim for the original Cluster Functions gong.
            if (options.automatic && options.rejected && safe()) options.rejected();
            return 'BMW declined the gong.';
        }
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
