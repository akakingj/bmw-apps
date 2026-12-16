'use strict';

// D83BX7C0: filtered electrical fuel pump power and measured glow system
// power (0x56DD and individual plugs would double-count the glow system).
// 43FD is a learned pump value, 4D0B only a request. Neither is live draw.
const DDE = 0x12, BDC = 0x40;
const READ = {maxRetries:0, callTimeoutMs:850, pendingTimeoutMs:900, hardTimeoutMs:1000};
const word = b => b[0] * 256 + b[1];
const power = [
    {did:0x43FE, name:'Fuel pump', size:2, watts:b => word(b) / 10},
    {did:0x56E3, name:'Glow system', size:2, watts:b => (word(b) - 32767) / 20}
];

// D83BX7C0 actual current, not rated power or PWM duty. Multiply by the
// contemporaneous main IBS voltage, never a nominal rail voltage.
const currents = [
    {did:0x4A9D, name:'Cooling fan', size:1, amps:b => b[0] - 55},
    {did:0x4256, name:'Oil separator', size:1, amps:b => b[0] * 0.1575},
    {did:0x491A, name:'Coolant pump 20', size:1, amps:b => b[0] / 5},
    {did:0x4927, name:'Coolant pump 22', size:1, amps:b => b[0] / 5},
    {did:0x4933, name:'Coolant pump 23', size:1, amps:b => b[0] / 5}
];

// BDC_G11 LENKRADHEIZUNG: coded, on, 0..254 deciamps. An off report
// inconsistent with nonzero current must not resurrect the last reading.
function wheel(b) {
    if (b[4] !== 1 || b[2] === 255 || (b[0] !== 1 && !(b[0] === 0 && b[2] === 0))) return null;
    return b[2] / 10;
}

// BDC_G11 FRONTWISCHER_STROMWERTE: second unsigned BE32, corrected
// milliamps; reject 0xffffffff and implausible readings, not the offset.
function wipers(b) {
    const ma = b[4] * 16777216 + b[5] * 65536 + b[6] * 256 + b[7];
    return ma <= 100000 ? ma / 1000 : null;
}
const body = [
    {did:0xD074, name:'Steering heater', size:5, amps:wheel},
    {did:0x6AB1, name:'Front wipers', size:16, amps:wipers}
];

const empty = () => ({loads:[], coverage:0});
function matches(reply, channels) {
    if (!reply || !reply.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return false;
    if (reply[0] === 0x7f) return reply.length === 3 && reply[1] === 0x22 && reply[2] !== 0x78;
    if (reply[0] !== 0x62) return false;
    let pos = 1;
    for (const {did,size} of channels) {
        if (reply[pos] !== (did >> 8) || reply[pos+1] !== (did & 255)) return false;
        pos += 2 + size;
    }
    return pos === reply.length;
}

async function readLoads(diag, active, volts) {
    const enabled = () => diag && diag.available !== false && typeof active === 'function' && active() === true;
    const validVoltage = Number.isFinite(volts) && volts >= 6 && volts <= 18;
    const result = empty();

    async function read(ecu, channels, fallback) {
        if (!enabled()) return false;
        const request = [];
        for (const {did} of channels) request.push(did >> 8, did & 255);
        const accept = reply => matches(reply, channels);
        const reply = await diag.physical(ecu, 0x22, request, 750, accept, READ);
        if (!enabled() || !accept(reply)) return false;
        if (reply[0] === 0x7f) {
            // Only split an explicitly unsupported group. Never resend a timed
            // out, busy or malformed request; transport retries stay disabled.
            if (fallback && [0x13,0x14,0x31].includes(reply[2])) {
                for (const part of fallback) if (!await read(ecu, part)) return false;
            }
            return reply[2] !== 0x21;
        }
        let pos = 1;
        for (const {size,name,amps,watts} of channels) {
            const b = reply.slice(pos+2, pos+2+size);
            pos += 2 + size;
            if (size <= 2 && b.every(n => n === 255)) continue;
            const value = amps ? amps(b) : watts(b);
            if (!Number.isFinite(value) || value < 0) continue;
            result.coverage++;
            if (value > 0) result.loads.push({name, watts:amps ? value * volts : value, kind:amps ? 'Calculated' : 'Measured'});
        }
        return true;
    }

    try {
        const groups = power.map(channel => [channel]);
        if (validVoltage) groups.push(currents);
        const ok = await read(DDE, validVoltage ? power.concat(currents) : power, groups);
        if (ok && validVoltage) await read(BDC, body, body.map(channel => [channel]));
    } catch (_) {
        // Keep only successfully decoded readings from this sample.
    }
    if (!enabled()) return empty();
    result.loads.sort((a,b) => b.watts - a.watts);
    result.loads = result.loads.slice(0,5);
    return result;
}

module.exports = {readLoads};
