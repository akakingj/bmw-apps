'use strict';

const crypto = require('crypto');
const derive = require('util').promisify(crypto.pbkdf2);

const CHECK_MS = 6000;
const CONFIRM_MS = 12000;
const MIN_CONFIRM_MS = 450;
const READ = { maxRetries: 0, callTimeoutMs: 1000, pendingTimeoutMs: 1150, hardTimeoutMs: 1200 };
const SEND = { maxRetries: 0, callTimeoutMs: 1600, pendingTimeoutMs: 2200, hardTimeoutMs: 2500 };
const BDC = 0x40;
const BDC_STATUS = [[0x62, 0x25, 0x31, 0x05], [0x62, 0x25, 0x31, 0x07]];
// bdc_g11.prg: STEUERN_ZUSTAND_FAHRZEUG / PARKEN_BN_IO_VERK.
// Use only the calibrated short-afterrun request, once, in the default session.
const PARK = [0x01, 0x10, 0x31, 0x10, 0x10, 0x02];
const PARK_ACK = [0x71, 0x01, 0x10, 0x31];
const INTERLOCKS = [
    { field: 'park', ecu: 0x18, did: [0xDA, 0x2E], value: [0x00, 0x00], failure: 'Select Park and check again.' },
    { field: 'brake', ecu: 0x18, did: [0xDA, 0x31], value: [0x00, 0x01], failure: 'Apply the parking brake and check again.' },
    { field: 'engineOff', ecu: 0x12, did: [0x59, 0x55], value: [0x00, 0x00], failure: 'Switch the engine off and check again.' },
    { field: 'stationary', ecu: 0x12, did: [0x47, 0x3A], value: [0x00, 0x00], failure: 'Stop the vehicle and check again.' }
];

const empty = () => ({ park: null, brake: null, engineOff: null, stationary: null });
const exact = (u, a) => Array.isArray(u) && u.length === a.length && a.every((b, i) => u[i] === b);
const negative = (u, sid) => Array.isArray(u) && u.length === 3 && u[0] === 0x7F && u[1] === sid && u[2] !== 0x78;
const header = (u, did) => Array.isArray(u) && u[0] === 0x62 && u[1] === did[0] && u[2] === did[1];

function monotonicMs() {
    const t = process.hrtime();
    return t[0] * 1000 + t[1] / 1000000;
}

function readVin(u) {
    if (!header(u, [0xF1, 0x90]) || u.length !== 20) return null;
    const bytes = u.slice(3);
    if (!bytes.every((b) => Number.isInteger(b) && ((b >= 48 && b <= 57) || (b >= 65 && b <= 90)))) return null;
    const vin = String.fromCharCode.apply(null, bytes);
    return /^[A-HJ-NPR-Z0-9]{17}$/.test(vin) ? vin : null;
}

