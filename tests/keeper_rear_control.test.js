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
        onAvailable: async (proxy, fn) => { proxy.available = fn; fn(true); },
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

async function roofAndLighting() {
    const { rear, events, watches, signals } = fixture();
    await rear.init();
    rear.wait = async () => rear.check();
    const shades = watches.find(s => s.handlers.statusSunroof2);
    const flex = watches.find(s => s.handlers.coneStatusList);
    const ambient = watches.find(s => s.handlers.ambientLightActive);
    const {lights} = rear.state;
    assert.deepStrictEqual(lights, {left:null, right:null, cabin:null, ambient:null});
    await assert.rejects(rear.roofShade('glass'), /Choose/);
    await assert.rejects(rear.setLight('left', 'on'), /Choose/);
    await assert.rejects(rear.setLight('driver', true), /Choose/);
    assert.deepStrictEqual(events, []);
    const release = {
        operationSwitchShadowingFrontSidePanoramicRoof:'KEINE_ANGABE',
        operationSwitchShadowingRearSidePanoramicRoof:'KEINE_ANGABE'
    };
    await rear.roofShade('front');
    await rear.roofShade('rear');
    assert.deepStrictEqual(events.splice(0), [
        ['shadowingRoof', Object.assign({}, release, {operationSwitchShadowingFrontSidePanoramicRoof:'TASTER_BETAETIGT'})],
        ['shadowingRoof', release],
        ['shadowingRoof', Object.assign({}, release, {operationSwitchShadowingRearSidePanoramicRoof:'TASTER_BETAETIGT'})],
        ['shadowingRoof', release]
    ]);
    assert.strictEqual(rear.state.shades.frontRoof, null);
    assert.strictEqual(rear.state.shades.rearRoof, null);
    const front = (pos, err='KEIN_FEHLER') => shades.handlers.statusSunroof2({
        statusPositionSOS:pos, statusErrorSOS:err, statusPositionSHD:'SHD_OFFEN'
    });
    const back = (pos, err='KEIN_FEHLER') => shades.handlers.statusShadowingRoof({
        statusShadowingPanoramicRoofRearSide:pos, statusErrorShadowingPanoramicRoofRearSide:err
    });
    front('SOS_NICHT_GEOEFFNET');
    back('ZWISCHENSTELLUNG');
    assert.strictEqual(rear.state.shades.frontRoof, 'Closed');
    assert.strictEqual(rear.state.shades.rearRoof, 'Partly open');
    front('SIGNAL_UNGUELTIG');
    back('OFFEN');
    assert.strictEqual(rear.state.shades.frontRoof, null);
    assert.strictEqual(rear.state.shades.rearRoof, 'Open');
    front('SOS_OFFEN','TEMPERATURSCHUTZ');
    back('GESCHLOSSEN','SIGNAL_UNGUELTIG');
    assert.strictEqual(rear.state.shades.frontRoof, 'Fault');
    assert.strictEqual(rear.state.shades.rearRoof, null);
    signals.setter = (field, v) => {
        if (v.operationSwitchShadowingRearSidePanoramicRoof === 'TASTER_BETAETIGT') throw new Error('Timeout');
    };
    await assert.rejects(rear.roofShade('rear'), /Timeout/);
    assert.deepStrictEqual(events.pop(), ['shadowingRoof',release]);
    events.length=0;
    for (const [which,on] of [['left',true],['right',false],['cabin',false],['ambient',true]])
        await assert.rejects(rear.setLight(which,on),/No lighting feedback/);
    assert.deepStrictEqual(events.splice(0), [
        ['setReadingLight',{position:'DRIVER_2ND_TIER',enable:true}],
        ['setReadingLight',{position:'PASSENGER_2ND_TIER',enable:false}],
        ['interiorLightActive',false],['ambientLightActive',true]
    ]);
    assert.deepStrictEqual(lights, {left:null, right:null, cabin:null, ambient:null});
    flex.handlers.coneStatusList([
        {position:'DRIVER',activeFunction:'READING_LIGHT'},
        {position:'DRIVER_2ND_TIER',activeFunction:'INTERIOR_LIGHT'},
        {position:'PASSENGER_2ND_TIER',activeFunction:'READING_LIGHT'}
    ]);
    flex.handlers.interiorLightActive(true);
    ambient.handlers.ambientLightActive(false);
    assert.deepStrictEqual(lights, {left:false, right:true, cabin:true, ambient:false});
    flex.handlers.coneStatusList([{position:'DRIVER_2ND_TIER',activeFunction:'UNKNOWN'}]);
    assert.deepStrictEqual(lights, {left:null, right:null, cabin:true, ambient:false});
    flex.proxy.available(false);
    flex.handlers.interiorLightActive(true);
    await assert.rejects(rear.setLight('cabin', true), /not available/);
    assert.strictEqual(lights.cabin,null);
    assert.strictEqual(lights.ambient,false);
    assert.deepStrictEqual(events, []);
    await rear.setActive(false);
}

