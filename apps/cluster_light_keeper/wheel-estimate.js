'use strict';

// Percent throughout, positive = rear circumference larger. The fine path compares one angular-rate telegram.
// Whole-rad/s values have a separate, interval-only estimator. DSC km/h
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

// The single-byte records quantize to whole rad/s. Estimate a range, not a
// fabricated extra decimal. Every observed angular rate has up to one count
// of uncertainty (no assumed rounding method). In sequential mode never
// concatenate separate readings into a synthetic live telegram. Group only
// completed, time-bounded observations during the SAME steady run.
function coarse(){
    let group=[],last=null,streak=null,reason='Waiting for wheel data';
    const rows=[];
    let pending=null,cache=null;
    // The following qualified speed telegram bounds the change in speed
    // over the rate observation. An unbounded set cannot refine the band.
    function confirm(speed,t){
        const p=pending;pending=null;
        if(!p || t<=p.t || t-p.t>850 || !speed || speed.length!==4 ||
            speed.some(w=>!w || !Number.isFinite(w.speed) || w.direction!==1 || w.speed<40))return;
        const v=speed.map(w=>w.speed);
        if(spread(v[0],v[1])>.005 || spread(v[2],v[3])>.005 || spread(v[0]+v[1],v[2]+v[3])>.04)return;
        const after=mean(v);
        if(Math.abs(after-p.speed)>.15)return;
        p.after=after;
        cache=null;
        if(p.complete){const set=p.complete;delete p.complete;commit(set,true,p.t);}
    }
    function reject(why){
        pending=null;group=[];last=streak=null;reason=why;
    }
    function add(s,t,v,index){
        const q=s.ticks;
        const split=q && q.length===1;
        if(!q || (!split && q.length!==4) || (split && ![0,1,2,3].includes(index)))
            return reject('Waiting for gearbox readings');
        const speed=mean(v);
        for(let i=0;i<q.length;i++){
            const k=split?index:i;
            if(!Number.isInteger(q[i]) || q[i]<=0 ||
               Math.abs(q[i]*(k<2 ? .35595 : .3552)*3.6/v[k]-1)>.08)
                return reject('Rotation does not match speed');
        }
        if(last && (t<=last.t || t-last.t>1100 || Math.abs(speed-last.speed)>.12+(t-last.t)*.002))
            return reject('Waiting for steady speeds');
        if(!last)streak=t;
        const dt=last?t-last.t:0;
        last={t,speed};
        if(t-streak<2500){reason='Checking stability';return;}
        pending={speed,t};
        if(!split)group=q.map((rate,i)=>({rate,speed,t,dt:i?0:dt,interval:pending}));
        else{
            if(index===0)group=[];
            if(group.length!==index){reason='Waiting for a full wheel set';return;}
            group.push({rate:q[0],speed,t,dt,interval:pending});
            if(group.length<4){reason=rows.length?'Sampling':'Reading all four wheels';return;}
        }
        const set=group;group=[];
        // A grouped reply samples all wheels together. Separate reads must
        // each be bracketed by stable DSC speeds before counting the set.
        if(split){
            if(set.slice(0,3).some(x=>x.interval.after===undefined))
                return reject('Waiting for aligned readings');
            pending.complete=set;
            return;
        }
        commit(set,false,t);
    }
    function commit(set,split,t){
        const speeds=set.map(x=>x.speed);
        if(split)for(const x of set)speeds.push(x.interval.after);
        const lo=Math.min(...speeds),hi=Math.max(...speeds);
        if(t-set[0].t>3300 || hi-lo>.15)return reject('Waiting for steady speeds');
        // Compare both sides allowing for one quantization bin. A common
        // road-speed reference only bounds drift between separate reads.
        const [fl,fr,rl,rr]=set.map(x=>x.rate);
        if(Math.abs(fl-fr)>1 || Math.abs(rl-rr)>1 || spread(fl+fr,rl+rr)>.04)
            return reject('Wheel speeds diverge');
        const f=(fl+fr)/2,r=(rl+rr)/2;
        const drift=split?(hi+.12)/(lo-.12):1;
        const lower=100*((f-1)/(r+1)/drift-1);
        const upper=100*((f+1)/(r-1)*drift-1);
        rows.push({time:set[0].t,at:t,dt:set.reduce((a,x)=>a+x.dt,0),lower,upper,
            q:[fl,fr,rl,rr],intervals:split?set.map(x=>x.interval):[set[0].interval]});
        cache=null;
        if(rows.length>360)rows.shift();
        reason='Sampling';
    }
    function result(now){
        if(last && (now<last.t || now-last.t>1100))reject('Waiting for fresh data');
        while(rows.length && (now-rows[0].time>180000 || rows[0].time>now)){rows.shift();cache=null;}
        const n=rows.length,sec=rows.reduce((a,x)=>a+x.dt,0)/1000;
        const out={reason,n,sec,at:n?rows[n-1].at:null,confidence:'Collecting',value:null,coarse:true};
        if(n<15 || sec<8)return out;
        const low=Math.max(...rows.map(x=>x.lower)),high=Math.min(...rows.map(x=>x.upper));
        if(high-low<.01){
            out.detail='Rotation ranges disagree';out.confidence='Insufficient';
            return out;
        }
        if(!cache){
            const measured=[];
            for(const row of rows){
                if(row.intervals.some(x=>x.after===undefined))continue;
                const speeds=[];
                for(const x of row.intervals)speeds.push(x.speed,x.after);
                const lo=Math.min(...speeds),hi=Math.max(...speeds);
                if(hi-lo<=.15)measured.push({q:row.q,lowSpeed:lo-.12,highSpeed:hi+.12});
            }
            const fit=measured.length>=n*.85?require('./wheel-rotation').refine(measured):null;
            cache=fit && fit[0]>=low && fit[1]<=high?fit:[low,high];
        }
        out.range=[Math.floor(cache[0]*10)/10,Math.ceil(cache[1]*10)/10];
        out.confidence='Limited';
        return out;
    }
    return {add,result,reject,confirm};
}
function create(kind){
    const gear=kind==='gear'?coarse():null;
    const speedsOnly=kind==='reported';
    let zero=false, last=null, start=null, samples=[], reason='Waiting for wheel data';
    function reject(why){
        if(gear)gear.reject(why);
        start=null;last=null;reason=why;
    }
    function add(s,now,index){
        if(!s.speed || s.speed.length!==4 || s.speed.some(w=>!w || !Number.isFinite(w.speed)))return reject('Waiting for wheel speeds');
        const v=s.speed.map(w=>w.speed), speed=mean(v);
        if(!speedsOnly && !gear){
            if(!s.ticks || s.ticks.length!==4 || !s.ticks.every(Number.isFinite))return reject('Wheel rotation unavailable');
            if(v.every(n=>n===0) && s.speed.every(w=>w.direction===0) && s.ticks.every(n=>n===0))zero=true;
            if(!zero)return reject('Automatic rotation check at next stop');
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
        if(gear){
            if(spread(v[0],v[1])>.005 || spread(v[2],v[3])>.005 ||
                spread(v[0]+v[1],v[2]+v[3])>.04)return reject('Wheel speeds diverge');
            return gear.add(s,now,v,index);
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
        if(gear)return gear.result(now);
        if(last && (now<last.time || now-last.time>1100))reject('Waiting for fresh data');
        while(samples.length && (now-samples[0].time>180000 || samples[0].time>now))samples.shift();
        const n=samples.length,sec=samples.reduce((sum,s)=>sum+s.dt,0)/1000;
        const out={reason,n,sec,at:n?samples[n-1].time:null,confidence:n?'Collecting':'—',value:null,advice:false};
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
    return {add,result,reject,confirm:gear && gear.confirm};
}
module.exports={create,nominal,interruption};
