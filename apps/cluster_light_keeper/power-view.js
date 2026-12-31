'use strict';
const UI=require('./interface');
const {T,RIGHT}=UI;
const num=Number.isFinite;
const dash='—';
const amt=(v,unit,places) => num(v) ? v.toFixed(places)+' '+unit : dash;
const signed=v => !num(v) ? dash : Math.abs(v)<0.005 ? '0.00 A' : (v>0?'+':'')+amt(v,'A',2);
function duration(minutes) {
    if (!num(minutes)) return dash;
    if (minutes<=0) return 'At reserve';
    if (minutes<1) return '< 1 min';
    if (minutes>1440) return '> 24 h';
    const m=Math.floor(minutes);
    return m<60 ? m+' min' : Math.floor(m/60)+' h'+(m%60?' '+(m%60)+' min':'');
}

const percent=v=>num(v)?v+'%':dash;
const flowName=d=>d===-1?'Charging':d===1?'Discharging':d===0?'Balanced':'Current';
const flowInk=d=>d===1?T.amber:d===-1?T.green:T.text;
const magnitude=v=>num(v)?amt(Math.abs(v),'A',2):dash;
const labels=['Main battery','Auxiliary battery','Active systems'];

function row(cv,count,i,label,value,ink,icon) {
    const h=450/count, y=70+i*h, mid=y+h/2;
    if(i) UI.rule(cv,34,Math.round(y),732);
    if(icon) consumerIcon(cv,icon,61,mid,ink);
    UI.fit(cv,label,icon?106:42,mid+11,34,icon?420:480,T.text);
    UI.fit(cv,value,755,mid+11,35,246,ink||T.text,RIGHT);
}

// The map and all three detail tabs share the same visible monitor session.
function overview(cv,s,back,pick,vehicle) {
    UI.studio(cv,0,0,1600,428);
    if(vehicle) vehicle(cv,'battery');
    const {main:m,rail,rate}=s;
    function flag(x,right,title,value,sub,detail,go,key) {
        const pos=right?x+325:x+20, align=right?RIGHT:undefined;
        cv.text(title,pos,95,34,T.dim,align);
        UI.fit(cv,value,pos,173,66,300,right?T.orange:T.text,align);
        UI.rule(cv,x+20,200,305);
        if(sub) cv.text(sub,pos,253,32,T.dim,align);
        UI.fit(cv,detail,pos,sub?309:268,42,300,T.text,align);
        UI.arrow(cv,right?x+34:x+310,83,'right',T.orange,10);
        if(cv.own) cv.target(x,50,345,284,()=>pick(go),key,2);
    }
    flag(46,false,'Auxiliary supply',amt(rail.volts,'V',2),'Converter',signed(rail.amps),2,'BAT:aux');
    flag(1209,true,'Main battery',percent(m.soc),'',amt(m.volts,'V',2),1,'BAT:main');

    const color=flowInk(rate.direction);
    cv.fillRect(566,352,468,58,'#081727de');
    cv.polyline([[609,362],[594,383],[609,383],[602,400],[622,377],[607,377],[615,362],[609,362]],2.5,T.orange);
    cv.text(flowName(rate.direction),645,394,37,color);
    cv.text(magnitude(m.amps),1008,394,37,color,RIGHT);

    UI.segments(cv,0,428,1600,92,['Map','Battery details','Active systems'],-1,
        i=>i===0?back():pick(i===1?1:3),i=>['BATTERIES','BAT:details','BAT:loads'][i]);
    UI.arrow(cv,194,474,'left',T.orange);
    UI.tabIcon(cv,'batteries',667,474,T.orange);
    cv.polyline([[1184,475],[1193,475],[1201,460],[1210,487],[1219,475],[1227,475]],3,T.orange);
}

function mainBattery(cv,s) {
    const {main:m,rate:r}=s, dir=r.direction;
    row(cv,5,0,'Charge / Health',percent(m.soc)+' / '+percent(m.soh));
    row(cv,5,1,'Voltage',amt(m.volts,'V',2));
    row(cv,5,2,flowName(dir),magnitude(m.amps),flowInk(dir));
    row(cv,5,3,dir===-1?'Power in':dir===1?'Power out':'Net power',
        num(m.volts)&&num(m.amps)?amt(Math.abs(m.volts*m.amps),'W',1):dash);
    row(cv,5,4,num(r.avg)?'Average over '+Math.floor(r.span/1000)+' s':'Average current',
        num(r.avg)?magnitude(r.avg):dir?'Measuring…':dash);
}

