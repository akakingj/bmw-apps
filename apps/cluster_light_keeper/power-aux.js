'use strict';

// PCU_G11: PCU_VARIANTE selects the battery-specific record. DA57 is
// converter telemetry, so it cannot substitute for either of these records.
const READ = { maxRetries: 0, callTimeoutMs: 850, pendingTimeoutMs: 900, hardTimeoutMs: 1000 };
const empty = () => ({
    type: null, soc: null, volts: null, amps: null, soh: null, chargeAh: null, dischargeAh: null
});
const u16 = (u, i) => (u[i] << 8) | u[i + 1];

async function read(diag, did, length) {
    const data = [did >> 8, did & 255];
    const matches = u => u && u[0] === 0x62 && u[1] === data[0] && u[2] === data[1];
    const accept = u => matches(u) || (u && u[0] === 0x7f && u[1] === 0x22);
    const u = await diag.physical(0x2e, 0x22, data, 750, accept, READ);
    if (!matches(u) || u.length !== length) return null;
    for (let i = 3; i < length; i++) {
        if (!Number.isInteger(u[i]) || u[i] < 0 || u[i] > 255) return null;
    }
    return u;
}

// One serial snapshot. The foreground monitor controls its lifetime.
async function readAux(diag, active) {
    const result = empty();
    const enabled = () => diag && diag.available !== false && typeof active === 'function' && active() === true;
    if (!enabled()) return result;
    try {
        const variant = await read(diag, 0xe2d8, 4);
        if (!enabled() || !variant || variant[3] > 1) return result;
        result.type = variant[3] === 1 ? 'LTO' : 'BUM';
        if (result.type === 'BUM') {
            // ES2 counters are whole Ah since reset, not live amps or SOC.
            const u = await read(diag, 0xda5b, 7);
            if (!enabled()) return empty();
            if (u) {
                const charge = u16(u, 3), discharge = u16(u, 5);
                if (charge !== 0xffff) result.chargeAh = charge;
                if (discharge !== 0xffff) result.dischargeAh = discharge;
            }
        } else {
            // PCU_LTO_STATUS includes two 12-byte serial numbers. Ignore both.
            const u = await read(diag, 0xdb0c, 41);
            if (!enabled()) return empty();
            if (!u || u[6] > 7) return result; // Unpopulated relay status (0xff).
            const volts = u16(u, 4) / 200;
            if (volts < 6 || volts > 18) return result;
            result.volts = volts;
            if (u[3] <= 100) result.soc = u[3];
            if (u[15] <= 200) result.soh = u[15] / 2;
            const raw = u16(u, 7);
            // Preserve the LTO sign. The DDE IBS charge convention has not
            // been verified for this PCU, so do not infer a direction here.
            if (raw > 0 && raw < 0xffff) result.amps = (raw - 32767) / 20;
        }
    } catch (_) {
        // A refusal ends the snapshot. No fallback to a different variant.
        if (!enabled()) return empty();
    }
    return result;
}

module.exports = { readAux };
