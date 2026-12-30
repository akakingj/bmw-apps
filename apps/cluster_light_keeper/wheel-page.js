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
        cv.text(Number.isFinite(s[axle])?signed(s[axle],1)+'°':'Unavailable',807,y,35,T.text);
    });
    names.forEach((name,i)=>{
        const x=i%2?1156:0,y=i<2?70:259,n=i%2?x+130:x+34;
        if(i>1)UI.rule(cv,x+15,y,414);
        const speeds=s.displaySpeed || s.speed,speed=speeds && speeds[i],p=s.bar && s.bar[i],temp=s.temp && s.temp[i];
        tyre(cv,x+(i%2?65:379),y+98,angle[i<2?'front':'rear']);
        cv.text(name,n,y+43,31,T.dim);
        const number=fmt(speed && speed.speed,2,'');
        cv.text(number,n,y+111,60,T.text);
        cv.text('km/h',n+cv.textWidth(number,60)+14,y+110,29,T.dim);
        cv.text(fmt(p,1,' bar'),n,y+161,32,T.text);
        cv.text(fmt(temp,0,' °C'),n+158,y+161,32,T.text);
    });
    cv.text(s.result.reason==='Sampling'?'Rear vs front':'Last estimate',32,495,31,T.dim);
    cv.text(pct(s.result.value),237,496,37,T.text);
    UI.fit(cv,s.result.reason,800,495,30,750,T.dim,MID);
    cv.text('Nominal  '+pct(nominal),1566,495,31,T.dim,RIGHT);
}
function damperView(cv,s,requested){
    const source=requested?s.valves:s.damper;
    const peak=s.peak||0;
    cv.text('Compression  /  Rebound',800,126,35,T.text,MID);
    cv.text(source?(requested?'Measured current   /   Requested current':'Valve current and high-side voltage'):'Valve readings unavailable',800,409,31,source?T.dim:T.amber,MID);
    names.forEach((name,i)=>{
        const x=i%2?1156:0,y=i<2?70:259;
        if(i>1)UI.rule(cv,x+15,y,414);
        cv.text(name,x+26,y+43,31,T.text);
        ['comp','reb'].forEach((key,j)=>{
            const a=source && source[i][key],base=y+99+j*57;
            cv.fillRect(x+26,base-26,5,27,j?'#8ebcd6':T.orange);
            if(peak && a && Number.isFinite(a.amps)){
                cv.fillRect(x+46,base+8,370,3,'#454e56');
                if(a.amps>0)cv.fillRect(x+46,base+8,370*a.amps/peak,3,j?'#8ebcd6':T.orange);
            }
            cv.text(j?'Reb':'Comp',x+44,base,29,T.dim);
            cv.text(fmt(a && a.amps,3,' A'),x+270,base,33,T.text,RIGHT);
            cv.text(requested?fmt(a && a.requested,3,' A'):fmt(a && a.volts,2,' V'),x+416,base,30,T.dim,RIGHT);
        });
    });
    cv.text('Comp   Compression',34,494,30,T.dim);
    cv.text(peak?'Peak current   '+fmt(peak,3,' A'):'Adaptive dampers',800,494,30,T.dim,MID);
    cv.text('Reb   Rebound',1566,494,30,T.dim,RIGHT);
}
function comparison(cv,r){
    UI.divider(cv,754,70,378);
    cv.text('Rolling circumference',36,126,39,T.text);
    cv.text('Rear compared with front',36,169,30,T.dim);
    cv.text(pct(r.value),36,256,77,T.text);
    const dir=r.value===null?'No estimate yet':Math.abs(r.value)<.005?'Equal to 0.01%':r.value<0?'Rear smaller':'Rear larger';
    cv.text(dir,704,246,35,T.dim,RIGHT);
    UI.rule(cv,36,284,668);
    cv.text('Nominal difference',36,338,33,T.text);
    cv.text(pct(nominal),704,338,34,T.text,RIGHT);
    cv.text('Front   255/35 R21',36,405,31,T.dim);
    cv.text('Rear   295/30 R21',704,405,31,T.dim,RIGHT);
    cv.text('Confidence',796,126,35,T.text);
    cv.text(r.confidence,1556,126,35,T.text,RIGHT);
    cv.text(r.n+' samples   /   '+r.sec.toFixed(1)+' s of steady travel',796,182,32,T.dim);
    UI.rule(cv,796,215,763);
    cv.text(r.advice?'Persistent difference':'How to interpret this',796,269,35,r.advice?T.amber:T.text);
    UI.lines(cv,r.advice?'A sustained difference may load xDrive. Check cold pressures, tread and approved sizes. If it persists, have a workshop check the tyres and driveline.':
        'Only straight, steady travel counts. Pressure, load and wear affect the result. The nominal value is a size comparison, not a transfer case limit.',796,318,30,751,T.dim);
    cv.text('Status',36,495,31,T.dim);
    cv.text(r.reason,210,495,32,r.reason==='Sampling'?T.green:T.text);
    cv.text('Last 3 minutes',1560,495,30,T.dim,RIGHT);
}
const labels=['Wheels','Dampers','Rolling comparison','Valve currents'];
function render(cv,art,tab,pick,back,s,angle){
    UI.panel(cv,0,70,1600,378);
    if(tab===2)comparison(cv,s.result);
    else{
        centre(cv,art);
        if(tab===0)wheelView(cv,s,angle);else damperView(cv,s,tab===3);
    }
    UI.rule(cv,0,448,1600);
    UI.arrow(cv,38,35,'left',T.text,12);
    cv.text('THE 7',73,47,33,T.orange);
    if(cv.own)cv.target(0,0,268,70,back,'WHEEL:home',2);
    UI.segments(cv,268,0,1332,70,labels,tab,pick,i=>'WHEEL:'+i);
}
function create(ctx,art,visible,redraw,home){
    let tab=0,lastPaint=0,dirty=true,angles={},peak=0;
    const reader=require('./wheel-reader').create(ctx,visible,(key,value,t)=>{
        if((key==='damper' || key==='valves') && value){
            for(const pair of value)for(const valve of [pair.comp,pair.reb]){
                if(valve && Number.isFinite(valve.amps))peak=Math.max(peak,valve.amps);
            }
        }
        if(key==='front'||key==='rear'){
            const a=angles[key];
            if(a && a.to===value && t-a.t<700)return;
            angles[key]={from:a && t-a.t<850?a.to:value,to:value,t};
        }
        dirty=true;
    },()=>tab===1 || tab===3);
    function pick(i){if(visible()){tab=i;redraw();}}
    function tick(){
        if(!visible())return;
        const now=Date.now();
        const moving=tab===0 && Object.keys(angles).some(k=>now-angles[k].t<140);
        if((moving || dirty || now-lastPaint>=250) && now-lastPaint>=32){
            dirty=false;lastPaint=now;redraw();
        }
    }
    function draw(cv){
        const now=Date.now(),s=reader.snapshot(now),angle={};
        s.peak=peak;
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
    return {start:reader.start,stop(){reader.stop();angles={};peak=0;dirty=true;},
        move:step=>pick((tab+step+labels.length)%labels.length),tick,render:draw};
}
module.exports={create,render};