async function lightingDiscovery() {
    const {rear,signals,events,watches} = fixture();
    const watch = signals.watch;
    let online = false;
    signals.watch = async (...args) => {
        const sub = await watch(...args);
        if (sub.handlers.coneStatusList) {
            sub.available = false;
            sub.proxy.isAvailable = () => online;
        }
        if (sub.handlers.ambientLightActive)
            return {proxy:null,error:'no SOME/IP config for AmbientLight'};
        return sub;
    };
    signals.onAvailable = async () => { throw Error('second listener rejected'); };
    await rear.init();
    const {lighting,lights} = rear.state;
    assert.strictEqual(lighting.flexLight, 'No service');
    assert.strictEqual(lighting.ambientLight, 'Not installed');
    rear.wait = async () => { online=true; };
    signals.read=async f=>f==='coneStatusList'?[{position:4,activeFunction:1}]:null;
    assert.strictEqual(await rear.setLight('right', true),'BMW reports On.');
    assert.deepStrictEqual(events.pop(), ['setReadingLight',{position:'PASSENGER_2ND_TIER',enable:true}]);
    assert.strictEqual(lighting.flexLight,'Online');
    assert.strictEqual(lights.right,true);
    const flex = watches.find(s=>s.handlers.coneStatusList);
    flex.handlers.coneStatusList([{position:3,activeFunction:0},{position:4,activeFunction:1}]);
    assert.strictEqual(lights.left,false);
    assert.strictEqual(lights.right,true);
    const comfort = watches.find(s=>s.handlers.statusAmbientLightInteriorColour);
    const current = {
        statusDynamicInteriorLighting:'AUS', statusDynamicAmbienteIinteriorLighting:'EIN',
        statusBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting:97,
        statusHueInteriorLighting:821, statusHueValueLayer1IndividualGroup:10,
        statusHueValueLayer2IndividualGroup:21, statusHueValueLayer3IndividualGroup:5,
        statusMenuAmbientePanoramicRoofInteriorLighting:'FARBAUSWAHL_6',
        statusModeAmbientePanoramicRoofInteriorLighting:'EIN'
    };
    comfort.handlers.statusAmbientLightInteriorColour(current);
    assert.strictEqual(lights.ambient,true);
    signals.read = async field => {
        assert.strictEqual(field,'statusAmbientLightInteriorColour');
        return {...current, statusHueInteriorLighting:831};
    };
    await assert.rejects(rear.setLight('ambient',false), /still reports On/);
    const unchanged = {
        controlDynamicInteriorLighting:'SIGNAL_UNBEFUELLT', controlDynamicAmbienteInteriorLighting:'SIGNAL_UNBEFUELLT',
        controlBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting:255,
        controlHueInteriorLighting:4095, controlHueValueLayer1IndividualGroup:255,
        controlHueValueLayer2IndividualGroup:255, controlHueValueLayer3IndividualGroup:255,
        controlMenuAmbientePanoramicRoofInteriorLighting:'SIGNAL_UNBEFUELLT',
        controlModeAmbientePanoramicRoofInteriorLighting:'SIGNAL_UNBEFUELLT'
    };
    assert.deepStrictEqual(events.pop(), ['ambientLightInteriorColour', {
        ...unchanged,controlModeAmbientePanoramicRoofInteriorLighting:'AUS'
    }]);
    assert.strictEqual(lights.ambient,true,'request is not a confirmation');
    assert.strictEqual(lighting.brightness,97);
    assert.strictEqual(lighting.colour,6);
    let reads=0;
    signals.read = async () => ++reads<3 ? current :
        {...current,statusBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting:122};
    assert.strictEqual(await rear.changeAmbient('brightness',1),'BMW reports 48%.');
    assert.deepStrictEqual(events.pop(),['ambientLightInteriorColour',{
        ...unchanged,controlBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting:122
    }]);
    assert.strictEqual(lighting.brightness,122);
    signals.read = async () => ({...current,statusMenuAmbientePanoramicRoofInteriorLighting:events.length?12:1});
    await rear.changeAmbient('colour',-1);
    assert.deepStrictEqual(events.pop(),['ambientLightInteriorColour',{
        ...unchanged,controlMenuAmbientePanoramicRoofInteriorLighting:'FARBAUSWAHL_12'
    }]);
    signals.read = async () => ({...current,statusBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting:255});
    await assert.rejects(rear.changeAmbient('brightness',-1),/unavailable/);
    signals.read = async () => ({...current,statusMenuAmbientePanoramicRoofInteriorLighting:'INDIVIDUALMODUS'});
    await assert.rejects(rear.changeAmbient('colour',1),/unavailable/);
    signals.read = async () => ({...current,statusModeAmbientePanoramicRoofInteriorLighting:'AUS'});
    await assert.rejects(rear.changeAmbient('colour',1),/Turn on/);
    signals.read = async () => ({statusModeAmbientePanoramicRoofInteriorLighting:'SIGNAL_UNBEFUELLT'});
    await assert.rejects(rear.setLight('ambient',false), /No changes made/);
    let resolve;
    signals.read = () => new Promise(done => {resolve=done;});
    const pending = assert.rejects(rear.setLight('ambient',false),/cancelled/);
    await tick();
    rear.cancelLighting();
    resolve(current);
    await pending;
    assert.deepStrictEqual(events,[]);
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


// Simulate BMW event delivery separately from getters; a successful write by
// itself must never authorize the next step or clear the saved passenger slot.
function passengerFixture() {
    const f = fixture();
    const {signals, rear} = f;
    const values = {
        statusSeatOccupancy: {statusSeatOccupyingPS:'SITZ_NICHT_BELEGT'},
        statusCarSpeed2: {speedVehicleCentreOfGravity:0},
        statusRequestMMIDisplay: {statusSelectionPopUp:'KEINE_ANFORDERUNG'}
    };
    const subscriptions = {};
    signals.read = async field => values[field];
    signals.on = async (proxy, field, handler) => {
        assert.strictEqual(proxy.spec[field], 'rs');
        if (proxy.spec === manifest['de.bmw.infotainment.misc.SeatFunction']) throw new Error('Unavailable');
        subscriptions[field] = handler;
    };
    const answer = (code, sender='BFS', direction='HMI') => subscriptions.statusRequestMMIDisplay({
        iDSenderInquiryMMIDisplay:sender, statusSelectionPopUp:code, statusDirectionOperationRequest:direction
    });
    const onWrite = async (field,v) => {
        if (v.storeEventMemoryPSS==='M2_SPEICHERN') answer('MEMORYPOSITION_2_GESPEICHERT');
        if (v.operationFunctionResetButtonPSSR==='TASTE_BETAETIGT') answer('RESETPOSITION_ERREICHT','BFSH');
        if (v.operationFunctionMemoryButtonPSS==='TASTE_2_GEDRUECKT') answer('MEMORYPOSITION_2_ERREICHT');
    };
    signals.setter = onWrite;
    return Object.assign(f, {values, subscriptions, answer, onWrite});
}

async function passengerReturn() {
    const now = Date.now;
    let ms = 100;
    Date.now = () => ms;
    const f = passengerFixture();
    const {rear, events, signals, values, subscriptions, answer, onWrite} = f;
    rear.wait = async delta => { ms+=delta; rear.check(); };
    const starts = () => events.filter(([key]) => key==='startSeatOperation');
    const front = () => events.filter(([key]) => key==='seatAdjustmentPS').map(e => e[1]);
    try {
        await rear.init();
        await assert.rejects(rear.loungeMode(true, 4), /slot/);
        await assert.rejects(rear.loungeMode(true, '1'), /slot/);
        values.statusSeatOccupancy.statusSeatOccupyingPS='SITZ_BELEGT';
        await assert.rejects(rear.loungeMode(true, 2), /empty/);
        values.statusSeatOccupancy.statusSeatOccupyingPS='SITZ_NICHT_BELEGT';
        values.statusCarSpeed2.speedVehicleCentreOfGravity=3;
        await assert.rejects(rear.loungeMode(true, 2), /standstill/);
        values.statusCarSpeed2.speedVehicleCentreOfGravity=0;
        assert.strictEqual(front().length,0);

        values.statusRequestMMIDisplay = {iDSenderInquiryMMIDisplay:'BFS', statusSelectionPopUp:'MEMORYPOSITION_2_GESPEICHERT'};
        await assert.rejects(rear.loungeMode(true,2), /save not confirmed/);
        values.statusRequestMMIDisplay = {statusSelectionPopUp:'KEINE_ANFORDERUNG'};
        signals.setter = () => {
            answer('MEMORYPOSITION_1_GESPEICHERT');
            answer('MEMORYPOSITION_2_GESPEICHERT','BFSH');
            answer('MEMORYPOSITION_2_GESPEICHERT','BFS','FAS');
        };
        await assert.rejects(rear.loungeMode(true,2), /save not confirmed/);
        assert.strictEqual(rear.state.loungeSlot,null);
        assert.strictEqual(starts().length,0);
        events.length=0;
        signals.setter=onWrite;
        assert.match(await rear.loungeMode(true,2),/M2 saved/);
        assert.strictEqual(front()[0].selectionSittingPositionMemoryPSS,'BFS');
        assert.strictEqual(front()[1].storeEventMemoryPSS,'KEINE_AKTION');
        assert.strictEqual(events[2][1].seatPosition,'FRONT_RIGHT');
        assert.strictEqual(starts().length,2);
        await rear.setActive(false);
        await rear.setActive(true);
        assert.strictEqual(rear.state.loungeSlot,2);
        events.length=0;
        await assert.rejects(rear.loungeMode(true,3), /already saved/);
        signals.setter = () => answer('RESETPOSITION_ERREICHT','FASH');
        await assert.rejects(rear.loungeMode(false), /Rear reset not confirmed/);
        assert.strictEqual(starts()[0][1].seatAction,'SEAT_ADJUSTMENT_FOOTREST_RETRACT');
        assert.strictEqual(front().length,0);
        assert.strictEqual(rear.state.loungeSlot,2);

        signals.setter = (field,v) => {
            if (v.operationFunctionResetButtonPSSR==='TASTE_BETAETIGT') {
                answer('RESETPOSITION_ERREICHT','BFSH');
                subscriptions.statusSeatOccupancy({statusSeatOccupyingPS:'SITZ_BELEGT'});
            }
        };
        await assert.rejects(rear.loungeMode(false), /front passenger seat/);
        assert.strictEqual(front().length,0);
        signals.setter = async (field,v) => {
            if (v.operationFunctionMemoryButtonPSS === 'TASTE_2_GEDRUECKT') answer('MEMORYPOSITION_2_ABGEBROCHEN');
            else await onWrite(field,v);
        };
        await assert.rejects(rear.loungeMode(false), /BMW stopped/);
        assert.strictEqual(front()[1].operationFunctionMemoryButtonPSS, 'KEINE_AKTION');
        assert.strictEqual(rear.state.loungeSlot,2);
        events.length=0;
        signals.setter=onWrite;
        assert.match(await rear.loungeMode(false), /M2 restored/);
        assert.strictEqual(front().length,2);
        assert.strictEqual(front()[0].operationFunctionMemoryButtonPSS,'TASTE_2_GEDRUECKT');
        assert.strictEqual(front()[1].operationFunctionMemoryButtonPSS,'KEINE_AKTION');
        assert(front().every(v => v.selectionSittingPositionMemoryPSS==='BFS' && v.storeEventMemoryPSS==='KEINE_AKTION'));
        assert.strictEqual(rear.state.loungeSlot,null);
        await rear.loungeMode(true,2);
        events.length=0;
        rear.forgetLounge();
        assert.strictEqual(rear.state.loungeSlot,null);
        assert.deepStrictEqual(events,[]);
        await rear.setActive(false);
    } finally { Date.now=now; }
}

async function test() {
    const old = { setInterval, clearInterval };
    const timers = new Set();
    global.setInterval = (fn) => { timers.add(fn); return fn; };
    global.clearInterval = (fn) => timers.delete(fn);
    try {
        await lifecycle(timers);
        await targets();
        await roofAndLighting();
        await lightingDiscovery();
        await lateStart();
        await lounge();
        await passengerReturn();
        await manualAndPaired();
        await releases();
        assert.strictEqual(timers.size, 0);
    } finally { Object.assign(global, old); }
}
test().then(() => console.log('Cockpit rear controls: OK'), (error) => { console.error(error); process.exitCode = 1; });
