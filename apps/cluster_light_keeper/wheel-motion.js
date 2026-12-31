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

// Integrate a soft shutter over the distance travelled in one display
// frame. The 629's twenty tips disappear into a ring before the ten fork
// roots, then the five bolt holes. Never slow or reverse the actual phase
// to fake a readable spin (the wagon-wheel effect at native frame rates).
function exposure(turns,pieces){
    const sigma=tau*.425*turns*pieces;
    const gain=Math.exp(-.5*sigma*sigma);
    return gain<.02?0:gain;
}

// A single fixed studio reflection for the face-on camera. All ramp
// stops are constant: the renderer retains every unique ramp it sees.
const reflection={ramp:['#00020c68','#06080b22','#303a7007','#e7e5df22','#bcc2c508',
    '#feffff18','#242f460a','#17192225','#00020c68']};
const bands=[ // inner radius, visible rotor tone, rotational mean
    [.905,8,48],[.862,21,59],[.839,30,67],[.795,8,54],[.745,15,62],
    [.704,32,70],[.62,21,74],[.52,20,81],[.463,16,94],[.384,18,106],
    [.352,8,125],[.313,14,146],[.275,34,132],[.19,42,83]
];

// Only the forked spokes and lug holes rotate. Illumination, lip and
// caliper are anchored to the view, including when either axle steers.
function paint(cv,id,a,left,top,k,turn,travel,angle){
    const [x,y,rx,ry,shear,hx,hy]=rims[id][a];
    const p=pose(id,a,angle),r=k*ry,ox=left+x*k,cy=top+y*k,cx=ox+k*p.dx;
    const hubX=cx+(hx-x)*k*p.scale,hubY=cy+(hy-y)*k;
    const width=k*rx*p.scale;
    // Use the native circle primitive face-on. Other views project to
    // ellipses, so retain the original artwork's perspective and shear.
    const round=(w,h)=>Math.abs(w-h)<Math.max(.7,h*.025) && Math.abs(shear*k)<.25;
    function oval(mid,w,h,color){
        if(round(w,h)){cv.circle(mid,cy,h,color);return;}
        let u=0,v=-1;
        const rows=(h>r*.8 || !tips)?10:6;
        for(let j=1;j<=rows;j++){
            const t=(j/rows-.5)*Math.PI,m=Math.cos(t),n=Math.sin(t);
            const l=mid+v*shear*k,d=mid+n*shear*k;
            // Hide the original spokes between adjacent trapezoids.
            const ink=Array.isArray(color)?metal(color[0]*(.93+.09*(n+v))):color;
            cv.quad([[l-u*w,cy+v*h-.6],[l+u*w,cy+v*h-.6],[d+m*w,cy+n*h+.6],[d-m*w,cy+n*h+.6]],ink);
            u=m;v=n;
        }
    }
    const edge=(t,f)=>[cx+(width*Math.cos(t)+shear*k*Math.sin(t))*f,cy+r*Math.sin(t)*f];
    const line=(u,v,w,col)=>cv.line(u[0],u[1],v[0],v[1],w,col);
    const tips=exposure(travel,20),roots=exposure(travel,10),bolts=exposure(travel,5);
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
    // Conserve the average silver/graphite tone as the moving details
    // fade into their circumferential mean. No per-frame texture uploads.
    const metal=(v,alpha=1)=>[v,v,Math.min(v+2,255),alpha*255];
    const steel=(base,peak,gain)=>metal(base+(peak-base)*(1-gain));
    const face=round(width,r);
    oval(cx,width*1.045,r*1.038,'#101012');
    if(face){
        let start=1;
        for(const [end,base,peak] of bands){
            cv.arc(cx,cy,end*r-.3,start*r+.3,0,360,steel(base,peak,end<.38?roots:tips));
            start=end;
        }
    }else{
        oval(cx,width*.98,r*.98,steel(6,55,tips));
        oval(cx,width*.74,r*.74,steel(20,74,tips));
        if(!tips)oval(cx,width*.57,r*.57,steel(17,88,tips));
        oval(hubX,width*.416,r*.416,steel(12,107,roots));
    }
    const side=p.side*(a?-1:1);
    const pad=cx+side*width*.67;
    line([pad,cy-r*.34],[pad,cy+r*.23],Math.max(1,width*.275),'#0a1a33');
    line([pad,cy-r*.34],[pad,cy+r*.23],Math.max(1,width*.19),'#276295');
    line([pad,cy-r*.22],[pad,cy+r*.16],Math.max(1,width*.068),'#16355c');
    line([pad,cy-r*.092],[pad,cy+r*.024],Math.max(.75,width*.021),'#9badbe');
    if(tips<1)line([pad,cy-r*.34],[pad,cy+r*.23],Math.max(1,width*.28),metal(66,.62*(1-tips)));
    const ray=(t,f)=>{
        const lip=edge(t,1);
        return [hubX+(lip[0]-hubX)*f,hubY+(lip[1]-hubY)*f];
    };
    if(roots)for(let i=0;i<10;i++){
        const t=tau*(i/10-p.side*turn);
        // The studio light is brightest below the hub on the G12 render.
        // Angular falloff is continuous rather than switching at a spoke.
        const lit=206+45*Math.sin(t);
        line(ray(t,.256),ray(t,.315),Math.max(1,width*.139),metal(lit,roots));
        if(tips)for(const branch of [-1,1]){
            const outer=t+branch*.154;
            if(face)line(ray(t+branch*.13,.39),ray(outer,.965),Math.max(1,width*.086),metal(40,tips));
            cv.quad([ray(t+branch*.028,.318),ray(t+branch*.213,.294),
                ray(outer+branch*.019,.98),ray(outer-branch*.029,.98)],metal(lit,tips));
        }
    }
    if(face){
        cv.arc(cx,cy,r*.25,r*.96,0,360,'#ffffff',reflection);
        cv.arc(cx,cy,r*.954,r*.981,0,360,'#a5a5a3');
        cv.arc(cx,cy,r*.981,r*1.006,0,360,'#efede8');
    }else{
        for(let i=0;i<24;i++)line(edge(tau*i/24,.98),edge(tau*(i+1)/24,.98),
            Math.max(1,r*.046),metal(205-32*Math.sin(tau*i/24)));
    }
    oval(hubX,width*.239,r*.239,steel(64,55,bolts));
    if(bolts)for(let i=0;i<5;i++){
        const t=tau*(i/5-p.side*turn);
        cv.circle(hubX+width*.167*Math.cos(t),hubY+r*.167*Math.sin(t),Math.max(.6,width*.047),metal(12,bolts));
    }
    cv.circle(hubX,hubY,Math.max(.75,width*.107),'#191a1c');
    cv.circle(hubX,hubY,Math.max(.6,width*.068),'#6286a5');
    if(width>17){
        cv.arc(hubX,hubY,0,width*.064,0,90,'#e8e8e8');
        cv.arc(hubX,hubY,0,width*.064,180,270,'#e8e8e8');
    }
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
    const travel=[0,0,0,0],rolling=[false,false,false,false];
    let previous=null,shutter=1000/30;
    function update(s,t){
        // The native software fallback redraws artwork at about 4 Hz.
        // Permit its scheduling jitter, never bridge a full road-signal TTL.
        const dt=previous!==null && t>=previous && t-previous<400?t-previous:0;
        // Instant attack on a slow frame; ease back to avoid pumping from
        // small timing variations. Duplicate paints do not advance time.
        if(dt)shutter=Math.max(1000/30,dt,.91*shutter);
        let changed=false;
        for(let i=0;i<4;i++){
            const next=speed(s,i),old=speeds[i];
            const last=travel[i];
            if(next)rolling[i]=true;
            if(next!==null)travel[i]=Math.abs(next)*shutter/(3600*circumference[i>>1]);
            if(dt && next && old && Math.sign(next)===Math.sign(old)){
                turns[i]=(turns[i]+dt*(old+next)/(7200*circumference[i>>1]))%1;
            }
            // Keep phase current through a fully blurred interval so it
            // emerges in the right place on braking. Do not redraw an
            // identical exposure solely because the wheel is still turning.
            if(next!==null && (next!==old || (dt && next)) &&
                (exposure(last,5) || exposure(travel[i],5)))changed=true;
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
            if(rolling[i] || Math.abs(degrees)>.2)
                paint(cv,id,a,x,y,k,turns[i],travel[i],degrees||0);
        }
    }
    return {update,draw,turns,angle,travel};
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
module.exports={state,create,pose,exposure};
