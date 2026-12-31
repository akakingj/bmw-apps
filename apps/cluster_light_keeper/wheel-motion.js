'use strict';

// Display only. The nominal tyre sizes convert indicated km/h into artwork
// rotation; no part of this approximation feeds the rolling comparison.
const {feeds}=require('./wheel-data');
const tau=2*Math.PI,circumference=[Math.PI*.7119,Math.PI*.7104];
const axles=['front','rear'];
// Surveyed on the 1920 x 1080 G12 art: projected lip centre, radii, shear,
// and hub. The hub is off-centre in perspective.
const rims={
    '090':[[376.44,739.01,94.15,93.89,.27,378.86,737.99],[1447.70,741.39,93.82,93.92,-.11,1445.35,740.53]],
    '040':[[836.94,753.78,66.06,103.50,-3.14,825.31,752.51],[1424.77,711.21,39.85,80.41,.13,1413.53,710.70]],
    '140':[[454.29,700.84,38.68,78.71,2.30,464.69,700.29],[1015.79,766.53,62.96,100.93,2.56,1026.80,766.44]],
    '320':[[1080.49,753.97,65.98,103.53,3.20,1091.57,753.41],[492.66,711.45,39.86,80.44,-.06,503.49,711.61]]
};
function pose(id,a,degrees){
    const [, ,rx,ry]=rims[id][a],side=id==='320'?-1:1;
    const view=id==='090'?0:(id==='140'?-1:1)*Math.acos(rx/ry);
    const theta=view+side*degrees*tau/360;
    const half=ry*(a?147.5:127.5)/276;
    return {side,scale:Math.max(0,Math.cos(theta)/Math.cos(view)),
        dx:side*half*(Math.sin(theta)-Math.sin(view))};
}

// Fixed budget: no per-frame images, pixel uploads, or transforms on the
// underlying car. Only the paired spokes rotate. Brakes and illumination stay
// in the camera frame as the whole wheel swivels around its centre plane.
function paint(cv,id,a,left,top,k,turn,kmh,angle){
    const [x,y,rx,ry,shear,hx,hy]=rims[id][a];
    const p=pose(id,a,angle),r=k*ry,ox=left+x*k,cy=top+y*k,cx=ox+k*p.dx;
    const hubX=cx+(hx-x)*k*p.scale,hubY=cy+(hy-y)*k;
    const width=k*rx*p.scale;
    function oval(mid,w,h,color){
        let u=0,v=-1;
        for(let j=1;j<=12;j++){
            const t=(j-6)*Math.PI/12,m=Math.cos(t),n=Math.sin(t);
            const l=mid+v*shear*k,d=mid+n*shear*k;
            // Overlap by one pixel to keep antialiasing from exposing the
            // original silver spokes between adjacent trapezoids.
            cv.quad([[l-u*w,cy+v*h-.6],[l+u*w,cy+v*h-.6],[d+m*w,cy+n*h+.6],[d-m*w,cy+n*h+.6]],color);
            u=m;v=n;
        }
    }
    const edge=(t,f)=>[cx+(width*Math.cos(t)+shear*k*Math.sin(t))*f,cy+r*Math.sin(t)*f];
    const line=(u,v,w,col)=>cv.line(u[0],u[1],v[0],v[1],w,col);
    if(Math.abs(angle)>.2){
        const base=rx*k;
        oval(ox,base*1.08,r*1.065,'#08090a');
        const gap=base-width+Math.abs(cx-ox);
        if(gap>6)for(let i=1;i<=3;i++){
            const u=ox+Math.sign(cx-ox)*(i*gap/4-base);
            line([u-.5*shear*k,cy-.5*r],[u+.5*shear*k,cy+.5*r],Math.max(.7,r*.022),'#191a1c');
        }
    }
    if(width<1.6)return;
    oval(cx,width*1.06,r*1.05,'#08090b');
    const side=p.side*(a?-1:1);
    line([cx+side*width*.69,cy-r*.28],[cx+side*width*.69,cy+r*.18],
        Math.max(1,width*.24),'#276295');
    // Reduce contrast at speed; a highlight sweeping around with the
    // spokes looks like the entire light source is revolving.
    const soft=Math.abs(kmh)>28;
    const ray=(t,f)=>{
        const lip=edge(t,1);
        return [hubX+(lip[0]-hubX)*f,hubY+(lip[1]-hubY)*f];
    };
    for(let i=0;i<10;i++){
        const t=tau*(i/10-p.side*turn);
        const lit=Math.sin(t)<-.28;
        const shade=lit?(soft?'#9a9791':'#d9d4c9'):(soft?'#807d78':'#adaaa6');
        for(const side of [-1,1]){
            const rod=t+side*.145;
            const inset=ray(t+side*.095,.23),tip=ray(rod,.966);
            line(inset,tip,Math.max(1.05,width*.112),lit?'#4b4b4d':'#3e3d3c');
            line(ray(t+side*.14,.25),ray(rod+side*.036,.973),Math.max(.67,width*.048),shade);
        }
    }
    for(let i=0;i<24;i++)line(edge(tau*i/24,.98),edge(tau*(i+1)/24,.98),
        Math.max(1,r*.046),i<12?'#93928f':'#e0dbd2');
    oval(hubX,width*.234,r*.234,'#57565a');
    for(let i=0;i<5;i++){
        const t=tau*(i/5-p.side*turn);
        cv.circle(hubX+width*.17*Math.cos(t),hubY+r*.17*Math.sin(t),Math.max(.6,width*.038),'#171615');
    }
    cv.circle(hubX,hubY,Math.max(.75,width*.107),'#c4c4bf');
    cv.circle(hubX,hubY,Math.max(.6,width*.079),'#243750');
}

