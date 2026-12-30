'use strict';

const {reads,feeds}=require('./wheel-data');
const estimate=require('./wheel-estimate');
const ttl={speed:850,front:850,rear:850,damper:1700,pedal:1250,
    bar:90000,temp:90000,rpm:400,yaw:450,acc:450,lateral:450};

// No background job. One TASU request at a time, no retries in Diag,
// at most ten requests total per second, back off stalled or refused DIDs.
function create(ctx,visible,changed,damperTab,now=Date.now){
    let current=null;
    function stop(){
        const s=current;
        if(!s)return;
        current=null;
        clearTimeout(s.timer);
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
        let rpmCount=0,used=0;
        function put(key,value,alive){
            if(!active())return;
            const t=now();
            if(key==='rpm'){
                if(value && alive!==undefined && s.alive===alive)return;
                s.alive=alive;rpmCount++;
            }
            const why=estimate.interruption(key,value);
            if(why)s.meter.reject(why);
            s.data[key]=value;s.when[key]=t;
            if(key==='speed'){
                const v=snapshot(t);
                if(used===rpmCount)v.rpm=null;
                used=rpmCount;
                s.meter.add(v,t);
            }
            if(reads[key] || key==='bar' || key==='temp')changed(key,value,t);
        }
        const groups=feeds(put);
        for(const iface of Object.keys(groups)){
            ctx.signals.watch(iface,'1',groups[iface],ctx.log).then(link=>{
                if(current===s)s.links.push(link);else close(link);
            }).catch(()=>ctx.log.warn('Wheels: '+iface+' unavailable'));
        }
        const drive=['front','rear','speed','front','rear','pedal','speed'];
        let nextRequest=0;
        function schedule(ms){
            clearTimeout(s.timer);
            s.timer=setTimeout(poll,Math.max(1,ms));
        }
        async function poll(){
            if(!active())return;
            const t=now();
            if(t<nextRequest){schedule(nextRequest-t);return;}
            const sequence=damperTab()?['damper']:drive;
            let key,earliest=t+250;
            for(let i=0;i<sequence.length;i++){
                const k=sequence[s.step++%sequence.length];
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
            if(value===null){
                const n=s.fail[key]=(s.fail[key]||0)+1;
                if(n===1)ctx.log.warn('Wheels: '+key+' unavailable');
                if(s.due[key]!==Infinity)s.due[key]=now()+Math.min(30000,1000*Math.pow(2,Math.min(5,n-1)));
            }else{
                s.fail[key]=0;s.due[key]=t+(key==='pedal'?700:300);
            }
            put(key,value);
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
    function snapshot(t){
        const s=current,v={};
        if(!s)return v;
        for(const key of Object.keys(ttl)){
            const age=t-s.when[key];
            v[key]=age>=0 && age<=ttl[key]?s.data[key]:null;
        }
        v.result=s.meter.result(t);
        return v;
    }
    return {start,stop,snapshot};
}
module.exports={create};
