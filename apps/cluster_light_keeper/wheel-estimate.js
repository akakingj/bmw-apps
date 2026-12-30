'use strict';

// Percent throughout, positive = rear circumference larger. Only the ratio
// of two axle means from the SAME angular-rate telegram is used. DSC km/h
// may have tyre corrections. A separate meter compares reported speeds only.
const nominal=100*((21*25.4+2*295*.30)/(21*25.4+2*255*.35)-1);
const mean=a=>a.reduce((s,n)=>s+n,0)/a.length;
const spread=(a,b)=>Math.abs(a-b)/((a+b)/2);
const median=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)];
// A brief turn or brake event can occur between two DSC speed replies.
// A disqualifying notification immediately breaks the steady interval.
function interruption(key,value){
    if(!Number.isFinite(value))return null;
    const abs=Math.abs(value);
    if((key==='front' && abs>.6) || (key==='rear' && abs>.25) ||
        (key==='yaw' && abs>.6) || (key==='lateral' && abs>.45))return 'Turning';
    if(key==='pedal' && abs>.5)return 'Brake pedal active';
    if(key==='acc' && abs>.45)return 'Speed changing';
    return null;
}
function create(kind){
    const speedsOnly=kind==='reported';
    let zero=false, last=null, start=null, samples=[], reason='Waiting for wheel data';
    function reject(why){
        start=null;last=null;reason=why;
    }
    function add(s,now){
        if(!s.speed || s.speed.length!==4 || s.speed.some(w=>!w || !Number.isFinite(w.speed)))return reject('Waiting for wheel speeds');
        const v=s.speed.map(w=>w.speed), speed=mean(v);
        if(!speedsOnly){
            if(!s.ticks || s.ticks.length!==4 || !s.ticks.every(Number.isFinite))return reject('Wheel rotation unavailable');
            if(v.every(n=>n===0) && s.speed.every(w=>w.direction===0) && s.ticks.every(n=>n===0))zero=true;
            if(!zero)return reject('Zero check pending until parked');
        }
        if(Math.min(...v)<40 || s.speed.some(w=>w.direction!==1))return reject('Waiting for steady travel above 40 km/h');
        if(!Number.isFinite(s.front))return reject('Front axle angle unavailable');
        if(!Number.isFinite(s.rear))return reject('Rear axle angle unavailable');
        if(!Number.isFinite(s.yaw))return reject('Yaw rate unavailable');
        if(!Number.isFinite(s.acc))return reject('Acceleration unavailable');
        if(s.pedal!==0 && s.pedal!==1)return reject('Brake switch unavailable');
        for(const key of ['pedal','front','rear','yaw','lateral','acc']){
            const why=interruption(key,s[key]);
            if(why)return reject(why);
        }
        const r=speedsOnly?v:s.ticks;
        // The speed/radius check rejects implausible units; it never
        // calibrates one axle to the other or supplies missing rotation.
        if(!speedsOnly && r.some((n,i)=>n<=0 || Math.abs(n/64*(i<2 ? .35595:.3552)*3.6/v[i]-1)>.08))
            return reject('Rotation does not match speed');
        if([r,v].some(a=>spread(a[0],a[1])>.005 || spread(a[2],a[3])>.005 ||
            spread(a[0]+a[1],a[2]+a[3])>.04))return reject('Wheel speeds diverge');
        // Speed: rear faster is positive. Circumference: rear larger is positive.
        const f=r[0]+r[1],b=r[2]+r[3];
        const value=100*((speedsOnly?b/f:f/b)-1);
        const dt=last?now-last.time:0;
        if(last && dt<=0)return;
        if(last && (dt>1100 || Math.abs(speed-last.speed)>dt*.002+0.12 ||
            Math.abs(value-last.value)>.45))return reject('Waiting for steady speeds');
        if(start===null)start=now;
        last={time:now,speed,value};
        if(now-start<2500){reason='Checking stability';return;}
        reason='Sampling';
        samples.push({time:now,value,dt,precision:(speedsOnly?1:100)/Math.min(...r)});
        if(samples.length>360)samples.shift();
    }
    function result(now){
        if(last && (now<last.time || now-last.time>1100))reject('Waiting for fresh data');
        while(samples.length && (now-samples[0].time>180000 || samples[0].time>now))samples.shift();
        const n=samples.length,sec=samples.reduce((sum,s)=>sum+s.dt,0)/1000;
        const out={reason,n,sec,confidence:n?'Collecting':'—',value:null,advice:false};
        if(n<15 || sec<8)return out;
        const a=samples.map(s=>s.value),centre=median(a),noise=median(a.map(x=>Math.abs(x-centre)));
        const precision=median(samples.map(s=>s.precision));
        const good=a.filter(x=>Math.abs(x-centre)<=Math.max(.15,noise*3));
        if(good.length<n*.85 || noise>.15 || precision>.5){
            out.confidence='Insufficient';
            out.detail=precision>.5?'Resolution too low for an estimate':
                noise>.15?'Readings vary too much': 'Too many inconsistent samples';
            return out;
        }
        out.value=mean(good);
        out.confidence=sec>=30 && noise<.075 && precision<.15?'Consistent':'Limited';
        if(speedsOnly)return out;
        // Advisory is a repeatability check, not a transfer-case limit.
        const margin=Math.max(.35,4*noise,2*precision);
        const delta=out.value-nominal;
        out.advice=sec>=45 && Math.abs(out.value)>margin &&
            a.filter(x=>(x-nominal)*Math.sign(delta)>margin && x*Math.sign(out.value)>margin).length>=.9*n;
        return out;
    }
    return {add,result,reject};
}
module.exports={create,nominal,interruption};
