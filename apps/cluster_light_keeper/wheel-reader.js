'use strict';

const {reads,feeds}=require('./wheel-data');
const estimate=require('./wheel-estimate');
const rotation=require('./wheel-rotation');
const ttl={speed:850,front:850,rear:850,damper:1700,pedal:1250,
    bar:90000,temp:90000,road:400,ticks:850,valves:1000,yaw:450,acc:450,lateral:450};

// No background job. One TASU request at a time, no retries in Diag,
// at most ten requests total per second, back off stalled or refused DIDs.
const stopped=v=>v && v.length===4 && v.every(w=>w && w.speed===0 && w.direction===0);
function create(ctx,visible,changed,damperTab,now=Date.now){
    let current=null,resume=null;
    const history=require('./wheel-history').create(ctx.dataDir,ctx.log,now);
    const driveState=require('./wheel-drive').create(ctx,now,()=>{
        resume=null;
        if(current)current.invalidate();
        else driveState.leave();
    });
    function remember(s,t){
        const rotation=s.meter.result(t),reported=s.reported.result(t);
        if(s.checked)history.record(rotation,s.source,t);
        history.record(reported,'DBE4',t);
        return {t,rotation,reported};
    }
    function stop(){
        const s=current;
        if(!s)return;
        const t=now();
        remember(s,t);
        history.flush();
        s.meter.reject('Waiting for fresh data');
        s.reported.reject('Waiting for fresh data');
        if(s.checked && s.witnessed && driveState.idle()){
            resume={source:s.source,meter:s.meter,reported:s.reported,at:t};
        }else{
            resume=null;driveState.leave();history.separate();
        }
        current=null;
        clearTimeout(s.timer);
        clearTimeout(s.refresh);
        s.links.forEach(close);
        if(s.diag && s.diag.p)close(s.diag.p);
    }
    function shutdown(){
        stop();
        resume=null;driveState.leave();history.flush();history.separate();
    }
    function resetTyres(){
        if(!current || !visible() || !stopped(snapshot(now(),true).speed) || now()-current.lastMotion<=400)return false;
        current.invalidate();
        return history.clear();
    }
    function close(link){
        if(link && link.shutdown)Promise.resolve().then(()=>link.shutdown()).catch(()=>{});
    }
    function start(quietUntil=0){
        if(current || !visible())return;
        const s=current={links:[],data:{},when:{},meter:estimate.create(),reported:estimate.create('reported'),
            previous:{},trusted:[],issue:{},due:{},fail:{},step:0,interrupts:0,source:'DA1D',index:0,lastMotion:-Infinity};
        const active=()=>current===s && visible();
        const timely=(a,b,limit=400)=>b>=a && b-a<=limit;
        let zero=null,attempts=0,retryAt=0,epoch=0;
        const startAt=now();
        if(resume && driveState.fresh(startAt) && startAt>=resume.at && startAt-resume.at<600000){
            s.checked=s.witnessed=true;s.source=resume.source;
            s.meter=resume.meter;s.reported=resume.reported;
        }else history.separate();
        resume=null;
        s.invalidate=()=>{
            remember(s,now());history.flush();history.separate();
            epoch++;zero=null;attempts=0;retryAt=0;
            s.source='DA1D';s.index=0;s.checked=s.witnessed=false;
            s.due.ticks=0;s.fail.ticks=0;s.issue.ticks=null;
            s.pending=s.speedWindow=s.summary=null;
            s.meter=estimate.create();s.reported=estimate.create('reported');
            // No callbacks or freshness from the old drive can qualify a set.
            s.data={};s.when={};s.previous={};s.trusted=[];
        };
        driveState.enter();
        let lastPoll=startAt;
        // Passive feeds can veto a standstill check, never authorize one.
        // Latch even a short excursion followed by another zero notification.
        function observeMotion(key,value,t){
            const moving=key==='centre'?Number.isFinite(value) && value!==0:
                value && value.some(n=>Number.isFinite(n) && n!==0);
            if(moving)s.lastMotion=Math.max(s.lastMotion,t);
            if(zero){
                if(t<zero.last)zero.stale=true;
                zero.last=Math.max(zero.last,t);
                if(moving)zero.motion=true;
            }
        }
        function canReadRates(t){
            const age=t-s.when.speed;
            return s.checked && s.data.speed && age>=0 && age<600 &&
                s.data.speed.every(w=>w && w.direction===1 && w.speed>=40);
        }
        // With slow serial replies, rotate the two guards around each read:
        //   rear, speed, rate, brake, speed, rate, rear ...
        // Group by original request times around the rate, never extend a TTL.
        // A bad event in either interval invalidates the entire pending set.
        function complete(key,value,t,when){
            if(!reads[key])return;
            if(key!=='ticks' && s.speedWindow){
                const w=s.speedWindow;
                s.speedWindow=null;
                if((key==='rear' || key==='pedal') && key!==w.guard && Number.isFinite(value) &&
                   when>=w.start && timely(w.start,t,ttl.speed) && timely(when,t) && !damperTab()){
                    w.sample[key]=value;
                    s.reported.add(w.sample,t);
                }else s.reported.reject('Waiting for aligned readings');
                s.summary=null;
            }
            const p=s.pending;
            if(!p)return;
            s.pending=null;
            if((key!=='pedal' && key!=='rear') || p.guard===key || !Number.isFinite(value) ||
                when<=p.start || !timely(p.start,t,ttl.ticks) || !timely(p.start,when,ttl[key]) ||
                !timely(when,t) || damperTab()){
                s.meter.reject('Waiting for aligned readings');
                return;
            }
            p.sample[key]=value;
            s.meter.add(p.sample,t,p.index);
            s.summary=null;
        }
        function put(key,value,stamp,window){
            if(!active())return;
            const t=now();
            const when=stamp===undefined?t:stamp;
            if(key==='road' || key==='centre')observeMotion(key,value,when);
            if(when<s.when[key])return;
            s.data[key]=value;s.when[key]=when;
            if(key==='front' || key==='rear'){
                if(Number.isFinite(value))s.previous[key]={value,when};
            }
            if(key==='damper'){
                if(value)s.previous[key]={value,when};
            }
            if(key==='bar' || key==='temp'){
                // A null group indicates a unit change. Never reuse the previous conversion.
                for(let i=0;i<4;i++){
                    if(!value)delete s.previous[key+i];
                    else if(Number.isFinite(value[i]))s.previous[key+i]={value:value[i],when};
                }
            }
            if(key==='speed' || key==='road'){
                // A diagnostic reply may take 400 ms. Compare native values
                // to the request/reply interval, not just its start. Never
                // change the original request timestamp for sampling.
                if(key==='speed')s.speedReply=t;
                const nearby=s.when.road>=s.when.speed-150 && s.when.road<=s.speedReply+350;
                for(let i=0;i<4;i++){
                    const d=s.data.speed && s.data.speed[i],r=s.data.road && s.data.road[i];
                    if(d && Number.isFinite(r) && nearby){
                        if(Math.abs(d.speed-r)<=Math.max(.5,Math.abs(d.speed)*.02))s.trusted[i]=t;
                        else if(Math.abs(d.speed-r)>3+Math.abs(d.speed)*.05)s.trusted[i]=null;
                    }
                    const useRoad=key==='road' && Number.isFinite(r) && s.trusted[i]!=null && t-s.trusted[i]<=4000;
                    const old=s.previous[i];
                    if((useRoad || key==='speed' && d) && (!old || when>=old.when))
                        s.previous[i]={value:useRoad?r:d.speed,when};
                }
            }
            const why=estimate.interruption(key,value);
            if(key==='ticks' || key==='speed' || why)s.summary=null;
            if(why || (['front','yaw','acc'].includes(key) && !Number.isFinite(value))){
                s.interrupts++;s.pending=s.speedWindow=null;
                s.meter.reject(why || 'Waiting for fresh data');
                s.reported.reject(why || 'Waiting for fresh data');
            }
            complete(key,value,t,when);
            if(key==='ticks'){
                const at=now();
                if(!window)s.meter.add(snapshot(at,true),at,s.index);
                else if(value && !damperTab() && window.interrupts===s.interrupts &&
                        timely(when,at) && Number.isFinite(window.sample[window.guard])){
                    window.sample.ticks=value;
                    s.pending=window;
                }else s.meter.reject('Waiting for aligned readings');
                if(s.source==='single')s.index=value?(s.index+1)%4:0;
            }else if(key==='speed'){
                if(s.meter.confirm)s.meter.confirm(value,t);
                if(s.aligned && value && value.every(w=>w && w.direction===1 && w.speed>=40)){
                    s.speedWindow={sample:snapshot(t,true),start:t,
                        guard:s.when.rear>s.when.pedal?'rear':'pedal'};
                }else s.reported.add(snapshot(t,true),t);
                if(!value || value.some(w=>!w))s.meter.reject('Waiting for wheel speeds');
                else if(!s.checked)s.meter.reject(stopped(value)?'Checking wheel rotation':
                    value.every(w=>w.speed===0)?'Waiting for standstill confirmation':'Automatic rotation check at next stop');
                else if(value.some(w=>w.direction!==1 || w.speed<40))s.meter.reject('Waiting for steady travel above 40 km/h');
            }
            if(reads[key] || key==='front' || key==='bar' || key==='temp' || key==='road'){
                changed(key,value,t);
            }
        }
        const groups=feeds(put,now),getters={},generation={};
        const refreshFields={statusNewCurrentUnitsStatusExt:'units',statusTyrePressure:'bar',statusTyreTemperature:'temp'};
        for(const iface of Object.keys(groups)){
            const handlers=Object.assign({},groups[iface]);
            for(const field of Object.keys(handlers)){
                if(refreshFields[field])handlers[field]=v=>{
                    generation[field]=(generation[field]||0)+1;
                    groups[iface][field](v);
                };
            }
            ctx.signals.watch(iface,'1',handlers,ctx.log).then(link=>{
                if(current!==s){close(link);return;}
                s.links.push(link);
                for(const field of Object.keys(groups[iface])){
                    if(refreshFields[field] && link.proxy && link.proxy.getValue)
                        getters[field]=async()=>{
                            const before=generation[field];
                            const response=await link.proxy.getValue(field,1200);
                            if(active() && response && generation[field]===before)handlers[field](response);
                        };
                }
            }).catch(()=>ctx.log.warn('Wheels: '+iface+' unavailable'));
        }
        // Some MGUs publish tyres before units and then go quiet. Refresh
        // missing/aging fields serially, never leave a runtime poll behind.
        async function refresh(){
            const needs=k=>!s.data[k] || s.data[k].includes(null) || now()-s.when[k]>=60000;
            for(const field of Object.keys(refreshFields)){
                if(!active())return;
                const k=refreshFields[field];
                if(getters[field] && (k==='units'?needs('bar') || needs('temp'):needs(k))){
                    try{await getters[field]();}catch(_){}
                }
            }
            if(active())s.refresh=setTimeout(refresh,5000);
        }
        s.refresh=setTimeout(refresh,5000);
        // DBE4 -> gearbox -> DBE4. Bound each reply and the gaps independently.
        // A slow but timely gearbox reply must not expire the *first* speed sample.
        function finishZero(speed,start,end,quality){
            const z=zero;
            zero=null;
            const moving=z.motion || !!(speed && speed.some(w=>w && (w.speed!==0 || w.direction!==0)));
            const fresh=!z.stale && z.last<=end && timely(z.end,start,200) &&
                timely(start,end) && timely(z.start,end,ttl.ticks) && timely(z.before,end,1400);
            const confirmed=!moving && fresh && !!stopped(speed);
            const valid=z.value && z.value.every(n=>n===0);
            const issue=z.error || (moving?'Motion detected':!confirmed?'Stop check stale':
                valid?null:z.raw.every(n=>n===0)?'All-zero raw words':'Nonzero at standstill');
            const source=s.source,index=s.index;
            s.issue.ticks=issue;
            s.summary=null;
            // Each candidate is bracketed separately. No mode or zero is
            // inferred from DA1D's eight zero bytes, or from km/h.
            const next=(mode,corner)=>{
                s.source=mode;s.index=corner;attempts=0;retryAt=end+200;
                s.issue.ticks=null;
                s.due.ticks=0;
            };
            if(!issue){
                if(source==='single' && index<3)next(source,index+1);
                else{
                    if(source==='DA1D')s.meter.add({speed,ticks:z.value},end);
                    else s.meter=estimate.create('gear');
                    s.checked=true;s.index=0;
                    s.witnessed=!!driveState.fresh(end);
                    s.due.ticks=z.start+300;
                }
            }else if(confirmed && source==='DA1D' && (issue==='All-zero raw words' || z.nrc===0x31)){
                next('batch',0);
            }else if(confirmed && source==='batch' &&
                (z.nrc===0x31 || z.nrc===0x13 || z.partial)){
                next('single',0);
            }else{
                s.meter.reject('Rotation: '+issue);
                const retry=issue==='Stop check stale' && valid && attempts===1;
                retryAt=retry?end+2000:Infinity;
                ctx.log.warn('Wheels: '+source+': '+issue);
            }
            if(ctx.dataDir)try{
                require('./connection-log').saveZero(ctx.dataDir,{
                    outcome:issue || 'Verified',bytes:z.bytes,nrc:z.nrc,source,index,
                    raw:confirmed?z.raw:null,stopped:confirmed,quality,
                    replyMs:z.end-z.start,speedAgeMs:end-start,beforeMs:z.beforeEnd-z.before,
                    beforeQuality:z.quality,beforeGapMs:z.start-z.beforeEnd,
                    afterGapMs:start-z.end,bracketMs:end-z.before,attempt:attempts
                });
            }catch(_){ctx.log.warn('Wheels: could not save zero check');}
        }
        const drive=['rear','speed','ticks','pedal','rear','speed','ticks'];
        const aligned=['rear','speed','ticks','pedal','speed','ticks'];
        // TASU replies carry no client ID. Let any outstanding Home HSR
        // read expire before sending another one from the full reader.
        let nextRequest=Math.min(quietUntil,startAt+600);
        function schedule(ms){
            clearTimeout(s.timer);
            s.timer=setTimeout(poll,Math.max(1,ms));
        }
        async function poll(){
            if(!active())return;
            const t=now();
            if(t<lastPoll || t-lastPoll>10000 || (s.witnessed && driveState.expired(t))){
                s.invalidate();
                if(t<lastPoll)nextRequest=t+100;
            }
            lastPoll=t;
            if(t<nextRequest){schedule(nextRequest-t);return;}
            const sequence=damperTab()?['damper','valves']:s.aligned?aligned:drive;
            let key,earliest=t+250;
            if(zero && zero.read){
                if(damperTab() || !timely(zero.end,t,200) || t<zero.last){
                    finishZero(null,t,t,null);
                }else if(t<s.due.speed){
                    schedule(s.due.speed-t);return;
                }else key='speed';
            }else if(zero){
                if(!damperTab() && !zero.motion && !zero.stale && t>=zero.last &&
                    timely(zero.beforeEnd,t,200)){
                    key='ticks';
                    zero.start=t;
                    zero.last=t;
                    attempts++;
                    s.issue.ticks=null;
                }else zero=null;
            }
            for(let i=0;!key && i<sequence.length;i++){
                const k=sequence[s.step++%sequence.length];
                if(k==='ticks' && !canReadRates(t))continue;
                if(!s.due[k] || s.due[k]<=t){key=k;break;}
                earliest=Math.min(earliest,s.due[k]);
            }
            if(!key){schedule(earliest-t);return;}
            if(key==='speed' && !s.checked && !zero && t>=retryAt && t-s.lastMotion>400 &&
                (s.when.speed===undefined || t>s.when.speed))
                zero={before:t,last:t};
            const post=key==='speed' && zero && zero.read;
            if(post)zero.last=t;
            nextRequest=t+100;
            const window=key==='ticks' && s.checked && s.aligned?{
                sample:snapshot(t,true),start:t,index:s.index,interrupts:s.interrupts,
                guard:s.when.rear>s.when.pedal?'rear':'pedal'
            }:null;
            const started=epoch;
            const [ecu,did,decode]=reads[key];
            const whole=key==='ticks' && s.source!=='DA1D';
            const request=whole?rotation.request(s.source,s.index):[did>>8,did&255];
            const [hi,lo]=request;
            let value=null,issue='Timed out',reply=null,quality=null,end;
            try{
                const b=await s.diag.physical(ecu,0x22,request,400,
                    b=>(b[0]===0x62 && b[1]===hi && b[2]===lo) || (b[0]===0x7f && b[1]===0x22),
                    {maxRetries:0,callTimeoutMs:550,hardTimeoutMs:600});
                if(!active())return;
                end=now();
                reply=b;
                if(b && b[0]===0x62 && b[1]===hi && b[2]===lo && timely(t,end)){
                    if(key==='speed' && b.length===22)quality=Array.from(b.slice(18,22));
                    value=whole?rotation.decode(b,s.source,s.index):decode(b.slice(3));
                    issue='Invalid response';
                }else if(b && b[0]===0x7f){
                    const code=b[2];
                    issue=[0x11,0x31].includes(code)?'Unsupported':code===0x33?'Access denied':'Request refused';
                    if([0x11,0x31,0x33].includes(code))s.due[key]=Infinity;
                }
            }catch(_){end=now();issue='Connection error';}
            if(!active())return;
            if(started!==epoch){schedule(Math.max(15,nextRequest-now()));return;}
            if(key==='ticks' && s.checked){
                // Never reuse a previous zero after a changed encoding, a
                // rejected source, or repeated loss of the gearbox response.
                if((value && value.some(n=>n<=0)) ||
                   (!value && (issue==='Invalid response' || s.due.ticks===Infinity || (s.fail.ticks||0)>=2))){
                    s.invalidate();
                    schedule(Math.max(15,nextRequest-now()));return;
                }
            }
            if(key==='ticks' && !s.checked){
                // Keep one candidate private until the next serialized speed
                // reply. A failed gearbox response is terminal for this visit.
                const positive=reply && reply[0]===0x62 && reply[1]===hi && reply[2]===lo;
                const bytes=positive?reply.length-3:null;
                if(positive && issue==='Invalid response' && !value)
                    issue=bytes===(whole?request.length*1.5-2:8)?'Invalid rotation word':'Unexpected reply length';
                if(end<zero.last)zero.stale=true;
                Object.assign(zero,{read:true,end,last:end,bytes,value,error:value?null:issue,
                    partial:positive && timely(t,end) && s.source==='batch' && bytes===1 && reply[3]===40,
                    raw:whole?(value && value.map(x=>x+40)):bytes===8 && timely(t,end)?
                        [3,5,7,9].map(i=>256*reply[i]+reply[i+1]):null,
                    nrc:reply && reply[0]===0x7f?reply[2]:null});
                schedule(Math.max(15,nextRequest-end));
                return;
            }
            s.issue[key]=value===null?issue:null;
            if(value===null){
                const n=s.fail[key]=(s.fail[key]||0)+1;
                if(n===1)ctx.log.warn('Wheels: '+key+': '+issue);
                if(s.due[key]!==Infinity)s.due[key]=now()+Math.min(30000,1000*Math.pow(2,Math.min(5,n-1)));
            }else{
                s.fail[key]=0;
                s.due[key]=t+({pedal:700,speed:250,rear:220,damper:290,valves:650}[key]||300);
            }
            put(key,value,t,window);
            if(key==='speed' && (s.checked || retryAt===Infinity) && value){
                if(!s.aligned && end-t>210){s.aligned=true;s.step=0;}
                else if(s.aligned && end-t<140){s.aligned=false;s.step=0;}
            }
            if(key==='speed' && zero){
                if(post)finishZero(value,t,end,quality);
                else if(!stopped(value) || !timely(t,end) || end<zero.last || zero.motion || zero.stale)
                    zero=null;
                else Object.assign(zero,{beforeEnd:end,last:end,quality});
            }
            if(active())schedule(Math.max(15,nextRequest-now()));
        }
        const {Diag}=require('./kit/diag');
        const diag=new Diag(ctx.signals,ctx.log);
        diag.quiet=true;
        diag.init().then(()=>{
            if(!active() || diag.error){close(diag.p);return;}
            s.diag=diag;
            poll();
        });
    }
    function snapshot(t,inputsOnly){
        const s=current,v={};
        if(!s)return v;
        for(const key of Object.keys(ttl)){
            const age=t-s.when[key];
            v[key]=age>=0 && age<=ttl[key]?s.data[key]:null;
        }
        if(inputsOnly)return v;
        // Keep display-only history separate from the sampling inputs.
        // Never re-stamp held values or substitute them into an estimate.
        v.held={};v.age=0;
        function hold(k,limit){
            const old=s.previous[k],age=old?t-old.when:-1;
            if(age<0 || age>limit)return null;
            v.held[k]=true;v.age=Math.max(v.age,age);
            return old.value;
        }
        if(damperTab()){
            if(!v.damper)v.damper=hold('damper',4000);
            // The damper tab polls valves only. Reuse its active passive
            // subscriptions for the artwork, outside all estimator inputs.
            const age=t-s.when.centre;
            v.centre=age>=0 && age<=400?s.data.centre:null;
            v.speed=null;
        }else{
            for(const k of ['front','rear'])if(!Number.isFinite(v[k]))v[k]=hold(k,4000);
            for(const k of ['bar','temp'])v[k]=[0,1,2,3].map(i=>v[k] && Number.isFinite(v[k][i])?v[k][i]:hold(k+i,105000));
        }
        if(!damperTab())v.displaySpeed=[0,1,2,3].map(i=>{
            const d=v.speed && v.speed[i],r=v.road && v.road[i];
            if(Number.isFinite(r) && s.trusted[i]!=null && t-s.trusted[i]<=4000 &&
                (!d || s.when.road>=s.when.speed))return {speed:r};
            if(d)return d;
            const prev=hold(i,3000);
            return prev===null?null:{speed:prev};
        });
        // Values and age flags repaint more often than the rolling aggregate.
        if(!s.summary || t<s.summary.t || t-s.summary.t>=200)
            s.summary=remember(s,t);
        v.history=history.list(t);v.saveFailed=history.failed();
        v.canReset=!!stopped(v.speed) && t-s.lastMotion>400;
        v.result=Object.assign({},s.summary.rotation);
        v.reported=s.summary.reported;
        if(s.issue.ticks)v.result.reason='Rotation: '+s.issue.ticks;
        else if(!s.checked && s.when.speed===undefined)v.result.reason='Rotation not sampled';
        // Steering or braking while parked must not hide the verified zero.
        // This is a label only: the meters still reject every interruption.
        if(stopped(v.speed) && t-s.lastMotion>400){
            v.reported=Object.assign({},v.reported,{reason:'Waiting for steady travel above 40 km/h'});
            if(!s.issue.ticks){
                v.result.reason=s.checked?(s.source==='DA1D'?'Zero verified. Waiting for steady travel':
                    'Gearbox zero verified. Waiting for steady travel'):
                    s.source==='single'?'Checking wheel '+(s.index+1)+' of 4':
                    s.source==='batch'?'Checking gearbox wheel rates':'Checking wheel rotation';
                if(!v.result.n)delete v.result.detail;
            }
        }
        if(s.issue.ticks)delete v.result.detail;
        return v;
    }
    return {start,stop,shutdown,snapshot,resetTyres};
}
module.exports={create};
