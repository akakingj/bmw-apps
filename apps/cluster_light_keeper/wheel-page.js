'use strict';
const UI=require('./interface');
const {T,MID,RIGHT}=UI;
const {nominal}=require('./wheel-estimate');
const names=['Front left','Front right','Rear left','Rear right'];
const signed=(v,d)=>!Number.isFinite(v)?'—':(Math.abs(v)<.5*Math.pow(10,-d)?(0).toFixed(d):(v>0?'+':'-')+Math.abs(v).toFixed(d));
const fmt=(v,d,unit)=>Number.isFinite(v)?v.toFixed(d)+unit:'—';
const pct=v=>Number.isFinite(v)?signed(v,2)+'%':'—';

// Positive steering is to the left (screen Y grows downward). Both
// tyres on an axle show the same reading; no invented Ackermann split.
function tyre(cv,x,y,a){
    if(!Number.isFinite(a)){
        cv.circle(x,y,28,'#363e48');
        cv.text('?',x,y+11,34,T.dim,MID);return;
    }
    const r=a*Math.PI/180,c=Math.cos(r),s=Math.sin(r);
    const line=(u,v,U,V,w,col)=>cv.line(x+u*c+v*s,y-u*s+v*c,x+U*c+V*s,y-U*s+V*c,w,col);
    cv.line(x,y-62,x,y+62,2,'#616d78');
    for(let i=-18;i<=18;i+=2)
        line(i,-46,i,46,3,Math.abs(i)===18?'#aab6c2':i%12===0?'#15191e':'#44515d');
    for(let i=-33;i<=40;i+=11){
        line(-16,i-3,-7,i+1,3,'#15191e');line(16,i-3,7,i+1,3,'#15191e');
    }
    line(-18,-45,18,-45,6,T.orange);
    line(-18,46,18,46,3,'#adbac5');
    line(-9,-54,0,-61,4,T.orange);line(9,-54,0,-61,4,T.orange);
}
function centre(cv,art){
    cv.gradientRect(444,70,712,378,[[0,'#0d1218'],[.46,'#3b4e60'],[.475,'#233342'],[.8,'#111820'],[1,T.bg]]);
    cv.rampRect(444,70,712,378,0,['#090e1499','#090e1400','#090e1499']);
    art(cv,'2',444,128);
    UI.divider(cv,443,70,378);UI.divider(cv,1155,70,378);
}
function wheelView(cv,s,angle){
    ['front','rear'].forEach((axle,i)=>{
        const y=i?411:123;
        cv.text((i?'Rear':'Front')+' axle',770,y,32,T.dim,RIGHT);
        cv.text(Number.isFinite(s[axle])?signed(s[axle],1)+'°':'Unavailable',807,y,35,s.held && s.held[axle]?T.amber:T.text);
    });
    names.forEach((name,i)=>{
        const x=i%2?1156:0,y=i<2?70:259,n=i%2?x+130:x+34;
        if(i>1)UI.rule(cv,x+15,y,414);
        const speeds=s.displaySpeed || s.speed,speed=speeds && speeds[i],p=s.bar && s.bar[i],temp=s.temp && s.temp[i];
        tyre(cv,x+(i%2?65:379),y+98,angle[i<2?'front':'rear']);
        cv.text(name,n,y+43,31,T.dim);
        const number=fmt(speed && speed.speed,2,'');
        cv.text(number,n,y+111,60,s.held && s.held[i]?T.amber:T.text);
        cv.text('km/h',n+cv.textWidth(number,60)+14,y+110,29,T.dim);
        cv.text(fmt(p,1,' bar'),n,y+161,32,s.held && s.held['bar'+i]?T.amber:T.text);
        cv.text(fmt(temp,0,' °C'),n+158,y+161,32,s.held && s.held['temp'+i]?T.amber:T.text);
    });
    cv.text(s.result.reason==='Sampling'?'Rear vs front':'Last estimate',32,495,31,T.dim);
    cv.text(pct(s.result.value),237,496,37,T.text);
    const stale=s.held && Object.keys(s.held).length;
    UI.fit(cv,stale?'Amber: last reading, up to '+Math.ceil(s.age/1000)+' s old':s.result.reason,800,495,30,750,stale?T.amber:T.dim,MID);
    cv.text('Nominal  '+pct(nominal),1566,495,31,T.dim,RIGHT);
}
function damperView(cv,s){
    // Side columns are the ADC frame. DC75 stays separate: its measured
    // and requested currents may have different timestamps and availability.
    const extra=s.valves && s.valves.some(p=>[p.comp,p.reb].some(a=>a &&
        (Number.isFinite(a.amps) || Number.isFinite(a.requested))));
    if(extra){
        cv.fillRect(446,70,708,378,T.bg);
        const requested=s.valves.some(p=>[p.comp,p.reb].some(a=>a && Number.isFinite(a.requested)));
        cv.text(requested?'Valve currents  ·  Measured / requested (A)':'Measured valve currents (A)',800,121,32,T.text,MID);
        cv.text('Compression',752,179,29,T.dim,MID);
        cv.text('Rebound',1010,179,29,T.dim,MID);
        names.forEach((name,i)=>{
            const y=236+59*i;
            UI.rule(cv,462,y-41,676);
            cv.text(name,468,y,27,T.dim);
            ['comp','reb'].forEach((key,j)=>{
                const a=s.valves[i][key];
                const line=fmt(a && a.amps,3,'')+(requested?' / '+fmt(a && a.requested,3,''):'');
                cv.text(line,752+258*j,y,29,T.text,MID);
            });
        });
    }else{
        cv.text('Compression  /  Rebound',800,126,35,T.text,MID);
        cv.text('Valve detail: '+(s.valveStatus||'No current data'),800,409,30,T.dim,MID);
    }
    names.forEach((name,i)=>{
        const x=i%2?1156:0,y=i<2?70:259;
        if(i>1)UI.rule(cv,x+15,y,414);
        cv.text(name,x+26,y+43,31,T.text);
        ['comp','reb'].forEach((key,j)=>{
            const a=s.damper && s.damper[i][key],base=y+99+j*57;
            cv.fillRect(x+26,base-26,5,27,j?'#8ebcd6':T.orange);
            cv.text(j?'Reb':'Comp',x+44,base,29,T.dim);
            cv.text(fmt(a && a.amps,3,' A'),x+270,base,33,T.text,RIGHT);
            cv.text(fmt(a && a.volts,2,' V'),x+416,base,30,T.dim,RIGHT);
        });
    });
    cv.text('Comp   Compression',34,494,30,T.dim);
    if(s.held && (s.held.damper || s.held.valves)){
        const what=s.held.damper?(s.held.valves?'All readings':'Outer columns'):'Valve detail';
        cv.text(what+' stale  ·  up to '+Math.ceil(s.age/1000)+' s old',800,494,30,T.amber,MID);
    }else cv.text(s.damper?'Valve current and high-side voltage':'Voltage and ADC readings unavailable',800,494,30,T.dim,MID);
    cv.text('Reb   Rebound',1566,494,30,T.dim,RIGHT);
}
function comparison(cv,r,reported){
    UI.divider(cv,805,70,378);
    const report=reported||{reason:'Waiting for wheel speeds',n:0,sec:0,value:null};
    [r,report].forEach((item,i)=>{
        const x=i?839:33;
        cv.text(i?'Reported wheel speed difference':'Rolling circumference',x,126,38,T.text);
        cv.text('Rear compared with front',x,169,30,T.dim);
        cv.text(pct(item.value),x,254,70,T.text);
        const dir=item.value===null?'No estimate yet':Math.abs(item.value)<.005?'Equal to 0.01%':
            i?(item.value<0?'Rear slower':'Rear faster'):(item.value<0?'Rear smaller':'Rear larger');
        cv.text(dir,x+719,244,34,T.dim,RIGHT);
        UI.rule(cv,x,277,719);
        UI.fit(cv,item.reason,x,322,32,718,item.reason==='Sampling'?T.green:T.amber);
        cv.text(item.n+' samples   /   '+item.sec.toFixed(1)+' s',x,372,31,T.dim);
        if(!i)cv.text('Confidence   '+item.confidence,x+719,372,29,T.dim,RIGHT);
        cv.text(i?'Reported km/h only. Not a tyre size measurement.':'Nominal   '+pct(nominal)+'     255/35 R21  /  295/30 R21',x,422,28,T.dim);
    });
    UI.fit(cv,r.advice?'Persistent rolling difference. Check pressures, tread and tyre fitment. If it persists, consult a workshop.':
        'Last 3 minutes of straight, steady travel above 40 km/h. Only rotation can estimate rolling circumference.',800,495,29,1520,r.advice?T.amber:T.dim,MID);
}
const labels=['Wheels','Dampers','Rolling comparison'];
function render(cv,art,tab,pick,back,s,angle){
    UI.panel(cv,0,70,1600,378);
    if(tab===2)comparison(cv,s.result,s.reported);
    else{
        centre(cv,art);
        if(tab===0)wheelView(cv,s,angle);else damperView(cv,s);
    }
    UI.rule(cv,0,448,1600);
    UI.arrow(cv,38,35,'left',T.text,12);
    cv.text('THE 7',73,47,33,T.orange);
    if(cv.own)cv.target(0,0,268,70,back,'WHEEL:home',2);
    UI.segments(cv,268,0,1332,70,labels,tab,pick,i=>'WHEEL:'+i);
}
function create(ctx,art,visible,redraw,home){
    let tab=0,lastPaint=0,dirty=true,angles={},signature=null;
    const reader=require('./wheel-reader').create(ctx,visible,(key,value,t)=>{
        if(key==='front'||key==='rear'){
            const a=angles[key];
            if(a && a.to===value){if(t-a.t>=700)dirty=true;return;}
            angles[key]={from:a && t-a.t<850?a.to:value,to:value,t};
        }
        dirty=true;
    },()=>tab===1);
    function pick(i){if(visible()){tab=i;signature=null;redraw();}}
    function tick(){
        if(!visible())return;
        const now=Date.now();
        const moving=tab===0 && Object.keys(angles).some(k=>angles[k].from!==angles[k].to && now-angles[k].t<140);
        if(now-lastPaint<32 || (!moving && !dirty && now-lastPaint<200))return;
        dirty=false;lastPaint=now;
        const s=reader.snapshot(now);
        const next=JSON.stringify(tab===1?[s.damper,s.valves,s.valveStatus,s.held,Math.ceil(s.age/1000)]:
            tab===2?[s.result,s.reported]:[s.displaySpeed,s.front,s.rear,s.held,Math.ceil(s.age/1000),
                s.bar,s.temp,s.result.reason,s.result.value,moving && now]);
        if(next!==signature){signature=next;redraw();}
    }
    function draw(cv){
        const now=Date.now(),s=reader.snapshot(now),angle={};
        if(!s.result)s.result=require('./wheel-estimate').create().result(now);
        // Only animate the glyph between two received angles; the numeric
        // text and estimator always use the latest real sample.
        for(const k of ['front','rear']){
            const a=angles[k];
            angle[k]=Number.isFinite(s[k]) && a && Number.isFinite(a.from)?
                a.from+(s[k]-a.from)*Math.min(1,Math.max(0,(now-a.t)/100)):s[k];
        }
        render(cv,art,tab,pick,home,s,angle);
    }
    return {start:reader.start,stop(){reader.stop();angles={};signature=null;dirty=true;},
        move:step=>pick((tab+step+labels.length)%labels.length),tick,render:draw};
}
module.exports={create,render};
