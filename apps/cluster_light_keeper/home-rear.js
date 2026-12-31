'use strict';

// Home needs just the measured HSR angle. Use Wheels' exact decoder,
// without starting its rolling estimator, gearbox checks or other readers.
const [ecu,did,decode]=require('./wheel-data').reads.rear;
const request=[did>>8,did&255];
const matches=b=>b && ((b[0]===0x62 && b[1]===request[0] && b[2]===request[1]) ||
    (b[0]===0x7f && b[1]===0x22));
const limit=600;

function create(ctx,now){
    let session=null,quietUntil=0;
    const close=d=>{
        if(d && d.p && d.p.shutdown)Promise.resolve().then(()=>d.p.shutdown()).catch(()=>{});
    };
    function stop(){
        const s=session;
        session=null;
        if(s)close(s.diag);
    }
    function failed(s,t,permanent){
        s.angle=null;
        s.due=permanent?Infinity:t+Math.min(30000,1000*Math.pow(2,Math.min(5,s.errors++)));
    }
    async function connect(s){
        s.busy=true;
        let diag;
        try{
            const {Diag}=require('./kit/diag');
            diag=new Diag(ctx.signals,ctx.log);
            diag.quiet=true;
            await diag.init();
            if(s!==session || diag.error || !diag.p){
                close(diag);
                if(s===session)failed(s,now());
            }else s.diag=diag;
        }catch(_){
            close(diag);
            if(s===session)failed(s,now());
        }finally{s.busy=false;}
        // No read from this callback. The next visible frame rechecks the car.
    }
    async function read(s,t){
        s.busy=true;
        quietUntil=t+limit;
        let b;
        try{
            b=await s.diag.physical(ecu,0x22,request,400,matches,
                {maxRetries:0,callTimeoutMs:550,hardTimeoutMs:limit});
        }catch(_){}
        if(s!==session)return;
        s.busy=false;
        const end=now();
        if(end<t || end-t>400 || !matches(b))return failed(s,end);
        quietUntil=t+100;
        if(b[0]===0x7f)return failed(s,end,[0x11,0x31,0x33].includes(b[2]));
        const angle=decode(b.slice(3));
        if(!Number.isFinite(angle))return failed(s,end);
        s.angle=angle;s.at=t;s.errors=0;s.due=t+250;
    }
    // Driven by Home's visible frames only. Allow the last page's TASU
    // request to expire before opening another request for the same DID.
    function sample(t,centre,front){
        if(session && (t<session.last || t-session.last>850))stop();
        if(!session)session={last:t,due:t+limit,errors:0,turnUntil:0,front:null,angle:null};
        const s=session;
        s.last=t;
        if(!Number.isFinite(front))s.front=null;
        else if(s.front===null)s.front=front;
        else if(Math.abs(front-s.front)>.3){
            s.front=front;s.turnUntil=t+1500;
        }
        // No continuous polling on a parked car or absent speed feed.
        const moving=Number.isFinite(centre) && (centre>0 || t<s.turnUntil);
        if(moving && !s.busy && t>=s.due){
            if(!s.diag)connect(s);
            else if(s.diag.available)read(s,t);
        }
        return s.diag && s.diag.available && t>=s.at && t-s.at<=850?s.angle:null;
    }
    return {stop,sample,quietUntil:()=>quietUntil};
}
module.exports={create};
