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

// Query one identifier at a time: the G12 can omit channels from a batch.
// Ask for direct watts and body loads first so missing pump data cannot
// block them. A busy ECU is left alone for the remainder of this sample.
const channels = power.concat(body, currents);
async function readLoads(diag, active, volts, withinBudget = () => true, start = 0) {
    const enabled = () => diag && diag.available !== false && typeof active === 'function' && active() === true;
    const validVoltage = Number.isFinite(volts) && volts >= 6 && volts <= 18;
    const empty = () => ({loads:[], coverage:0});
    const result = empty(), busy = new Set();
    const problems = new Set();
    if (!validVoltage) problems.add('No battery voltage');
    for (let i=0; i<channels.length; i++) {
        const index = (start+i) % channels.length;
        const channel = channels[index];
        if (!enabled()) return empty();
        const {did,size,name,amps,watts} = channel;
        const ecu = body.includes(channel) ? BDC : DDE;
        if ((amps && !validVoltage) || busy.has(ecu)) continue;
        if (!withinBudget()) {
            // Resume with the first untried meter. Never carry readings over.
            result.next = index;
            problems.add('Scan incomplete');
            break;
        }
        const id = [did >> 8, did & 255];
        const accept = u => u && (
            (u[0] === 0x62 && u[1] === id[0] && u[2] === id[1]) ||
            (u[0] === 0x7f && u[1] === 0x22 && u.length === 3 && u[2] !== 0x78)
        );
        let u;
        try {
            u = await diag.physical(ecu, 0x22, id, 750, accept, READ);
        } catch (e) {
            // TASU transport contention applies to the whole link.
            if (/BUSY|TEMPORARILY_NOT_ACCEPTED/i.test(String(e))) {
                result.next = (index+1) % channels.length;
                problems.add('Link busy');
                break;
            }
            problems.add('Read failed');
            busy.add(ecu);
            continue;
        }
        if (!enabled()) return empty();
        if (!u) { problems.add('No reply'); continue; }
        if (!accept(u) || !u.every(b => Number.isInteger(b) && b >= 0 && b <= 255)) {
            problems.add('Invalid reply');
            continue;
        }
        if (u[0] === 0x7f) {
            if (u[2] === 0x21) busy.add(ecu);
            problems.add(u[2] === 0x21 ? 'Controller busy' : 'Refused (NRC '+u[2].toString(16).toUpperCase()+')');
            continue;
        }
        if (u.length !== 3+size) { problems.add('Unexpected length'); continue; }
        const b = u.slice(3);
        if (size <= 2 && b.every(n => n === 255)) { problems.add('Invalid value'); continue; }
        const value = amps ? amps(b) : watts(b);
        if (!Number.isFinite(value) || value < 0) { problems.add('Invalid value'); continue; }
        result.coverage++;
        if (value > 0) result.loads.push({name, watts:amps ? value * volts : value, kind:amps ? 'Calculated' : 'Measured'});
    }
    if (!enabled()) return empty();
    if (!result.coverage) result.issue = Array.from(problems).slice(0,2).join(' · ');
    result.loads.sort((a,b) => b.watts - a.watts);
    result.loads = result.loads.slice(0,5);
    return result;
}

module.exports = {readLoads};