// On pages without DSC reads, accept only qualified per-corner values
// corroborated by a fresh native centre-speed signal. Never substitute
// a missing corner with the vehicle average, or rear steering with front.
function speed(s,i){
    if(s.held && s.held[i])return null;
    const d=(s.displaySpeed||s.speed||[])[i];
    if(d && Number.isFinite(d.speed)){
        if(d.direction===0 && d.speed!==0)return null;
        return d.direction===2?-Math.abs(d.speed):d.speed;
    }
    if(s.displaySpeed)return null;
    const v=s.road && s.road[i],c=s.centre;
    if(!Number.isFinite(v) || !Number.isFinite(c) || (c===0 && v!==0) ||
        Math.abs(Math.abs(v)-c)>Math.max(1,c*.15))return null;
    return v;
}
function state(){
    const turns=[0,0,0,0],speeds=[null,null,null,null],angle={},tracks={};
    let previous=null;
    function update(s,t){
        // The native software fallback redraws artwork at about 4 Hz.
        // Permit its scheduling jitter, never bridge a full road-signal TTL.
        const dt=previous!==null && t>=previous && t-previous<400?t-previous:0;
        let changed=false;
        for(let i=0;i<4;i++){
            const next=speed(s,i),old=speeds[i];
            if(next!==old)changed=true;
            if(dt && next && old && Math.sign(next)===Math.sign(old)){
                turns[i]=(turns[i]+dt*(old+next)/(7200*circumference[i>>1]))%1;
                changed=true;
            }
            speeds[i]=next;
        }
        for(const axle of axles){
            const value=Number.isFinite(s[axle]) && !(s.held && s.held[axle])?s[axle]:null;
            let a=tracks[axle];
            if(value===null || (!dt && t!==previous) || !a || a.to===null)
                a=tracks[axle]={from:value,to:value,at:t};
            // Finish this frame's interpolation before retargeting. Otherwise
            // a new angle on every frame would keep resetting progress to zero.
            const u=Math.min(1,Math.max(0,(t-a.at)/100));
            const shown=u===1 || a.from===a.to?a.to:a.from+(a.to-a.from)*u;
            if(value!==a.to)a=tracks[axle]={from:shown,to:value,at:t};
            if(shown!==angle[axle] || shown!==a.to)changed=true;
            angle[axle]=shown;
        }
        previous=t;
        return changed;
    }
    function draw(cv,id,x,y,k){
        if(!rims[id])return;
        for(let a=0;a<2;a++){
            const i=2*a+(id==='320'?1:0),degrees=angle[axles[a]];
            if(speeds[i] || turns[i] || Math.abs(degrees)>.2)
                paint(cv,id,a,x,y,k,turns[i],speeds[i]||0,degrees||0);
        }
    }
    return {update,draw,turns,angle};
}

// Passive motion feeds are shared by all artwork pages. Only Home adds
// the single rear steering read; Wheel data owns its own reader.
function create(ctx,redraw,now=Date.now){
    const rear=require('./home-rear').create(ctx,now);
    let session=null;
    const close=link=>{if(link && link.shutdown)Promise.resolve().then(()=>link.shutdown()).catch(()=>{});};
    function stop(){
        rear.stop();
        const s=session;
        session=null;
        if(s)s.links.forEach(close);
    }
    function start(){
        const s=session={links:[],fields:{},model:state(),last:-Infinity};
        const groups=feeds((key,value)=>{
            if(s===session)s.fields[key]={value,at:now()};
        });
        for(const iface of ['de.bmw.chassis.SteeringAngle','de.bmw.powertrain.Powertrain','de.bmw.infotainment.vehicle.Vehicle2']){
            Promise.resolve().then(()=>s===session?ctx.signals.watch(iface,'1',groups[iface],ctx.log):null)
                .then(link=>{if(s!==session)close(link);else if(link)s.links.push(link);}).catch(()=>{});
        }
    }
    function tick(active,home=false){
        if(!active || !ctx.signals || !ctx.signals.watch){stop();return;}
        if(!session)start();
        const t=now(),s=session;
        if(t>=s.last && t-s.last<32)return;
        if(t<s.last)s.fields={};
        s.last=t;
        const fresh=(key,ms)=>{
            const f=s.fields[key];
            return f && t>=f.at && t-f.at<=ms?f.value:null;
        };
        const front=fresh('front',850),centre=fresh('centre',400);
        if(!home)rear.stop();
        const rearAngle=home?rear.sample(t,centre,front):null;
        if(s.model.update({front,rear:rearAngle,road:fresh('road',400),centre},t))redraw();
    }
    return {tick,stop,quietUntil:rear.quietUntil,draw(cv,id,x,y,k){if(session)session.model.draw(cv,id,x,y,k);}};
}
module.exports={state,create,pose};