function auxiliary(cv,s) {
    const a=s.aux, rail=s.rail, t=s.trend;
    if(a.type==='LTO') {
        // The IBS sign convention only applies to the main battery.
        row(cv,5,0,'Charge / Health',percent(a.soc)+' / '+percent(a.soh));
        row(cv,5,1,'Battery voltage',amt(a.volts,'V',2));
        row(cv,5,2,'Battery current',signed(a.amps));
        row(cv,5,3,'Supply voltage',amt(rail.volts,'V',2));
        row(cv,5,4,'Converter current',signed(rail.amps));
    } else {
        const count=t?5:4;
        row(cv,count,0,'Supply voltage',amt(rail.volts,'V',2));
        row(cv,count,1,'Converter current',signed(rail.amps));
        row(cv,count,2,'In since reset',amt(a.chargeAh,'Ah',0));
        row(cv,count,3,'Out since reset',amt(a.dischargeAh,'Ah',0));
        if(t) row(cv,count,4,(t.charging?'Charging':'Discharging')+' over '+t.minutes+' min',t.low+' to '+t.high+' A',t.charging?T.green:T.amber);
    }
    cv.text('Converter current is not battery current.',1200,493,29,T.dim,UI.MID);
}

function estimate(cv,s,age) {
    const {rate,margin}=s;
    const atLimit=num(margin) && margin<=0;
    const steady=rate.direction===-1 || rate.direction===0;
    let eta;
    if (atLimit) eta=margin===0?'At reserve':'Below reserve';
    else if (steady) eta='Not draining';
    else if (!num(margin) || rate.direction!==1) eta='Unavailable';
    else if (!num(rate.minutes)) eta='Measuring…';
    else eta=duration(rate.minutes);

    const note=!num(margin) ? 'Reserve margin not reported' :
        margin===0?'No charge above start reserve':
        amt(Math.abs(margin),'Ah',2)+(margin<0?' below':' above')+' start reserve';
    const ink=atLimit?T.red:steady?flowInk(rate.direction):num(rate.minutes)?T.amber:T.text;
    cv.text('Estimated time to start reserve',860,192,34,T.dim);
    UI.fit(cv,eta,860,284,74,665,ink);
    cv.text(note,860,343,31,T.dim);
    if (!num(s.seconds)) {
        const detail=atLimit || !num(margin) || steady ? '' :
            !num(s.main.amps) ? 'Current unavailable' :
            !num(rate.minutes) ? 'Needs 15 s of steady discharge' :
            'Based on the last '+Math.floor(rate.span/1000)+' s of discharge';
        if(detail) cv.text(detail,860,396,29,T.dim);
        return;
    }
    const secs=Math.max(0,s.seconds-age);
    const time=secs===0?'Checking…':Math.floor(secs/60)+' min '+secs%60+' s';
    UI.rule(cv,860,385,671);
    cv.text('Accessory timer',860,436,31,T.text);
    UI.fit(cv,time,1530,436,32,280,T.text,RIGHT);
    cv.text('Separate from battery reserve',860,484,27,T.dim);
}

const CONSUMERS = [
    ['climate','Climate'],
    ['seats','Seat heaters'],
    ['wheel','Steering wheel heating'],
    ['screens','Rear screens'],
    ['lights','Exterior lights']
];

