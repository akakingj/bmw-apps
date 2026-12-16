'use strict';

const assert = require('assert');
const {createCabin, bodyStatus} = require('../apps/cluster_light_keeper/power-cabin');

const unknown = {climate:null, seats:null, screens:null};
const off = {climate:false, seats:false, screens:false};
const zones = ['DR','PS','DRR','PSR'];

// A stored blower level is not evidence that the climate system is running.
function idle() {
    const data = {
        statusACFront:{statusOnDR:'AUS', statusOnPS:'AUS'},
        statusACFond2:{statusOn2Tier:'AUS', statusOn3Tier:'AUS',
            statusManualBlowerLevel2RowOfSeats:'STUFE_3', statusManualBlowerLevel3RowOfSeats:'STUFE_9'},
        statusAirConditionParkFunctions:{statusIndependentVentilate:'STANDLUEFTEN_AUS',
            statusParkHeater:'STANDHEIZUNG_AUS', statusBlower:'SIGNAL_UNGUELTIG'},
        powerStateDetailedLeft:'SHUTDOWN_MODE_USER_OFF',
        powerStateDetailedRight:'FETRAWE_USER_OFF'
    };
    for (const zone of zones) data['statusSeatHeating'+zone] = {['statusSeatHeater'+zone]:0};
    return data;
}

async function run() {
    let values = idle();
    const cabin = createCabin({
        async proxy(iface,instance) {
            return {
                isAvailable:()=>true,
                async getValue(field) {
                    const rear = field.startsWith('powerStateDetailed');
                    if ((rear && !iface.endsWith('.LifecycleRSE')) || instance !== (rear?'Rear':'1'))
                        throw Error('Wrong provider');
                    if (!(field in values)) throw Error('Missing reading');
                    return values[field];
                }
            };
        }
    });
    const read = () => cabin.read(()=>true);
    assert.deepStrictEqual(await read(),off);
    for (const [field,key,on] of [
        ['statusACFront','statusOnDR','EIN'],
        ['statusACFront','statusOnPS','EIN'],
        ['statusACFond2','statusOn2Tier','EIN'],
        ['statusACFond2','statusOn3Tier','EIN'],
        ['statusAirConditionParkFunctions','statusParkHeater','STANDHEIZUNG_EIN'],
        ['statusAirConditionParkFunctions','statusIndependentVentilate','STANDLUEFTEN_EIN']
    ]) {
        values = idle();
        values[field][key] = 'SIGNAL_UNBEFUELLT';
        assert.strictEqual((await read()).climate,null,key+' invalid');
        values = {[field]:{[key]:on}};
        assert.strictEqual((await read()).climate,true,key+' active');
    }
    values = idle();
    values.statusAirConditionParkFunctions.statusBlower = 'GEBLAESE_EIN';
    assert.strictEqual((await read()).climate,true);
    for (const zone of zones) {
        values = idle();
        values['statusSeatHeating'+zone]['statusSeatHeater'+zone] = 15;
        assert.strictEqual((await read()).seats,null,zone+' uninitialised');
        delete values['statusSeatHeating'+zone];
        assert.strictEqual((await read()).seats,null,zone+' absent');
    }
    for (const n of [1,2,3]) {
        values = {statusSeatHeatingPSR:{statusSeatHeaterPSR:n}};
        assert.strictEqual((await read()).seats,true);
    }
    for (const state of ['FULL_ON_USER_ON','ENTERTAINMENT_MODE_USER_ON','WELCOME_SCREEN']) {
        values = {powerStateDetailedRight:state};
        assert.strictEqual((await read()).screens,true);
    }
    values = {...idle(),powerStateDetailedLeft:'SIGNAL_INVALID'};
    assert.strictEqual((await read()).screens,null);
    values = {};
    assert.deepStrictEqual(await read(),unknown,'no stale readings after a failed poll');

    // The rear provider can come online just after initialisation.
    let ready = false;
    const delayed = createCabin({async proxy(iface) {
        if (!iface.endsWith('.LifecycleRSE')) throw Error('Optional provider missing');
        setTimeout(()=>{ready=true;},10);
        return {isAvailable:()=>ready, async getValue() { return ready?'SHUTDOWN_MODE_USER_OFF':null; }};
    }});
    assert.deepStrictEqual(await delayed.read(()=>true),{...unknown,screens:false});
    let active = true, sent = 0;
    const interrupted = createCabin({async proxy() {
        return {isAvailable:()=>true, async getValue(field) {
            sent++;
            active=false;
            return idle()[field];
        }};
    }});
    assert.deepStrictEqual(await interrupted.read(()=>active),unknown);
    assert.deepStrictEqual(await interrupted.read(()=>active),unknown);
    assert.strictEqual(sent,1,'no requests after cancellation');

    // BDC D074 and D542 payloads, excluding the echoed UDS header.
    const wheel = [0,0,0,1,1];
    const lights = Array(19).fill(0);
    const padded = lights.concat(Array(10).fill(0),[253,253,253]);
    assert.deepStrictEqual(bodyStatus(wheel,padded),{wheel:false,lights:false});
    assert.deepStrictEqual(bodyStatus([1,0,0,1,1],null),{wheel:true,lights:null});
    for (const bad of [null,[0,0,0,1],[0,0,0,1,0],[255,0,0,1,1]])
        assert.strictEqual(bodyStatus(bad,lights).wheel,null);
    lights[0]=255; lights[11]=1;
    assert.strictEqual(bodyStatus(null,lights).lights,false,'ignore unassigned and reserve slots');
    assert.strictEqual(bodyStatus(null,lights.slice(0,18)).lights,null,'truncated light status');
    lights[3]=253;
    assert.strictEqual(bodyStatus(null,lights).lights,null,'invalid low beam');
    lights[4]=1;
    assert.strictEqual(bodyStatus(null,lights).lights,true,'daytime running lights confirmed on');

    console.log('Consumer status: explicit off, partial replies, delayed providers, cancellation and BDC states passed.');
}

run().catch(e=>{console.error(e);process.exitCode=1;});
