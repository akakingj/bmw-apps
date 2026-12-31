'use strict';

// THE 7's canvas starts below iDrive's own status bar. The first 70 px
// belong to the same section navigation as the rest of the car views.
const UI = require('./interface');
const g12 = require('./g12');
const { records } = require('./catalog');
const { finite } = require('./dpf');
const { withAlpha } = require('./kit/canvas');
const { T, MID, RIGHT, fit } = UI;
const light = {align:'center',font:'light',literal:true};
const fmt = (n,dec=0) => finite(n) ? n.toFixed(dec) : '--';
const km = n => fmt(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' km';
function duration(minutes) {
    if (!finite(minutes)) return '--';
    const n = Math.max(0, Math.round(minutes));
    return (n>=60 ? Math.floor(n/60)+' h ' : '') + n%60 + ' min';
}
function distanceTime(cv,x,y,d,t) {
    const pieces = [fmt(d),'km',duration(t)];
    const sizes = [69,36,49];
    const widths = pieces.map((s,i)=>cv.textWidth(s,sizes[i]));
    const w=widths[0]+widths[1]+widths[2]+62;
    const k=Math.min(1,604/w);
    let at = x - w*k/2;
    pieces.forEach((s,i)=>{
        if (i===2) cv.fillRect(at-26*k,y-43*k,1,44*k,T.line);
        cv.text(s,at,y,sizes[i]*k,i===1 ? T.dim : T.text);
        at += (widths[i]+(i===0?10:52))*k;
    });
}
function hit(cv,key,x,y,w,h,run) {
    if (cv.own) cv.target(x,y,w,h,run,key,3);
}
function button(cv,key,x,y,w,text,run) {
    UI.keyFace(cv,x,y,w,69,false);
    fit(cv,text,x+w/2,y+46,32,w-78,T.text,MID);
    UI.arrow(cv,x+w-30,y+35,'right',T.orange,11);
    hit(cv,key,x,y,w,69,run);
}
function progress(cv,x,y,w,p,colour) {
    if (!finite(p)) return;
    cv.fillRect(x,y,w,7,T.line);
    cv.fillRect(x,y,Math.round(w*Math.max(0,Math.min(1,p))),7,colour);
    fit(cv,fmt(p*100)+'%',x+w+101,y+14,31,96,T.text,RIGHT);
}
function thermometer(cv,x,y) {
    cv.arc(x,y+9,8,11,0,360,T.dim);
    cv.line(x,y-17,x,y+7,4,T.dim);
    for(let i=0;i<3;i++) cv.line(x+6,y-16+i*7,x+12,y-16+i*7,2,T.dim);
}
function dial(cv,x,label,value,unit,scale,digits,accent) {
    const y=264;
    const angle = finite(value) ? -130+260*Math.max(0,Math.min(1,value/scale)) : -130;
    const pt=(a,r)=>[x+r*Math.sin(a*Math.PI/180),y-r*Math.cos(a*Math.PI/180)];
    cv.arc(x,y,136,150,-130,130,'#333a44');
    if (angle>-130) cv.arc(x,y,137,149,-130,angle,accent);
    for(let i=0;i<=40;i++) {
        const a=i*6.5-130, major=i%10===0;
        cv.line(...pt(a,155),...pt(a,major?172:162),major?3:1.6,major?T.text:'#86939f');
        if (major) {
            const [px,py]=pt(a,scale>999?108:115);
            cv.text(fmt(scale*i/40),px,py+7,23,T.dim,MID);
        }
    }
    if (finite(value)) cv.line(...pt(angle,129),...pt(angle,166),4,T.text);
    fit(cv,label,x,y-19,29,scale>999?149:165,T.text,MID);
    const v=fmt(value,digits), w=cv.textWidth(v,70,light), u=cv.textWidth(unit,34);
    const k=Math.min(1,177/(w+u+7)), start=x-(w+u+7)*k/2;
    cv.text(v,start+w*k/2,y+45,70*k,T.text,light);
    cv.text(unit,start+(w+7)*k,y+45,34*k,T.dim);
    if (unit==='g') UI.tabIcon(cv,'dpf',x,y+121,T.dim);
    else thermometer(cv,x,y+121);
}
function stateLabel(m) {
    if (m.state.active) return m.direct ? 'Regeneration active' : 'Regeneration inferred';
    if (m.state.requested) return 'Regeneration requested';
    if (m.direct) return 'Regeneration inactive';
    if (!finite(m.soot) || !finite(m.tc)) return 'Waiting for engine data';
    return m.state.text==='FILTER HOT' ? 'Filter hot' : 'No regeneration detected';
}
function overview(cv,m,open) {
    const { state,estimate,value,accent }=m;
    const scale=finite(m.soot)?Math.max(60,Math.ceil(m.soot/20)*20):60;
    dial(cv,256,m.simulated?'Simulated soot':'Soot mass',m.soot,'g',scale,1,accent);
    dial(cv,1344,'Exhaust temp.',m.temp(m.tc),m.unit,m.unit==='°F'?1600:800,0,accent);
    const elapsed=value('44B7');
    const caption = state.active ? finite(estimate.etaMinutes) ? 'Estimated remaining' : 'Learning soot burn rate' :
        state.requested ? 'Waiting for regeneration' : 'Since last regeneration';
    cv.text(caption,800,115,34,T.text,MID);
    if (state.active) distanceTime(cv,800,185,estimate.distanceRemaining,estimate.etaMinutes);
    else if (!state.requested) distanceTime(cv,800,185,value('44BF'),finite(elapsed)?elapsed/60:null);
    g12.vehicle(cv,'dpf',m.preview?null:cv.motion);
    if (state.active) progress(cv,557,411,386,estimate.progress,accent);
    hit(cv,'soot-trend',14,76,478,358,()=>open(5));
    hit(cv,'forecast',496,76,608,358,()=>open(1));
    hit(cv,'sensors',1110,76,476,358,()=>open(4));
    UI.rule(cv,0,438,1600);
    const footer = [
        [(m.corrected?'Corrected pressure  ':'Raw pressure  ')+fmt(m.pressure,1)+' hPa',3],
        [stateLabel(m),1],
        ['Coolant  '+fmt(m.temp(m.vehicle.coolant))+' '+m.unit,4]
    ];
    footer.forEach(([label,dest],i)=>{
        const x=Math.round(i*1600/3),width=Math.round((i+1)*1600/3)-x;
        if (i) cv.fillRect(x,453,1,50,T.line);
        const colour = i===0 && m.pressure<0 ? T.amber : T.text;
        const iconX=x+(width-Math.min(cv.textWidth(label,31),435)-48)/2+15;
        if (i===2) thermometer(cv,iconX,478);
        else UI.tabIcon(cv,i?'regen':'dpf',iconX,478,i?accent:T.dim);
        fit(cv,label,iconX+36,489,31,435,colour);
        hit(cv,'footer-'+i,x,439,width,81,()=>open(dest));
    });
}
function title(cv,x,text) { fit(cv,text,x,134,40,717,T.text); }
function rows(cv,x,values) {
    values.forEach(([name,reading],i)=>{
        const y=157+i*84;
        UI.rule(cv,x,y,716);
        fit(cv,name,x,y+55,31,403,T.dim);
        fit(cv,reading,x+716,y+56,36,308,T.text,RIGHT);
    });
}
function regeneration(cv,m,open) {
    const {state,estimate,next,value}=m;
    const active=state.active, reached=next.status==='AVERAGE REACHED';
    title(cv,42,active?'Estimated remaining':state.requested?'Regeneration requested':reached?'Average interval reached':'To average interval');
    if (active) distanceTime(cv,400,243,estimate.distanceRemaining,estimate.etaMinutes);
    else if (next.ready) distanceTime(cv,400,243,next.remainingDistance,next.etaMinutes);
    else fit(cv,state.requested?'Waiting to start':reached?'Start time unknown':'Waiting for engine data',400,240,42,706,T.text,MID);
    progress(cv,44,292,606,active?estimate.progress:next.progress,m.accent);
    const note = active ? (m.direct?'Engine confirmed. ':'Inferred from heat and soot. ')+
        (finite(estimate.etaMinutes)?'Target '+fmt(m.target)+' g.':'Learning soot burn rate.') :
        'Historical average, not a predicted start.';
    fit(cv,note,400,374,29,714,T.dim,MID);
    title(cv,842,active?'During regeneration':'Current interval');
    rows(cv,842,active?[
        [m.simulated?'Simulated soot':'Soot mass',fmt(m.soot,1)+' g'],
        ['Exhaust temperature',fmt(m.temp(m.tc))+' '+m.unit],
        ['Soot change',fmt(estimate.rate,2)+' g/min']
    ]:[
        ['Distance driven',fmt(value('44BF'),1)+' km'],
        ['Average interval',km(value('44C7'))],
        ['Average speed',fmt(next.averageSpeed,1)+' km/h']
    ]);
    if (active) button(cv,'rate-trend',842,427,716,'Soot trend',()=>open(5));
    else {
        const history=finite(m.meanStart)?'Avg. soot at start  '+fmt(m.meanStart,1)+' g':'Completed cycles  '+fmt(value('44B8'));
        fit(cv,history,400,471,32,716,T.text,MID);
        button(cv,'interval-history',842,427,716,'Regeneration history',()=>open(2));
    }
}
function history(cv,m,open) {
    const {value}=m, distance=value('44BF'), seconds=value('44B7');
    const speed=finite(distance) && seconds>=600 ? distance*3600/seconds : null;
    title(cv,42,'Since last regeneration');
    rows(cv,42,[['Distance driven',fmt(distance,1)+' km'],['Engine running time',duration(finite(seconds)?seconds/60:null)],
        ['Fuel used',fmt(value('44BC'),2)+' L']]);
    button(cv,'estimate',42,427,716,m.state.active?'See current cycle':'Compare intervals',()=>open(1));
    title(cv,842,'Regeneration history');
    rows(cv,842,[['Completed cycles',fmt(value('44B8'))],['Average interval',km(value('44C7'))],['Average speed this cycle',fmt(speed,1)+' km/h']]);
    button(cv,'history-trend',842,427,716,'View soot trend',()=>open(5));
    if (finite(value('44D1'))) fit(cv,'Last at '+km(value('44D1')),758,134,28,245,T.dim,RIGHT);
}
function health(cv,m,open) {
    title(cv,42,'Filter service distance');
    fit(cv,km(m.value('4C78')),400,227,75,716,T.text,light);
    cv.text('BMW service estimate',400,266,28,T.dim,MID);
    g12.vehicle(cv,'health',m.preview?null:cv.motion);
    title(cv,842,'Filter health');
    rows(cv,842,[['Oil ash mass',fmt(m.value('44BD'),1)+' g'],['Corrected soot',fmt(m.value('44B9'),2)+' g'],
        [m.corrected?'Corrected pressure':'Raw pressure',fmt(m.pressure,1)+' hPa']]);
    button(cv,'filter-data',842,427,716,m.pressure<0?'Below zero · Check sensor readings':'View sensor readings',()=>open(4));
}

function age(record,now) {
    if (!record || !record.at) return record && record.error ? 'No data' : 'Waiting';
    const s=Math.max(0,Math.round((now-record.at)/1000));
    const time=s<60 ? s+' s' : s<3600 ? Math.floor(s/60)+' min' : Math.floor(s/3600)+' h';
    return (record.cached?'Saved · ':record.error?'Last · ':'')+time;
}
function details(cv,m,open,link=false) {
    const labels={'44BE':'Soot mass','44B9':'Corrected soot','4502':'Before filter','44EF':'Corrected temperature',
        '44ED':'Raw pressure','44F8':'Corrected pressure','44BB':'Regeneration request','44C0':'Interruption','44C2':'Block / release',
        '44BF':'Distance since regeneration','44C7':'Average interval'};
    function group(x,heading,ids) {
        title(cv,x,heading);
        ids.forEach((id,i)=>{
            const y=159+i*65;
            const r=m.records[id], spec=records[id], unit=spec ? spec.field.u : m.unit;
            const temp=unit==='°C' || id==='car', reading=id==='car'?m.vehicle.coolant:r && r.ok?r.value:null;
            const digits=unit==='g'?2:unit==='hPa' || id==='44BF'?1:0;
            const value=fmt(temp?m.temp(reading):reading,digits)+(unit?' '+(temp?m.unit:unit):'');
            const supported=!spec || !spec.variant || spec.variant===m.variant;
            UI.rule(cv,x,y,716);
            fit(cv,id==='car'?'Coolant':labels[id] || spec.label,x,y+43,29,319,T.text);
            fit(cv,id==='car'?'Vehicle':id,x+332,y+42,24,80,T.dim);
            fit(cv,supported?value:'N/A',x+571,y+43,30,153,T.text,RIGHT);
            if (supported && id!=='car' && !m.preview) fit(cv,age(r,m.now),x+716,y+42,24,140,
                r && (r.cached||r.error)?T.amber:T.dim,RIGHT);
        });
    }
    if (link) {
        group(42,'Regeneration codes',['44BB','467E','44C0','44C2']);
        group(842,'Interval data',['44BF','44C7']);
        fit(cv,'Read only · DDE address 0x12 · UDS 0x22',842,333,27,715,T.dim);
        fit(cv,'Last error: '+(m.error||'none'),842,392,27,715,m.error?T.amber:T.dim);
    } else {
        group(42,'Soot and temperature',['44BE','44B9','44BA','4502']);
        const fields=['44EF','44ED','car'];
        if (!m.preview && m.variant==='D83BX7C0') fields.splice(1,0,'44F8');
        group(842,'Pressure and coolant',fields);
    }
    fit(cv,'DDE  '+(m.variant||'--')+'     SGBD  '+(m.index||'--'),42,474,31,718,T.dim);
    button(cv,'more-data',842,434,716,link?'View sensor readings':'Diagnostic link and codes',()=>open(link?4:6));
}

function trend(cv,m,open) {
    const end=m.preview && m.history.length?m.history[m.history.length-1].t:m.now;
    const points=m.history.filter(p=>p.t<=end && p.t>=end-1200000 && finite(p.soot));
    const values=points.map(p=>p.soot);
    const lo=values.length ? Math.floor(Math.min(...values)) : 0;
    const step=values.length ? Math.max(.25,Math.ceil(Math.max(...values)-lo)/4) : 1;
    title(cv,42,'Soot mass · g');
    const elapsed=finite(m.estimate.elapsedMinutes)?' · '+duration(m.estimate.elapsedMinutes)+' · '+fmt(m.estimate.distance,1)+' km':'';
    fit(cv,stateLabel(m)+elapsed,1135,132,27,760,T.dim,RIGHT);
    for(let i=0;i<5;i++){
        const y=386-50*i;
        cv.fillRect(112,y,1020,1,T.line);
        fit(cv,String(lo+i*step),97,y+8,25,90,T.dim,RIGHT);
        cv.text(['-20 min','-15','-10','-5','Now'][i],112+i*255,429,25,T.dim,i===0?{}:i===4?RIGHT:MID);
    }
    let run=[];
    function trace(){
        if (!run.length) return;
        if (run.length>1) {
            cv.fillUnder(run,386,withAlpha(m.accent,.18));
            cv.polyline(run,4,m.accent);
        }
        const [x,y]=run[run.length-1];
        cv.circle(x,y,6,T.text);
        run=[];
    }
    points.forEach((p,i)=>{
        if (i && p.t-points[i-1].t>30000) trace();
        run.push([1132-1020*(end-p.t)/1200000,386-50*(p.soot-lo)/step]);
    });
    trace();
    if (!points.length) cv.text('Waiting for measured soot history',622,296,31,T.dim,MID);
    ['Start  '+fmt(m.estimate.startSoot,1)+' g','Target  '+fmt(m.target,1)+' g','Change  '+fmt(m.slope,2)+' g/min']
        .forEach((label,i)=>fit(cv,label,112+i*335,486,28,318,T.text));
    UI.divider(cv,1180,94,400);
    cv.text('Current',1390,154,33,T.dim,MID);
    fit(cv,fmt(m.value('44BE'),1)+' g',1390,245,73,340,T.text,light);
    button(cv,'back-cycle',1212,314,356,'Regeneration',()=>open(1));
    button(cv,'back-overview',1212,398,356,'Overview',()=>open(0));
}
const pages=[overview,regeneration,history,health,details,trend,(cv,m,open)=>details(cv,m,open,true)];
function draw(cv,page,m,open) {
    cv.gradientRect(0,70,1600,450,[[0,'#111923'],[1,T.bg]]);
    if (m.unsupported) {
        cv.text('This engine is outside the verified DPF catalog',800,257,40,T.amber,MID);
        cv.text('SGBD index '+(m.index||'--')+' · See DDE compatibility in Settings',800,324,31,T.dim,MID);
        return;
    }
    if (page!==0 && page!==5) UI.divider(cv,800,97,399);
    pages[page](cv,m,open);
}

module.exports={draw,count:pages.length};
