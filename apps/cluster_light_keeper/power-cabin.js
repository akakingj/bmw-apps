'use strict';

// Only live on/off flags count. In particular, BMW keeps the previous
// blower settings even when a zone has been switched off.
const SEATS = ['DR','PS','DRR','PSR'];
const SOURCES = [
    ['climate.Climate','1',['statusACFront','statusACFond2'].concat(SEATS.map(zone=>'statusSeatHeating'+zone))],
    ['climate.Climate2','1',['statusAirConditionParkFunctions']],
    ['lifecycle.lifecyclerse.LifecycleRSE','Rear',['powerStateDetailedLeft','powerStateDetailedRight']]
];

function anyOn(states) {
    if (states.includes(true)) return true;
    return states.every(state=>state===false) ? false : null;
}

function bit(value) {
    return value===1 || value==='EIN' ? true : value===0 || value==='AUS' ? false : null;
}

function parked(value, prefix) {
    if (value===2 || value===prefix+'_EIN') return true;
    if (value===1 || value===prefix+'_AUS') return false;
    return null;
}

function screen(value) {
    if (['FULL_ON_USER_ON','ENTERTAINMENT_MODE_USER_ON','WELCOME_SCREEN','GOODBYE_SCREEN',99,100,90,92].includes(value)) return true;
    if (['SLEEP_MODE_ALL_OFF','POWERDOWN_MODE_USER_OFF','FLASH_MODE_USER_OFF','SLEEPDELAY_MODE_USER_OFF',
        'RESET_MODE_USER_OFF','SHUTDOWN_MODE_USER_OFF','TEMPSHUTDOWN_USER_OFF','COMMUNICATION_MODE_USER_OFF',
        'FETRAWE_USER_OFF',0,7,8,9,15,34,47,50,70].includes(value)) return false;
    return null;
}

function describe(v) {
    const front=v.statusACFront || {}, rear=v.statusACFond2 || {}, park=v.statusAirConditionParkFunctions || {};
    const climate = anyOn([
        bit(front.statusOnDR), bit(front.statusOnPS), bit(rear.statusOn2Tier), bit(rear.statusOn3Tier),
        parked(park.statusIndependentVentilate,'STANDLUEFTEN'), parked(park.statusParkHeater,'STANDHEIZUNG'),
        // Blower feedback can be invalid when parked ventilation is off.
        park.statusBlower===1 || park.statusBlower==='GEBLAESE_EIN'
    ]);
    const seats = anyOn(SEATS.map(zone=>{
        const level=(v['statusSeatHeating'+zone] || {})['statusSeatHeater'+zone];
        return [0,1,2,3].includes(level) ? level>0 : null;
    }));
    return {climate, seats, screens:anyOn([screen(v.powerStateDetailedLeft),screen(v.powerStateDetailedRight)])};
}

// BDC_G11: D074 switch and coding flags, not the LED or current.
// D542 function 0 is unassigned and 11 reserved. The G12 sends 32
// bytes including trailing FD padding after the documented functions.
function bodyStatus(wheel,lights) {
    const coded=wheel && wheel.length===5 && wheel[4]===1;
    const lamps=lights && (lights.length===19 || lights.length===32);
    return {
        wheel: coded ? bit(wheel[0]) : null,
        lights: lamps ? anyOn(lights.slice(1,11).concat(lights.slice(12,19)).map(bit)) : null
    };
}

function createCabin(signals) {
    const proxies=new Map();
    function open(iface,instance) {
        if (!proxies.has(iface)) {
            const p=Promise.resolve(signals.proxy('de.bmw.infotainment.'+iface,instance))
                .catch(()=>{proxies.delete(iface); return null;});
            proxies.set(iface,p);
        }
        return proxies.get(iface);
    }
    async function read(active) {
        if (!signals || !active()) return describe({});
        const values={};
        let closed=false, timer;
        const current=()=>!closed && active();
        const batch=Promise.all(SOURCES.map(async ([iface,instance,fields])=>{
            try {
                const proxy=await open(iface,instance);
                if (!proxy) return;
                // The MGU can bind a proxy before its provider is ready.
                while (current() && proxy.isAvailable && !proxy.isAvailable())
                    await new Promise(resolve=>setTimeout(resolve,50));
                await Promise.all(fields.map(async field=>{
                    if (!current()) return;
                    try {
                        const value=await proxy.getValue(field,650);
                        if (current() && value!=null) values[field]=value;
                    } catch (_) { /* Missing fields stay unknown for this sample. */ }
                }));
            } catch (_) { /* Optional provider. */ }
        }));
        try {
            await Promise.race([batch,new Promise(done=>{timer=setTimeout(done,1050);})]);
        } finally {
            closed=true;
            clearTimeout(timer);
        }
        return describe(active()?values:{});
    }
    return {read};
}

module.exports={createCabin,bodyStatus};
