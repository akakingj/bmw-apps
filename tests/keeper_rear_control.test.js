'use strict';

const assert = require('assert');
const { RearControl } = require('../apps/cluster_light_keeper/rear-control');
const manifest = require('../apps/cluster_light_keeper/app.json').signals;
const tick = () => new Promise((resolve) => setImmediate(resolve));

function fixture() {
    const events = [], watches = [];
    let request = 0;
    const signals = {
        watch: async (iface, instance, handlers, log, opts) => {
            const spec = manifest[iface];
            assert.strictEqual(spec._instances, instance);
            assert(!opts || !opts.pollMs, 'Kit polling survives shutdown');
            for (const field of Object.keys(handlers)) assert(spec[field].includes('s'), field);
            const proxy = { spec, getValue: (f) => signals.read(f) };
            const sub = { proxy, available: true, handlers, shutdown: async () => events.push(['shutdown', iface]) };
            watches.push(sub);
            return sub;
        },
        loadConfig: (iface) => ({ fields: { statusACFront: { getter: true } } }),
        read: async (f) => ({ statusSync: 'SYNC_AN' }),
        onAvailable: async (proxy, fn) => { fn(true); },
        set: async (proxy, field, value) => {
            assert(proxy.spec[field].includes('w'), field);
            events.push([field, value]);
            if (signals.setter) await signals.setter(field, value);
        },
        call: async (proxy, method, data) => {
            assert(proxy.spec._methods.includes(method), method);
            events.push([method, data]);
            if (signals.caller) return signals.caller(method, data);
            if (method === 'startSeatOperation') return { requestorID: request++ };
        }
    };
    return { events, watches, signals, rear: new RearControl(signals) };
}

async function lifecycle(timers) {
    const { rear, watches, signals, events } = fixture();
    await assert.rejects(rear.climatePower(true), /inactive/);
    assert.deepStrictEqual(watches, []);
    await Promise.all([rear.init(), rear.setActive(true)]);
    const count = watches.length;
    assert(count > 0);
    const climate = watches[0].handlers;
    climate.statusACFond2({ statusTemperatureTarget2TierDR: 44, statusTemperatureTarget2TierPS: 47,
        statusManualBlowerLevel2RowOfSeats: 'STUFE_6', statusOn2Tier: 'EIN' });
    assert.strictEqual(rear.state.climate.left, 22);
    assert.strictEqual(rear.state.climate.right, 23.5);
    assert.strictEqual(rear.state.climate.blower, 6);
    assert.strictEqual(timers.size, 1);
    let resolveRead;
    signals.read = () => new Promise((resolve) => { resolveRead = resolve; });
    const polling = Array.from(timers)[0]();
    assert.deepStrictEqual(events, [], 'Activation and readback are read-only');
    await rear.setActive(false);
    assert.strictEqual(timers.size, 0);
    assert.strictEqual(events.filter(([method]) => method === 'shutdown').length, count);
    await rear.setActive(true);
    assert.strictEqual(watches.length, count * 2);
    resolveRead({ statusSync: 'SYNC_AN' });
    await polling;
    climate.statusACFront({ statusSync: 'SYNC_AN' });
    assert.strictEqual(rear.state.climate.sync, null, 'Stale getter and subscription were both ignored');
    await rear.setActive(false);
}

async function targets() {
    const { rear, events, watches } = fixture();
    await rear.init();
    await rear.climatePower(false);
    await rear.setClimateTemperature('left', 21);
    await rear.setBlower(3);
    await rear.setClimateMode(true);
    await rear.setClimateSync(true);
    await rear.setSeatClimate('right', 'vent', 2);
    assert.deepStrictEqual(events.map((e) => e[0]), [
        'acFond', 'climateFond', 'acFond', 'acFond', 'acSpecialFunction', 'seatHeatingLamination'
    ]);
    assert.strictEqual(events[0][1].operationOn2Tier, 'AUS');
    assert.strictEqual(events[1][1].controlTemperatureRightHandAirConditioningRearCompartment, 255);
    assert.strictEqual(events[2][1].operationManualBlowerLevelClimate2SeatRow, 'STUFE_3');
    assert.deepStrictEqual(events[4][1], {
        operationSync: 'SYNCH_AN', operationAUCFront: 'SIGNAL_UNBEFUELLT', operationScent: 'SIGNAL_UNBEFUELLT',
        operationScentSelectionSmell: 'KEINE_AUSWAHL', controlScentIntensity: 'KEINE_AKTION'
    });
    const seat = events[5][1];
    assert.strictEqual(seat.operationFunctionStageSeatClimatePSR, 'STUFE_2');
    for (const side of ['DR', 'PS']) {
        assert.strictEqual(seat['operationStratificationSeatHeater' + side], 8);
        assert.strictEqual(seat['operationFunctionStageSeatHeater' + side], 'SIGNAL_UNBEFUELLT');
        assert.strictEqual(seat['operationFunctionStageSeatClimate' + side], 'SIGNAL_UNBEFUELLT');
    }
    const life = watches.find((s) => s.handlers.focusIndicatorHMI);
    life.handlers.focusIndicatorHMI('RSE_SELECTION_LEFT');
    await rear.remote('direction', 'CENTER', 'right');
    assert.deepStrictEqual(events.slice(-2), [
        ['focusIndicatorHMI', 'RSE_SELECTION_RIGHT'], ['sendDirectionKey', { keyValue: 'CENTER' }]
    ]);
    await rear.setActive(false);
}