function consumerIcon(cv,key,x,y,ink) {
    if (key==='climate') {
        for(let i=0;i<4;i++) {
            const a=i*Math.PI/2, c=Math.cos(a), s=Math.sin(a);
            const blade=[[2,6],[9,9],[16,8],[20,3],[16,-6],[6,0]];
            cv.quad(blade.slice(0,4).map(([dx,dy])=>[x+c*dx-s*dy,y+s*dx+c*dy]),ink);
            cv.quad([blade[0],blade[3],blade[4],blade[5]].map(([dx,dy])=>[x+c*dx-s*dy,y+s*dx+c*dy]),ink);
        }
        cv.circle(x,y,4,ink);
    } else if (key==='seats') {
        cv.polyline([[x-18,y-16],[x-11,y+10],[x-6,y+14],[x+18,y+14]],4,ink);
        for (const d of [-3,5,13]) cv.polyline([[x+d,y+6],[x+d-2,y],[x+d+1,y-7],[x+d-1,y-13]],2.5,ink);
    } else if (key==='wheel') {
        cv.arc(x,y,17,20,0,360,ink);
        cv.polyline([[x-17,y-3],[x-6,y-2],[x,y+3],[x+6,y-2],[x+17,y-3]],3,ink);
        cv.circle(x,y+1,6,ink);
        cv.line(x,y+3,x,y+18,3,ink);
    } else if (key==='screens') {
        for (const d of [-12,12]) {
            cv.strokeRoundRect(x+d-10,y-11,20,18,3,2.5,ink);
            cv.line(x+d-6,y+12,x+d+6,y+12,2.5,ink);
        }
    } else {
        cv.arc(x+5,y,13,16,0,180,ink);
        cv.line(x+5,y-15,x+5,y+15,3,ink);
        for(const d of [-9,0,9]) cv.line(x-18,y+d+3,x-2,y+d-1,2.8,ink);
    }
}

function consumers(cv,s,historical) {
    const active=CONSUMERS.filter(([key])=>s.cabin[key]===true).length;
    const known=CONSUMERS.filter(([key])=>typeof s.cabin[key]==='boolean').length;
    const summary=known===CONSUMERS.length ? (active?active+' on':'All off') :
        active?'At least '+active+' on':known?'Partial data':'No data';
    cv.text(summary,850,122,31,active?T.orange:T.dim);
    CONSUMERS.forEach(([key,label],i)=>{
        const state=s.cabin[key];
        row(cv,5,i,label,state===true?'On':state===false?'Off':'Unavailable',state===true?T.amber:T.dim,key);
    });
    cv.text(historical?'Last known status':'Switch states only · No wattage estimate',1200,493,29,T.dim,UI.MID);
}

function message(cv,reason,retry) {
    const title=reason || (retry?'Waiting for the car':'Reading batteries…');
    const detail=reason ? 'To check again, reopen Battery.' :
        retry ? 'Battery readings unavailable. Trying again automatically.' :
            'Checking both batteries and vehicle systems.';
    UI.panel(cv,0,70,1600,450);
    UI.tabIcon(cv,'batteries',86,232,T.dim);
    cv.text(title,151,247,44,reason||retry?T.amber:T.text);
    UI.lines(cv,detail,151,309,32,1040,T.dim);
}

function render(cv,state,back,tab=0,pick,vehicle) {
    const {sample:s,age,reason,busy,retry,historical,issue}=state;
    if(reason || !s) {
        UI.keyFace(cv,0,0,300,70,false);
        UI.arrow(cv,32,35,'left');
        cv.text(tab?'Battery':'Map',65,47,33,T.orange);
        if(cv.own) cv.target(0,0,300,70,back,'BATTERIES',2);
        cv.text(reason?'Paused':retry?'Retry in '+retry+' s':busy?'Reading…':'Waiting',1550,45,28,reason||retry?T.amber:T.dim,RIGHT);
        return message(cv,reason,retry);
    }

    if(!tab) overview(cv,s,back,pick,vehicle);
    else {
        UI.header(cv,'Battery',labels,tab-1,i=>pick(i+1),back,'BAT');
        UI.panel(cv,0,70,800,450);
        if(tab===1) {
            mainBattery(cv,s);
            // Do not advance an old timer or show an old estimate as current.
            if(historical) {
                cv.text('Readings are not live.',860,260,44,T.amber);
                cv.text('Retrying automatically.',860,321,32,T.dim);
            } else estimate(cv,s,age);
        } else {
            UI.studio(cv,801,70,799,450);
            if(vehicle) vehicle(cv,tab===2?'batteryAux':'batteryLoads');
            if(tab===2) auxiliary(cv,s);
            else consumers(cv,s,historical);
        }
        UI.divider(cv,800,70,450);
    }
    const y=tab?119:40;
    const status=historical?'Last reading '+age+' s ago':'Updated '+age+' s ago';
    UI.fit(cv,status,1550,y,26,275,historical?T.amber:T.dim,RIGHT);
    if(historical) UI.fit(cv,issue||'Waiting for an update',1272,y,27,tab===3?206:388,T.amber,RIGHT);
}

module.exports={render};
