'use strict';

// Physical ReadDataByIdentifier payloads only (the 62 + DID header is stripped).
// BMW SG_FUNKTIONEN: IB_G05, HSR_G11, GSZFBCE and VDP_G11.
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
// DC75, ZUG then DRUCK: IIST, ISOLL in mA, PWM (not volts).
function valves(b){
    if(b.length!==56)return null;
    function channel(j,state){
        if(![0,2,4,8,16,32].includes(state))return null;
        const actual=word(b,j),target=word(b,j+2);
        return {amps:u16(actual)?actual/1000:null,
            requested:state===4 && u16(target)?target/1000:null};
    }
    return corners.map((_,i)=>({reb:channel(12*i,b[48+i]),comp:channel(12*i+6,b[52+i])}));
}
// Optional GSZFBCE DA1D: RL RR FL FR, signed angular velocity after
// removing the unsigned offset. Keep 64 counts per rad/s until comparison.
function ticks(b){
    if(b.length!==8)return null;
    const raw=[4,6,0,2].map(i=>word(b,i));
    return raw.every(u16)?raw.map(n=>n-32768):null;
}
const reads={
    speed:[0x29,0xdbe4,speeds],
    rear:[0x2b,0xdb33,b=>b.length===11 && b[2]===1?axle(word(b,0),0.002747,-90):null],
    damper:[0x76,0x400f,dampers],
    valves:[0x76,0xdc75,valves],
    pedal:[0x29,0xd9ef,b=>b.length===1 && (b[0]===0 || b[0]===1)?b[0]:null],
    ticks:[0x18,0xda1d,ticks]
};
const swap=n=>u16(n)?((n&255)<<8 | n>>8):null;
const qualified=q=>q===1 || q===valid;
function front(v){
    const q=v.qualifierSteeringAngleFrontAxleEffective;
    if(!qualified(q) && q!==9 && q!=='SIGNALWERT_IST_GUELTIG_UND_ABGESICHERT__ZUSTAND_S_STATUS_TEMPORAER')return null;
    return axle(swap(v.steeringAngleFrontAxleEffective),0.00274658,-89.99725342);
}
// Despite its name, ActualValueRPMWheel is in 1/64 km/h, NOT angular rate.
function road(v){
    if(v.dummy!=null && v.dummy!==0 && v.dummy!=='RADDREHZAHLFUEHLER_NORMALEBENE')return null;
    return corners.map(c=>{
        const q=v['qualifierActualValueRPMWheel'+c];
        const n=swap(v[(c==='FRH'?'actualValueRPMwheel':'actualValueRPMWheel')+c]);
        return qualified(q) && n!==null && n<65534?(n-32767)/64:null;
    });
}
function feeds(put,now=Date.now){
    const decode=(name,prop,k,offset)=>v=>put(name,u16(v[prop])?v[prop]*k+offset:null);
    let pressure,temperature;
    const pending={};
    function tyres(name,prop){
        return (v,stamp=now())=>{
            if(!(name==='bar'?pressure:temperature)){
                pending[name]={v,prop,t:stamp};
                put(name,null);
                return;
            }
            put(name,corners.map(c=>{
                const n=v['actualValue'+prop+'Tyre'+c];
                if(!u16(n) || n>=65532)return null;
                if(name==='bar'){
                    const p=n/10*pressure;
                    return p>=.5 && p<=6?p:null;
                }
                const celsius=temperature==='C'?n-40:(n-72)*5/9;
                return celsius>=-40 && celsius<=150?celsius:null;
            }),stamp);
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
                    if(now()>=item.t && now()-item.t<=20000)tyres(key,item.prop)(item.v,item.t);
                }
            }
        },
        'de.bmw.infotainment.vehicle.TPMS':{
            statusTyrePressure:tyres('bar','Pressure'),statusTyreTemperature:tyres('temp','Temperature')
        },
        'de.bmw.infotainment.vehicle.Vehicle2':{
            // Same 1/64 km/h centre speed as the DPF page, passive veto only.
            statusCarSpeed2:v=>put('centre',v && u16(v.speedVehicleCentreOfGravity)?
                v.speedVehicleCentreOfGravity/64:null)
        },
        'de.bmw.infotainment.vehicle.CDS2':{
            statusYawVelocityVehicle:decode('yaw','yawVelocityVehicle',0.005,-163.84),
            statusLongitudinalAccelerationMassCenter:decode('acc','longitudinalAccelerationCentreOfGravity',0.002,-65),
            statusLateralAccelerationMassCenter:decode('lateral','lateralAccelerationCentreOfGravity',0.002,-65)
        },
        'de.bmw.chassis.SteeringAngle':{
            SteeringAngleFrontAxleEffective:v=>put('front',front(v))
        },
        'de.bmw.powertrain.Powertrain':{
            ActualValueRPMWheel:v=>put('road',road(v))
        }
    };
}
module.exports={reads,feeds};
