'use strict';

const assert = require('assert');
const {createCabin} = require('../apps/cluster_light_keeper/power-cabin');

async function run() {
    const values = {
        statusACFront: {statusOnDR:'EIN',statusOnPS:'AUS'},
        statusAirConditionDRStatus: {statusBlowerSettingDR:12,statusBlowerAutomaticDR:'GEBLAESEAUTOMATIK_AUS'},
        statusAirConditionPSStatus: {statusBlowerSettingPS:24,statusBlowerAutomaticPS:'GEBLAESEAUTOMATIK_AUS'},
        statusACFond2: {statusOn2Tier:'EIN',statusModeAirConditioning2Tier:'AUS',statusManualBlowerLevel2RowOfSeats:'STUFE_3'},
        statusACFrontFunctions: {statusDefrost:'DEFROST_EIN'},
        statusAirConditionParkFunctions: {statusBlower:'GEBLAESE_EIN'},
        returnRearWindowHeating: {statusRearWindowHeating:'ON'},
        statusSteeringWheelHeating: {actualIntensityLevel:0,configuredIntensityLevel:2},
        statusSeatHeatingDR: {statusSeatHeaterDR:2},
        statusSeatHeatingPS: {statusSeatHeaterPS:15},
        statusSeatClimatePSR: {statusSeatClimatePSR:'STUFE_1'},
        statusSeatClimateDRR: {statusSeatClimateDRR:'SIGNAL_UNGUELTIG'},
        statusSeatMassageRL: {statusMassageRLH:'MASSAGE_INAKTIV',statusIntensityPneumaticSeatRLH:'STUFE_3'},
        statusSeatMassageRR: {statusMassageRRH:'MASSAGE_AKTIV'},
        powerStateDetailedLeft:'FULL_ON_USER_ON',
        powerStateDetailedRight:'FETRAWE_USER_OFF'
    };
    let opens = 0, active = true, disconnected = false;
    const calls = [];
    const cabin = createCabin({
        async proxy(iface,instance) {
            opens++;
            const screens = iface.endsWith('.LifecycleRSE');
            return {
                isAvailable:()=>!disconnected,
                async getValue(field,timeout) {
                    calls.push({field,timeout,instance,screens});
                    if (!(field in values)) throw new Error('Unsupported');
                    return values[field];
                }
            };
        }
    });
    const read = () => cabin.read(()=>active);
    assert.deepStrictEqual(await read(),['Front blower · 4','Rear blower · 3','Front defrost',
        'Rear defrost','Driver heat · 2','Right rear vent · 1','Left rear screen','Right massage']);
    assert(calls.every(c => c.timeout > 0 && c.timeout <= 1000 && c.instance === (c.screens?'Rear':'1')));
    const first = opens;
    for(const k of Object.keys(values)) delete values[k];
    values.statusACFond2 = {statusOn2Tier:'AUS',statusModeAirConditioning2Tier:'EIN',statusManualBlowerLevel2RowOfSeats:'STUFE_8'};
    values.statusAirConditionParkFunctions = {statusBlower:'GEBLAESE_EIN',statusParkHeater:'STANDHEIZUNG_EIN'};
    values.returnRearWindowHeating = {statusRearWindowHeating:'OVERLOAD',rearWindowHeating:true};
    values.statusSteeringWheelHeating = {actualIntensityLevel:1};
    assert.deepStrictEqual(await read(),['Parked blower','Parking heater','Steering wheel heat']);
    assert.strictEqual(opens,first,'reused the proxies without caching any readings');
    disconnected = true;
    const before = calls.length;
    assert.deepStrictEqual(await read(),[]);
    assert.strictEqual(calls.length,before);
    active = false;
    assert.deepStrictEqual(await read(),[]);
    assert.strictEqual(calls.length,before);
    active = true;
    let sent = 0;
    const interrupt = createCabin({proxy:async()=>({async getValue() {
        sent++;
        active = false;
        return {statusOnDR:'EIN',statusSeatHeaterDR:2};
    }})});
    assert.deepStrictEqual(await interrupt.read(()=>active),[]);
    assert.strictEqual(sent,1,'no requests after cancellation');
    let release, lateCalls = 0;
    const partial = createCabin({
        async proxy(iface) {
            if (iface.endsWith('.ClimateMaster')) return new Promise(resolve => { release = resolve; });
            return {async getValue(field) { return field === 'powerStateDetailedRight' ? 'ENTERTAINMENT_MODE_USER_ON' : null; }};
        }
    });
    assert.deepStrictEqual(await partial.read(()=>true),['Right rear screen']);
    release({getValue(){ lateCalls++; }});
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(lateCalls,0,'a late connection must not launch more requests');
    console.log('Cabin status: current signals, optional failures, off/invalid states, reuse and cancellation passed.');
}

run().catch(e=>{console.error(e);process.exitCode=1;});