function createController(options) {
    const diag = options.diag;
    const visible = options.visible;
    const readSpeed = options.readSpeed;
    const update = options.update || (() => {});
    const now = options.now || monotonicMs;
    const verifier = options.verifier;
    let verifiedDigest = null;

    // Derive the salted verifier off the UI thread. The cache is process-local:
    // each pass still requires the live VIN and compares all of it.
    async function matchesVehicle(vin) {
        const digest = crypto.createHash('sha256').update(vin, 'ascii').digest();
        if (verifiedDigest) return crypto.timingSafeEqual(digest, verifiedDigest);
        const parts = verifier.split(':');
        const actual = await derive(vin, Buffer.from(parts[0], 'hex'), 600000, 32, 'sha256');
        if (!crypto.timingSafeEqual(actual, Buffer.from(parts[1], 'hex'))) return false;
        verifiedDigest = digest;
        return true;
    }

    let current = { phase: 'idle', results: empty(), message: 'Check the parked vehicle before powering down.' };
    let token = 0;
    let busy = false;
    let dispatched = false;
    let readyAt = null;
    let timer = null;

    function state() {
        const seconds = readyAt === null ? 0 : Math.ceil(Math.max(0, CONFIRM_MS - (now() - readyAt)) / 1000);
        return { phase: current.phase, message: current.message, seconds, results: Object.assign({}, current.results) };
    }

    function show(phase, message, results) {
        current = { phase, message, results: results || current.results };
        // A renderer error must not affect the vehicle transaction.
        try { update(state()); } catch (_) {}
    }

    function dropReady() {
        clearTimeout(timer);
        timer = null;
        readyAt = null;
    }

    function invalidate() {
        token += 1;
        dropReady();
        if (!dispatched) show('idle', 'Check the parked vehicle before powering down.', empty());
    }

    function valid(t, started) {
        return t === token && visible() === true && now() - started < CHECK_MS;
    }

    async function read(ecu, did) {
        return diag.physical(ecu, 0x22, did, 900, (u) => header(u, did) || negative(u, 0x22), READ);
    }

    async function verify(t, started) {
        const results = empty();
        const fail = (why) => ({ results, why });
        if (typeof verifier !== 'string' || !/^[0-9a-f]{32}:[0-9a-f]{64}$/.test(verifier)) return fail('This package is not configured for a vehicle.');
        if (!valid(t, started)) return fail('The check expired. Check the vehicle again.');
        const vin = readVin(await read(0x2E, [0xF1, 0x90]));
        if (!valid(t, started)) return fail('The check expired. Check the vehicle again.');
        if (!vin) return fail('Vehicle identity could not be verified.');
        if (!(await matchesVehicle(vin))) {
            return fail('This package is configured for a different vehicle.');
        }
        if (!valid(t, started)) return fail('The check expired. Check the vehicle again.');
        // Confirm an awake, non-driving OEM body state, then finish the gear, brake, RPM
        // and road-speed checks as a single short batch. Nothing is written here.
        const bdc = await read(BDC, [0x25, 0x31]);
        if (!valid(t, started)) return fail('The check expired. Check the vehicle again.');
        if (!BDC_STATUS.some((s) => exact(bdc, s))) return fail('The body controller did not confirm the expected state.');
        for (const q of INTERLOCKS) {
            if (!valid(t, started)) return fail('The check expired. Check the vehicle again.');
            let headUnitSpeed;
            if (q.field === 'stationary') {
                headUnitSpeed = await readSpeed();
                if (!valid(t, started)) return fail('The check expired. Check the vehicle again.');
            }
            const reply = await read(q.ecu, q.did);
            if (!valid(t, started)) return fail('The check expired. Check the vehicle again.');
            if (header(reply, q.did) && reply.length === 5 &&
                reply.slice(3).every((b) => Number.isInteger(b) && b >= 0 && b < 0xFF)) {
                results[q.field] = exact(reply, [0x62].concat(q.did, q.value));
                if (q.field === 'stationary' && results.stationary) {
                    results.stationary = headUnitSpeed === 0 ? true :
                        Number.isInteger(headUnitSpeed) && headUnitSpeed > 0 && headUnitSpeed < 65535 ? false : null;
                }
            }
        }
        const blocked = INTERLOCKS.find((q) => results[q.field] !== true);
        return blocked ? fail(results[blocked.field] === false ? blocked.failure :
            'A parked condition could not be verified. Check again.') : { results, why: null };
    }

    async function check() {
        if (busy || dispatched || visible() !== true) return;
        busy = true;
        dropReady();
        const t = ++token;
        const started = now();
        try {
            show('checking', 'Checking the parked conditions...', empty());
            const v = await verify(t, started);
            if (t !== token || visible() !== true) return;
            if (v.why || !valid(t, started)) {
                show('blocked', v.why || 'The check expired. Check the vehicle again.', v.results);
                return;
            }
            readyAt = now();
            timer = setTimeout(() => {
                if (readyAt !== null && token === t && current.phase === 'ready') {
                    dropReady();
                    show('idle', 'The check expired. Check the vehicle again.', empty());
                }
            }, CONFIRM_MS);
            if (timer.unref) timer.unref();
            show('ready', 'Press Power down to put the parked car into idle.', v.results);
        } catch (_) {
            if (t === token && visible() === true) show('blocked', 'Diagnostics unavailable. No shutdown request was sent.', empty());
        } finally {
            busy = false;
        }
    }

    async function powerDown() {
        if (busy || dispatched || visible() !== true || current.phase !== 'ready' || readyAt === null) return;
        const since = now() - readyAt;
        if (since < MIN_CONFIRM_MS) return;
        if (since >= CONFIRM_MS) {
            invalidate();
            return;
        }
        busy = true;
        dropReady();
        const t = ++token;
        const started = now();
        try {
            show('rechecking', 'Confirming the parked conditions...', empty());
            const v = await verify(t, started);
            if (t !== token || visible() !== true) return;
            if (v.why || !valid(t, started)) {
                show('blocked', v.why || 'The check expired. No request was sent.', v.results);
                return;
            }
            // Lock out duplicate writes even if the answer is lost as the HU shuts down.
            show('sending', 'Sending the BMW power down request...', v.results);
            if (!valid(t, started)) {
                if (t === token) show('blocked', 'The check expired. No request was sent.', empty());
                return;
            }
            dispatched = true;
            const answer = await diag.physical(BDC, 0x31, PARK.slice(), 1900,
                (u) => exact(u, PARK_ACK) || negative(u, 0x31), SEND);
            if (exact(answer, PARK_ACK)) {
                show('accepted', 'BMW accepted the request. iDrive may switch off shortly.');
            } else if (negative(answer, 0x31)) {
                show('rejected', 'BMW declined the power down request.');
            } else {
                show('uncertain', 'BMW did not confirm the request. Check the car before trying again.');
            }
        } catch (_) {
            if (dispatched) show('uncertain', 'BMW did not confirm the request. Check the car before trying again.');
            else if (t === token && visible() === true) show('blocked', 'Diagnostics unavailable. No shutdown request was sent.', empty());
        } finally {
            busy = false;
        }
    }

    return { state, check, powerDown, invalidate };
}

module.exports = { createController };
