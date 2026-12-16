'use strict';

// Cabin settings describe what is switched on, not measured electrical loads.
// Read on demand: these proxies must not subscribe, command the car or wake ECUs.
const SEATS = [['DR','Driver'],['PS','Passenger'],['DRR','Left rear'],['PSR','Right rear']];
const SOURCES = [
    ['climate.Climate', '1', ['statusACFront','statusACFond2']
        .concat(SEATS.map(([zone]) => 'statusSeatHeating'+zone), SEATS.map(([zone]) => 'statusSeatClimate'+zone))],
    ['climate.Climate2', '1', ['statusAirConditionParkFunctions','statusACFrontFunctions',
        'statusAirConditionDRStatus','statusAirConditionPSStatus']],
    ['climate.climatemaster.ClimateMaster', '1', ['returnRearWindowHeating','statusSteeringWheelHeating']],
    ['lifecycle.lifecyclerse.LifecycleRSE', 'Rear', ['powerStateDetailedLeft','powerStateDetailedRight']],
    ['misc.ComfortFunctionIuK', '1', ['statusSeatMassageRL','statusSeatMassageRR']]
];
const TIMEOUT = 650;

function level(raw, max) {
    const n = typeof raw === 'string' && /^STUFE_[1-9]$/.test(raw) ? Number(raw.slice(-1)) : raw;
    return Number.isInteger(n) && n > 0 && n <= max ? n : null;
}

function describe(v) {
    const list = [];
    const park = v.statusAirConditionParkFunctions || {};
    const front = v.statusACFront || {};
    const stages = [];
    for (const zone of ['DR','PS']) {
        // A blower setting can remain saved when that zone is off.
        if (front['statusOn'+zone] !== 'EIN') continue;
        const row = v['statusAirCondition'+zone+'Status'] || {};
        const raw = row['statusBlowerSetting'+zone];
        const mode = row['statusBlowerAutomatic'+zone];
        if (mode === 'GEBLAESEAUTOMATIK_EIN') stages.push('Auto');
        else if (mode === 'GEBLAESEAUTOMATIK_AUS' && Number.isInteger(raw) && raw > 0 && raw <= 27) {
            // O18 reports manual airflow as 3, 6, ... 27 for levels 1 to 9.
            stages.push(Math.max(1,Math.round(raw/3)));
        }
    }
    if (stages.length) list.push('Front blower · '+Array.from(new Set(stages)).join('/'));
    else if (park.statusBlower === 'GEBLAESE_EIN') list.push('Parked blower');
    else if (park.statusIndependentVentilate === 'STANDLUEFTEN_EIN') list.push('Park ventilation');
    const rear = v.statusACFond2 || {};
    const tier = rear.statusOn3Tier === 'EIN' ? '3' : '2';
    if (rear['statusOn'+tier+'Tier'] === 'EIN') {
        const mode = rear['statusModeAirConditioning'+tier+'Tier'];
        const stage = level(rear['statusManualBlowerLevel'+tier+'RowOfSeats'],9);
        if (mode === 'EIN') list.push('Rear blower · Auto');
        else if (mode === 'AUS' && stage) list.push('Rear blower · '+stage);
    }
    if (park.statusParkHeater === 'STANDHEIZUNG_EIN') list.push('Parking heater');
    if ((v.statusACFrontFunctions || {}).statusDefrost === 'DEFROST_EIN') list.push('Front defrost');
    if ((v.returnRearWindowHeating || {}).statusRearWindowHeating === 'ON') list.push('Rear defrost');
    if (level((v.statusSteeringWheelHeating || {}).actualIntensityLevel,3)) list.push('Steering wheel heat');
    for (const [zone, name] of SEATS) {
        const heat = level((v['statusSeatHeating'+zone] || {})['statusSeatHeater'+zone],3);
        const vent = level((v['statusSeatClimate'+zone] || {})['statusSeatClimate'+zone],3);
        if (heat) list.push(name+' heat · '+heat);
        if (vent) list.push(name+' vent · '+vent);
    }
    for (const side of ['Left','Right']) {
        const state = v['powerStateDetailed'+side];
        if (state === 'FULL_ON_USER_ON' || state === 'ENTERTAINMENT_MODE_USER_ON') list.push(side+' rear screen');
        const zone = side === 'Left' ? 'RL' : 'RR';
        if ((v['statusSeatMassage'+zone] || {})['statusMassage'+zone+'H'] === 'MASSAGE_AKTIV') {
            list.push(side+' massage');
        }
    }
    return list;
}

function createCabin(signals) {
    const proxies = new Map();
    function open(iface, instance) {
        if (!proxies.has(iface)) {
            const p = Promise.resolve(signals.proxy('de.bmw.infotainment.'+iface, instance))
                .catch(() => { proxies.delete(iface); return null; });
            proxies.set(iface,p);
        }
        return proxies.get(iface);
    }
    async function read(active) {
        if (!signals || typeof signals.proxy !== 'function' || typeof active !== 'function' || !active()) return [];
        const values = {};
        let closed = false, timer;
        const current = () => !closed && active();
        const batch = Promise.all(SOURCES.map(async ([iface, instance, fields]) => {
            if (!current()) return;
            try {
                const proxy = await open(iface, instance);
                if (!current() || !proxy || (proxy.isAvailable && !proxy.isAvailable())) return;
                await Promise.all(fields.map(async field => {
                    if (!current()) return;
                    try {
                        const value = await proxy.getValue(field, TIMEOUT);
                        if (current() && value != null) values[field] = value;
                    } catch (_) { /* Optional or unavailable on this car. */ }
                }));
            } catch (_) { /* No provider. Never fall back to an old setting. */ }
        }));
        // A missing optional provider can stall during proxy initialisation,
        // before any getter timeout starts. Keep the battery sample usable.
        try {
            await Promise.race([batch, new Promise(done => { timer = setTimeout(done,900); })]);
        } finally {
            closed = true;
            clearTimeout(timer);
        }
        return active() ? describe(values) : [];
    }
    return {read};
}

module.exports = {createCabin};
