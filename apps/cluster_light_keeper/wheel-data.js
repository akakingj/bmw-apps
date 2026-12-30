'use strict';

// Physical ReadDataByIdentifier payloads only (the 62 + DID header is stripped).
// BMW SG_FUNKTIONEN: DSC_G30N, HSR_G11, VDP_G11. 58C6 is the effective
// axle angle used by Live Data Viewer; never substitute a handwheel angle.
const corners=['FLH','FRH','RLH','RRH'];
const valid='SIGNALWERT_IST_GUELTIG_UND_ABGESICHERT_UND_PLAUSIBILISIERT';
const word=(b,i)=>256*b[i]+b[i+1];
const signed=(b,i)=>(word(b,i)<<16)>>16;
const u16=n=>Number.isInteger(n) && n>=0 && n<65535;
function axle(raw,k,offset) {
    if(!u16(raw))return null;
    const degrees=raw*k+offset;
    return Math.abs(degrees)<90 ? degrees : null;
}
function speeds(b){
    if(b.length!==19)return null;
    return corners.map((_,i)=>{
        const n=signed(b,i*2), quality=b[15+i], direction=b[10+i];
        if(quality<=50 || quality>100 || direction>2 || Math.abs(n)>=32767)return null;
        return {speed:n/100, direction};
    });
}
// 400F VDP__STATUS_INTERNAL_VDC_READ: eight common HS words, then
// ZUG_I, ZUG_HS_U, DRUCK_I, DRUCK_HS_U per corner, then 8 LS flags.
// These are status values, not commands or desired force. No assumed full scale.
function dampers(b){
    if(b.length!==56)return null;
    function valve(i,offset){
        const j=16+8*i+4*offset,ma=word(b,j),mv=word(b,j+2);
        if(b[48+2*i+offset]!==0)return null;
        return {amps:u16(ma)?ma/1000:null,volts:u16(mv)?mv/1000:null};
    }
    return corners.map((_,i)=>({comp:valve(i,1),reb:valve(i,0)}));
}
const reads={
    speed:[0x29,0xdbe4,speeds],
    front:[0x12,0x58c6,b=>b.length===2?axle(word(b,0),0.00274658,-89.99725342):null],
    rear:[0x2b,0xdb33,b=>b.length===11 && b[2]===1?axle(word(b,0),0.002747,-90):null],
    damper:[0x76,0x400f,dampers],
    pedal:[0x29,0xdbf5,b=>b.length===8 && Math.abs(signed(b,0))<32767?signed(b,0)/100:null]
};
function rotation(v){
    // BMW PowertrainTypes.ActualValueRPMWheelWrapper calls its typed
    // StatusRPMSource member "dummy". Reject fallback, fault and empty.
    if(v.dummy!==0 && v.dummy!=='RADDREHZAHLFUEHLER_NORMALEBENE')return null;
    const alive=v.aliveActualValueRPMWheel;
    if(!Number.isInteger(alive) || alive<0 || alive>=15)return null;
    const rates=corners.map(c=>{
        const q=v['qualifierActualValueRPMWheel'+c];
        const n=v[(c==='FRH'?'actualValueRPMwheel':'actualValueRPMWheel')+c];
        return (q===1 || q===valid) && u16(n)?n:null;
    });
    return rates.includes(null)?null:rates;
}
function feeds(put){
    const decode=(name,prop,k,offset)=>v=>put(name,u16(v[prop])?v[prop]*k+offset:null);
    let pressure,temperature;
    const pending={};
    function tyres(name,prop){
        return v=>{
            if(!(name==='bar'?pressure:temperature)){
                pending[name]={v,prop,t:Date.now()};
                put(name,null);
                return;
            }
            put(name,corners.map(c=>{
                const n=v['actualValue'+prop+'Tyre'+c];
                if(!u16(n) || n>=65532)return null;
                if(name==='bar')return n/10*pressure;
                return temperature==='C'?n-40:(n-72)*5/9;
            }));
        };
    }
    return {
        'de.bmw.infotainment.vehicle.Vehicle':{
            statusNewCurrentUnitsStatusExt:v=>{
                const p=v.unitOfMeasurementAirPressure,t=v.unitOfMeasurementTemperature;
                const next=p===1||p==='BAR'?1:p===2||p==='KPA'?0.01:p===3||p==='PSI'?0.0689475729:null;
                const temp=t===1||t==='C'?'C':t===2||t==='F'?'F':null;
                if(pressure!==next)put('bar',null);
                if(temperature!==temp)put('temp',null);
                pressure=next;temperature=temp;
                for(const key of Object.keys(pending)){
                    const item=pending[key];
                    delete pending[key];
                    if(Date.now()-item.t<3000)tyres(key,item.prop)(item.v);
                }
            }
        },
        'de.bmw.infotainment.vehicle.TPMS':{
            statusTyrePressure:tyres('bar','Pressure'),statusTyreTemperature:tyres('temp','Temperature')
        },
        'de.bmw.infotainment.vehicle.CDS2':{
            statusYawVelocityVehicle:decode('yaw','yawVelocityVehicle',0.005,-163.84),
            statusLongitudinalAccelerationMassCenter:decode('acc','longitudinalAccelerationCentreOfGravity',0.002,-65),
            statusLateralAccelerationMassCenter:decode('lateral','lateralAccelerationCentreOfGravity',0.002,-65)
        },
        'de.bmw.powertrain.Powertrain':{
            ActualValueRPMWheel:v=>put('rpm',rotation(v),v.aliveActualValueRPMWheel)
        }
    };
}
module.exports={reads,feeds};
