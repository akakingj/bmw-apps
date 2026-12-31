'use strict';
const UI=require('./interface');
const {T,MID,RIGHT}=UI;
const {nominal}=require('./wheel-estimate');
const journal=require('./wheel-journal');
const motion=require('./wheel-motion');
const names=['Front left','Front right','Rear left','Rear right'];
const signed=(v,d)=>!Number.isFinite(v)?'—':(Math.abs(v)<.5*Math.pow(10,-d)?(0).toFixed(d):(v>0?'+':'-')+Math.abs(v).toFixed(d));
const fmt=(v,d,unit)=>Number.isFinite(v)?v.toFixed(d)+unit:'—';
const pct=v=>Number.isFinite(v)?signed(v,2)+'%':'—';
const band=r=>r.range.map(n=>signed(n,1)+'%').join(' to ');

// Positive steering is to the left (screen Y grows downward). Both
// tyres on an axle show the same reading; no invented Ackermann split.
function tyre(cv,x,y,a,turn,travel){
    if(!Number.isFinite(a)){
        cv.circle(x,y,28,'#363e48');
        cv.text('?',x,y+11,34,T.dim,MID);return;
    }
    const r=a*Math.PI/180,c=Math.cos(r),s=Math.sin(r);
    const point=(u,v)=>[x+u*c+v*s,y-u*s+v*c];
    const line=(u,v,U,V,w,col)=>cv.line(x+u*c+v*s,y-u*s+v*c,x+U*c+V*s,y-U*s+V*c,w,col);
    for(let i=-78;i<78;i+=10)cv.line(x,y+i,x,y+i+5,2,'#69869e');
    const outline=[point(-22,-54),point(22,-54),point(22,54),point(-22,54)];
    // Resolve the moving tread at the same shutter speed as the car.
    // The steering outline and fixed arrow must always remain sharp.
    const gain=motion.exposure(travel||0,10);
    cv.quad(outline,[56+11*gain,79+11*gain,97+11*gain,255]);
    cv.polyline(outline.concat([outline[0]]),2,'#9bb6c7');
    for(let i=-8;i<=8;i+=8)line(i,-52,i,52,3,'#152736');
    // The top tread travels towards the nose. Keep its texture phase
    // independent of the arrow, which represents steering only.
    const shift=((turn||0)%1+1)%1;
    for(let j=0;gain && j<10;j++){
        const i=(j*10+100-shift*100)%100-47;
        const ink=j===2?[133,214,255,gain*255]:[21,39,54,gain*255];
        line(-20,i-3,-9,i+1,3,ink);line(20,i-3,9,i+1,3,ink);
    }
    line(-20,-53,20,-53,5,T.orange);
    line(-9,-63,0,-72,4,T.orange);line(9,-63,0,-72,4,T.orange);
}
function centre(cv,art,tab,model){
    cv.gradientRect(444,70,712,378,[[0,'#091724'],[.46,'#163550'],[.72,'#20425e'],[1,T.bg]]);
    cv.rampRect(444,70,712,378,0,['#09182488','#09182400','#09182488']);
    if(art.vehicle)art.vehicle(cv,tab?'dampers':'wheels',model);
    else art(cv,'2',444,128);
    UI.divider(cv,443,70,378);UI.divider(cv,1155,70,378);
}
function wheelView(cv,s,angle,model){
    ['front','rear'].forEach((axle,i)=>{
        const y=i?411:123;
        cv.text((i?'Rear':'Front')+' axle',770,y,32,T.dim,RIGHT);
        cv.text(Number.isFinite(s[axle])?signed(s[axle],1)+'°':'Unavailable',807,y,37,s.held && s.held[axle]?T.amber:T.orange);
    });
    names.forEach((name,i)=>{
        const x=i%2?1156:0,y=i<2?70:259,n=i%2?x+130:x+34;
        if(i>1)UI.rule(cv,x+15,y,414);
        const speeds=s.displaySpeed || s.speed,speed=speeds && speeds[i],p=s.bar && s.bar[i],temp=s.temp && s.temp[i];
        tyre(cv,x+(i%2?65:379),y+98,angle[i<2?'front':'rear'],
            model && model.turns[i],model && model.travel && model.travel[i]);
        cv.text(name,n,y+43,31,T.dim);
        const number=fmt(speed && speed.speed,2,'');
        cv.text(number,n,y+111,60,s.held && s.held[i]?T.amber:T.text);
        cv.text('km/h',n+cv.textWidth(number,60)+14,y+110,29,T.dim);
        cv.text(fmt(p,1,' bar'),n,y+161,32,s.held && s.held['bar'+i]?T.amber:T.text);
        cv.text(fmt(temp,0,' °C'),n+158,y+161,32,s.held && s.held['temp'+i]?T.amber:T.text);
    });
    const saved=journal.latest(s,0,Date.now());
    if(saved){
        UI.fit(cv,'Saved · '+journal.age(saved.at,Date.now()),20,495,26,164,T.amber);
        UI.fit(cv,saved.range?band(saved):pct(saved.value),198,495,30,216,T.text);
    }else if(s.result.range){
        cv.text(s.result.reason==='Sampling'?'Rear vs front':'Last range',24,495,26,T.dim);
        UI.fit(cv,band(s.result),173,495,30,237,T.text);
    }else{
        cv.text(s.result.reason==='Sampling'?'Rear vs front':'Last estimate',32,495,31,T.dim);
        cv.text(pct(s.result.value),237,496,37,T.text);
    }
    const stale=s.held && Object.keys(s.held).length;
    UI.fit(cv,stale?'Amber: last reading, up to '+Math.ceil(s.age/1000)+' s old':s.result.reason,800,495,30,750,stale?T.amber:T.dim,MID);
    cv.text('Nominal  '+pct(nominal),1566,495,31,T.dim,RIGHT);
}
function requested(s,i,k){
    const v=s.valves && s.valves[i][k];
    return !(s.held && (s.held.damper || s.held.valves)) && v && v.requested>0 ? v.requested : null;
}
function damperView(cv,s){
    // Use one 400F ADC frame for both measured columns. DC75 is
    // asynchronous: only show a fresh, commanded target, never its IIST
    // as another measurement or as a substitute for missing ADC data.
    const stale=s.held && s.held.damper;
    const target=(i,k)=>s.hideTargets?null:requested(s,i,k);
    const available=names.some((_,i)=>requested(s,i,'comp')!==null || requested(s,i,'reb')!==null);
    cv.text('Adaptive dampers',800,126,35,T.text,MID);
    if(stale)cv.text('Last readings  ·  up to '+Math.ceil(s.age/1000)+' s old',800,411,31,T.amber,MID);
    else if(!s.damper)cv.text('Waiting for valve readings',800,411,31,T.dim,MID);
    else if(available){
        UI.keyFace(cv,628,378,344,60,!s.hideTargets);
        cv.text(s.hideTargets?'Show target current':'Hide target current',800,418,30,T.text,MID);
        if(cv.own && s.cmd)cv.target(628,378,344,60,()=>s.cmd('targets'),'WHEEL:targets',2);
    }
    names.forEach((name,i)=>{
        const x=i%2?1156:0,y=i<2?70:259;
        if(i>1)UI.rule(cv,x+15,y,414);
        cv.text(name,x+24,y+43,31,T.text);
        const show=target(i,'comp')!==null || target(i,'reb')!==null;
        if(show)cv.text('Target',x+423,y+43,26,T.dim,RIGHT);
        ['comp','reb'].forEach((key,j)=>{
            const a=s.damper && s.damper[i][key],base=y+99+j*57;
            cv.fillRect(x+22,base-25,5,26,j?'#8ebcd6':T.orange);
            cv.text(j?'Reb':'Comp',x+37,base,28,T.dim);
            cv.text(fmt(a && a.amps,3,' A'),x+(show?211:270),base,show?29:33,stale?T.amber:T.text,RIGHT);
            cv.text(fmt(a && a.volts,2,' V'),x+(show?316:416),base,show?28:30,stale?T.amber:T.dim,RIGHT);
            const req=target(i,key);
            if(req!==null)cv.text(fmt(req,3,' A'),x+423,base,27,T.dim,RIGHT);
        });
    });
    cv.text('Comp   Compression',34,494,30,T.dim);
    cv.text('Valve current and high-side voltage',800,494,30,T.dim,MID);
    cv.text('Reb   Rebound',1566,494,30,T.dim,RIGHT);
}
function comparison(cv,s){
    const {result:r,reported}=s,t=Date.now();
    UI.divider(cv,805,70,378);
    const report=reported||{reason:'Waiting for wheel speeds',n:0,sec:0,value:null};
    [r,report].forEach((live,i)=>{
        const x=i?839:33,saved=journal.latest(s,i,t),item=saved||live;
        cv.text(i?'Reported wheel speed difference':'Rolling circumference',x,126,38,T.text);
        const held=saved || ((item.range || item.value!==null) && item.reason!=='Sampling');
        const label=saved?'Saved · '+journal.age(item.at,t)+' · '+journal.labels[item.source]:
            held?'Last estimate: rear vs front':'Rear compared with front';
        UI.fit(cv,label,x,169,30,718,held?T.amber:T.dim);
        if(item.range)UI.fit(cv,band(item),x,245,53,430,T.text);
        else cv.text(pct(item.value),x,254,70,T.text);
        const dir=item.range?(item.range[0]>0?'Rear larger':item.range[1]<0?'Rear smaller':'Inconclusive'):
            item.value===null?'No estimate yet':Math.abs(item.value)<.005?'Equal to 0.01%':
            i?(item.value<0?'Rear slower':'Rear faster'):(item.value<0?'Rear smaller':'Rear larger');
        cv.text(dir,x+719,244,34,T.dim,RIGHT);
        UI.rule(cv,x,277,719);
        const why=saved?'Now: '+(live.detail||live.reason):item.range && !held?'Gearbox rotation · limited resolution':
            item.detail && item.value===null?item.detail:item.reason;
        UI.fit(cv,why,x,322,32,718,why==='Sampling'?T.green:T.amber);
        cv.text(item.n+' samples   /   '+item.sec.toFixed(1)+' s',x,372,31,T.dim);
        if(saved)cv.text(live.value===null && !live.range && live.n?live.n+' new samples':item.confidence,x+719,372,29,T.dim,RIGHT);
        else if(!i && item.coarse && !item.range && !item.detail)
            cv.text('Need 15 sets / 8 s',x+719,372,29,T.dim,RIGHT);
        else if(!i)cv.text('Confidence   '+item.confidence,x+719,372,29,T.dim,RIGHT);
        else if(item.value===null && item.confidence!=='Insufficient')
            cv.text('Need 15 samples / 8 s',x+719,372,29,T.dim,RIGHT);
        cv.text(i?'Reported km/h only. Not a tyre size measurement.':'Nominal   '+pct(nominal)+'     255/35 R21  /  295/30 R21',x,422,28,T.dim);
    });
    UI.fit(cv,s.saveFailed?'Could not save history. Readings are held in memory only.':
        r.coarse?'A gearbox range spanning zero cannot tell which tyres roll farther.':
        r.advice?'Persistent rolling difference. Check pressures, tread and tyre fitment. If it persists, consult a workshop.':
        'Live window: 3 minutes of steady, straight travel above 40 km/h.',32,495,29,1536,r.advice||s.saveFailed?T.amber:T.dim);
}
const labels=['Wheel data','Dampers','Rolling comparison','History'];
function render(cv,art,tab,pick,back,s,angle,model){
    UI.panel(cv,0,70,1600,378);
    if(tab===3)journal.draw(cv,s.history||[],s.offset||0,s.confirm,s.canReset,s.cmd,
        item=>item.range?band(item):pct(item.value),Date.now());
    else if(tab===2)comparison(cv,s);
    else{
        centre(cv,art,tab,model);
        if(tab===0)wheelView(cv,s,angle,model);else damperView(cv,s);
    }
    UI.rule(cv,0,448,1600);
    UI.header(cv,'Wheels',labels,tab,pick,back,'WHEEL');
}
function create(ctx,art,visible,redraw,home){
    let tab=0,lastPaint=0,dirty=true,model=motion.state(),signature=null;
    const reader=require('./wheel-reader').create(ctx,visible,()=>{dirty=true;},()=>tab===1);
    let offset=0,confirm=false,hideTargets=false;
    function pick(i){
        if(!visible())return;
        confirm=false;offset=0;
        tab=i;signature=null;redraw();
    }
    function cmd(action){
        if(!visible())return;
        if(tab===1 && action==='targets'){hideTargets=!hideTargets;redraw();return;}
        if(tab!==3)return;
        if(action==='return'){pick(2);return;}
        else if(action==='older')offset++;
        else if(action==='newer')offset=Math.max(0,offset-1);
        else if(action==='clear' && confirm && reader.resetTyres()){pick(2);return;}
        confirm=action==='reset';
        signature=null;redraw();
    }
    function tick(){
        if(!visible())return;
        const now=Date.now();
        if(now>=lastPaint && (now-lastPaint<32 || (tab>=2 && !dirty && now-lastPaint<200)))return;
        dirty=false;lastPaint=now;
        const s=reader.snapshot(now);
        const moving=tab<2 && model.update(s,now);
        if(!s.canReset)confirm=false;
        const age=s.history && s.history.length?Math.floor(now/1000):0;
        const next=JSON.stringify(tab===1?[s.damper,s.held,Math.ceil(s.age/1000),
                names.map((_,i)=>[requested(s,i,'comp'),requested(s,i,'reb')])]:
            tab>=2?[s.result,s.reported,age,s.canReset,s.saveFailed,confirm]:[age,s.displaySpeed,s.front,s.rear,s.held,Math.ceil(s.age/1000),
                s.bar,s.temp,s.result.reason,s.result.value,s.result.range]);
        if(moving || next!==signature){signature=next;redraw();}
    }
    function draw(cv){
        const now=Date.now(),s=reader.snapshot(now);
        if(!s.result)s.result=require('./wheel-estimate').create().result(now);
        if(tab<2)model.update(s,now);
        Object.assign(s,{offset,confirm,cmd,hideTargets});
        render(cv,art,tab,pick,home,s,model.angle,model);
    }
    return {start:reader.start,shutdown:reader.shutdown,
        stop(){reader.stop();model=motion.state();signature=null;dirty=true;confirm=false;},
        move:step=>pick((tab+step+labels.length)%labels.length),tick,render:draw};
}
module.exports={create,render};
