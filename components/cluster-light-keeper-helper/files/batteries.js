'use strict';

// G12 750d: D83BX7C0 MESSWERTE_IBS2015 + BZEDIAG_SOC; PCU_G11 DC_DC_DATA_LESEN.
// The PCU measures the N2 auxiliary network at the converter, not net current
// at the auxiliary battery. No inferred auxiliary SOC or battery health.
const READ_OPTIONS = { maxRetries: 0, callTimeoutMs: 850, pendingTimeoutMs: 900, hardTimeoutMs: 1000 };
const empty = () => ({ soc: null, volts: null, amps: null });
const u16 = (bytes, i) => (bytes[i] << 8) | bytes[i + 1];
const volts = (mv) => mv >= 6000 && mv <= 18000 ? mv / 1000 : null;

async function read(diag, ecu, did, length) {
    const request = [did >> 8, did & 255];
    const matches = (u) => u && u[0] === 0x62 && u[1] === request[0] && u[2] === request[1];
    const accept = (u) => matches(u) || (u && u[0] === 0x7f && u[1] === 0x22);
    const u = await diag.physical(ecu, 0x22, request, 750, accept, READ_OPTIONS);
    if (!matches(u) || u.length !== length) return null;
    for (let i = 3; i < length; i++) {
        if (!Number.isInteger(u[i]) || u[i] < 0 || u[i] > 255) return null;
    }
    return u;
}

// One serial snapshot, never a polling loop. The caller owns the diagnostic
// queue and must signal that the display is active and the vehicle is awake.
async function readBatteries(diag, active) {
    const main = empty(), aux = empty();
    const enabled = () => diag && diag.available !== false && typeof active === 'function' && active() === true;
    const cancelled = () => ({ main: empty(), aux: empty() });
    if (!enabled()) return cancelled();
    try {
        const ibs = await read(diag, 0x12, 0x40c6, 9);
        if (!enabled()) return cancelled();
        if (ibs && ibs[8] === 1) {
            main.volts = volts(u16(ibs, 3));
            const raw = u16(ibs, 5);
            // Signed 0.05 A steps. On this IBS negative means charging,
            // verified against the charge/discharge Ah counters on this car.
            if (main.volts !== null && raw !== 0x8000 && raw !== 0x7fff) {
                main.amps = (raw > 0x7fff ? raw - 65536 : raw) / 20;
            }
        }
        const charge = await read(diag, 0x12, 0x40ad, 29);
        if (!enabled()) return cancelled();
        // Current SOC and quality are the first two signed bytes. Later bytes
        // contain previous days and must not be used as live measurements.
        if (charge && charge[3] <= 100 && charge[4] <= 100) main.soc = charge[3];
        const pcu = await read(diag, 0x2e, 0xda57, 32);
        if (!enabled()) return cancelled();
        if (pcu) {
            aux.volts = volts(u16(pcu, 5));
            const raw = u16(pcu, 9);
            // Unsigned centiamps with a -55.555 A offset, separate from N1.
            if (aux.volts !== null && raw !== 0xffff) aux.amps = (raw * 10 - 55555) / 1000;
        }
    } catch (_) {
        // Stop this batch on transport refusal. Never retry or reuse old data.
        if (!enabled()) return cancelled();
    }
    return { main, aux };
}

module.exports = { readBatteries };
