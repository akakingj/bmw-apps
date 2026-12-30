'use strict';

const {reads,feeds}=require('./wheel-data');
const estimate=require('./wheel-estimate');
const ttl={speed:850,front:850,rear:850,damper:1700,pedal:1250,
    bar:90000,temp:90000,road:400,ticks:850,valves:1700,yaw:450,acc:450,lateral:450};

// No background job. One TASU request at a time, no retries in Diag,
// at most ten requests total per second, back off stalled or refused DIDs.
function create(ctx,visible,changed,damperTab,now=Date.now){
    let current=null;
    function stop(){
        const s=current;
        if(!s)return;
        current=null;
        clearTimeout(s.timer);
        clearTimeout(s.refresh);
        s.links.forEach(close);
        if(s.diag && s.diag.p)close(s.diag.p);
    }
    function close(link){
        if(link && link.shutdown)Promise.resolve().then(()=>link.shutdown()).catch(()=>{});
    }
    function start(){
        if(current || !visible())return;
        const s=current={links:[],data:{},when:{},meter:estimate.create(),due:{},fail:{},step:0};
        const active=()=>current===s && visible();
        const parked=t=>t>=s.when.speed && t-s.when.speed<400 && s.data.speed &&
            s.data.speed.every(w=>w && w.speed===0 && w.direction===0);
        function canReadRates(t){
            if(!s.checked)return parked(t);
            const age=t-s.when.speed;
            return s.data.speed && age>=0 && age<600 &&
                s.data.speed.every(w=>w && w.direction===1 && w.speed>=40);
        }
        function put(key,value,stamp){
            if(!active())return;
            const t=now();
            s.data[key]=value;s.when[key]=stamp===undefined?t:stamp;
            const why=estimate.interruption(key,value);
            if(why)s.meter.reject(why);
            if(key==='ticks'){
                const at=now();
                s.meter.add(snapshot(at,true),at);
            }else if(key==='speed'){
                if(!value || value.some(w=>!w))s.meter.reject('Waiting for wheel speeds');
                else if(!s.checked)s.meter.reject(s.due.ticks===Infinity?'Angular rates unavailable':
                    parked(t)?'Checking wheel rotation':'Needs one stop to check rotation zero');
                else if(value.some(w=>w.direction!==1 || w.speed<40))s.meter.reject('Waiting for steady travel above 40 km/h');
            }
            if(reads[key] || key==='front' || key==='bar' || key==='temp' ||
                (key==='road' && (!s.paint || t-s.paint>=50))){
                if(key==='road')s.paint=t;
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
        const drive=['rear','speed','ticks','pedal','rear','speed','ticks'];
        let nextRequest=0;
        function schedule(ms){
            clearTimeout(s.timer);
            s.timer=setTimeout(poll,Math.max(1,ms));
        }
        async function poll(){
            if(!active())return;
            const t=now();
            if(t<nextRequest){schedule(nextRequest-t);return;}
            const sequence=damperTab()?['damper','valves']:drive;
            let key,earliest=t+250;
            for(let i=0;i<sequence.length;i++){
                const k=sequence[s.step++%sequence.length];
                if(k==='ticks' && !canReadRates(t))continue;
                if(!s.due[k] || s.due[k]<=t){key=k;break;}
                earliest=Math.min(earliest,s.due[k]);
            }
            if(!key){schedule(earliest-t);return;}
            nextRequest=t+100;
            const [ecu,did,decode]=reads[key],hi=did>>8,lo=did&255;
            let value=null;
            try{
                const b=await s.diag.physical(ecu,0x22,[hi,lo],400,
                    b=>(b[0]===0x62 && b[1]===hi && b[2]===lo) || (b[0]===0x7f && b[1]===0x22),
                    {maxRetries:0,callTimeoutMs:550,hardTimeoutMs:600});
                if(!active())return;
                if(b && b[0]===0x62 && now()-t<=400)value=decode(b.slice(3));
                else if(b && b[0]===0x7f && [0x11,0x31,0x33].includes(b[2]))s.due[key]=Infinity;
            }catch(_){nextRequest=now()+1000;}
            if(!active())return;
            // M-specific on some gearboxes: one availability check per
            // visit, strictly at rest. Never retry a failed capability check.
            if(key==='ticks' && !s.checked){
                if(parked(now()) && value && value.every(n=>n===0))s.checked=true;
                else {value=null;s.due.ticks=Infinity;}
            }
            if(value===null){
                const n=s.fail[key]=(s.fail[key]||0)+1;
                if(n===1)ctx.log.warn('Wheels: '+key+' unavailable');
                if(s.due[key]!==Infinity)s.due[key]=now()+Math.min(30000,1000*Math.pow(2,Math.min(5,n-1)));
            }else{
                s.fail[key]=0;s.due[key]=t+(key==='pedal'?700:300);
            }
            put(key,value,t);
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
        // Fast native road speed is for display only. Reject conflicts.
        if(v.road && v.speed && s.when.road>=s.when.speed)
            v.displaySpeed=v.speed.map((w,i)=>w && Number.isFinite(v.road[i]) &&
                Math.abs(w.speed-v.road[i])<=Math.max(.5,Math.abs(w.speed)*.02)?{speed:v.road[i]}:w);
        v.result=s.meter.result(t);
        if(s.due.ticks===Infinity)v.result.reason='Angular rates unavailable';
        return v;
    }
    return {start,stop,snapshot};
}
module.exports={create};