async function lateStart() {
    const { rear, events, signals } = fixture();
    await rear.init();
    let grant;
    signals.caller = (method) => {
        if (method === 'startSeatOperation') return new Promise((resolve) => { grant = resolve; });
    };
    const movement = assert.rejects(rear.loungeMode(true), /stopped/);
    const suspend = rear.setActive(false);
    const resume = rear.setActive(true);
    await tick();
    assert.strictEqual(events.length, 1, 'Keep the proxy alive for the outstanding start');
    grant({ requestorID: 0 });
    await Promise.all([movement, suspend, resume]);
    assert.deepStrictEqual(events.slice(0, 2), [
        ['startSeatOperation', { seatPosition: 'FRONT_RIGHT', seatAction: 'SEAT_ADJUSTMENT_HORIZONTAL_FRONT' }],
        ['stopSeatOperation', { requestorID: 0 }]
    ]);
    assert(events.slice(2).every(([name]) => name === 'shutdown'));
    await rear.setActive(false);
}

async function lounge() {
    const { rear, events, signals } = fixture();
    await rear.init();
    const now = Date.now;
    let ms = 0;
    Date.now = () => ms;
    rear.wait = async (delta) => { ms += delta; };
    try {
        await rear.loungeMode(true);
        const steps = events.filter(([method]) => method !== 'aliveSeatOperation');
        assert.deepStrictEqual(steps.slice(0, 4), [
            ['startSeatOperation', { seatPosition: 'FRONT_RIGHT', seatAction: 'SEAT_ADJUSTMENT_HORIZONTAL_FRONT' }],
            ['stopSeatOperation', { requestorID: 0 }],
            ['startSeatOperation', { seatPosition: 'REAR_RIGHT', seatAction: 'SEAT_ADJUSTMENT_FOOTREST_SWING_OUT' }],
            ['stopSeatOperation', { requestorID: 1 }]
        ]);
        assert.strictEqual(steps[4][1].operationFunctionSleepingPositionButtonPSSR, 'TASTE_BETAETIGT');
        assert.strictEqual(steps[5][1].operationFunctionSleepingPositionButtonPSSR, 'KEINE_AKTION');

        // Deactivate precisely between two stages. The reset must not be sent.
        events.length = 0;
        signals.caller = (method) => {
            if (method === 'startSeatOperation') return { requestorID: 2 };
            if (method === 'stopSeatOperation') rear.setActive(false);
        };
        await assert.rejects(rear.loungeMode(false), /stopped/);
        await rear.setActive(false);
        assert.strictEqual(events[0][1].seatAction, 'SEAT_ADJUSTMENT_FOOTREST_RETRACT');
        assert(!events.some(([method]) => method === 'seatAdjustmentPSR'));
    } finally { Date.now = now; }
}

async function manualAndPaired() {
    const { rear, events, signals } = fixture();
    await rear.init();
    const held = assert.rejects(rear.moveSeat('left', 'SEAT_ADJUSTMENT_HEADREST_DOWN', 30000), /stopped/);
    await tick();
    await rear.stopSeatMovement();
    await held;
    assert.strictEqual(events[0][1].seatPosition, 'REAR_LEFT');
    assert.deepStrictEqual(events[1], ['stopSeatOperation', { requestorID: 0 }]);
    signals.caller = (method, data) => {
        if (method === 'startSeatOperation') {
            if (data.seatPosition === 'REAR_RIGHT') throw new Error('Rejected');
            return { requestorID: 7 };
        }
    };
    await assert.rejects(rear.visibilityMode(), /Rejected/);
    assert.deepStrictEqual(events.slice(2).map(([m]) => m), ['startSeatOperation', 'startSeatOperation', 'stopSeatOperation']);
    assert.deepStrictEqual(events[4][1], { requestorID: 7 });
    assert.strictEqual(rear.busy, false);
    await rear.setActive(false);
}

async function releases() {
    const { rear, events, signals } = fixture();
    await rear.init();
    const memory = assert.rejects(rear.recallSeatMemory('right', 2), /interrupted/);
    await tick();
    await rear.setActive(false);
    await memory;
    assert.strictEqual(events[0][1].operationFunctionMemoryButtonPSSR, 'TASTE_2_GEDRUECKT');
    assert.strictEqual(events[1][1].operationFunctionMemoryButtonPSSR, 'KEINE_AKTION');
    assert.strictEqual(events[2][0], 'shutdown');
    await rear.init();
    signals.setter = (field, value) => {
        if (value.operationSwitchRLHSunBlind === 'TASTER_BETAETIGT') throw new Error('Timeout');
    };
    await assert.rejects(rear.shade('left', 'toggle'), /Timeout/);
    assert.strictEqual(events[events.length - 1][1].operationSwitchRLHSunBlind, 'KEINE_ANGABE');
    await rear.setActive(false);
}

async function test() {
    const old = { setInterval, clearInterval };
    const timers = new Set();
    global.setInterval = (fn) => { timers.add(fn); return fn; };
    global.clearInterval = (fn) => timers.delete(fn);
    try {
        await lifecycle(timers);
        await targets();
        await lateStart();
        await lounge();
        await manualAndPaired();
        await releases();
        assert.strictEqual(timers.size, 0);
    } finally { Object.assign(global, old); }
}
test().then(() => console.log('Cockpit rear controls: OK'), (error) => { console.error(error); process.exitCode = 1; });
