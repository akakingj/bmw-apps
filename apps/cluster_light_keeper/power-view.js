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

function row(cv,x,y,label,value,end) {
    UI.rule(cv,x,y-34,end-x);
    cv.text(label,x,y,28,T.dim);
    UI.fit(cv,value,end,y,30,198,T.text,RIGHT);
}
function battery(cv,x,y,soc) {
    const ink=!num(soc) ? T.dim : soc>=70 ? T.green : soc>=40 ? T.amber : T.red;
    cv.strokeRoundRect(x,y,96,44,4,2,T.dim);
    cv.fillRect(x+97,y+12,6,20,T.dim);
    for(let i=0;i<10;i++) {
        const fill=num(soc)?Math.max(0,Math.min(1,(soc-i*10)/10)):0;
        cv.fillRect(x+4+i*9,y+5,7,34,'#0e1114');
        if (fill) cv.fillRect(x+4+i*9,y+5,7*fill,34,ink);
    }
}
// The last complete snapshot is marked as historical during a brief outage.
// Never advance an old countdown or present an old estimate as current.
const split=544, side=1026, footer=383;
const dirColour=d => d===1?T.amber:d===-1?T.green:T.text;
function mainBattery(cv,s) {
    const m=s.main, r=s.rate, dir=r.direction;
    const end=split-30;
    cv.text('Main battery',32,120,36,T.text);
    if(num(m.soh)) cv.text('Health '+m.soh+'%',end,119,27,T.dim,RIGHT);
    battery(cv,33,145,m.soc);
    cv.text(num(m.soc)?m.soc+'%':dash,155,187,52,T.text);
    cv.text(amt(m.volts,'V',2),end,185,37,T.text,RIGHT);

    const flow=dir===-1?'Charging':dir===1?'Discharging':dir===0?'Balanced':'Current';
    const ink=dirColour(dir);
    const tint=dir===-1?'#318d653b':dir===1?'#b47a363b':'#868b9120';
    cv.rampRect(0,211,split,70,0,[tint,tint,'#0b0d1000']);
    cv.fillRect(0,211,5,70,ink);
    cv.text(flow,32,258,37,ink);
    cv.text(num(m.amps)?amt(Math.abs(m.amps),'A',2):dash,end,258,38,ink,RIGHT);

    row(cv,32,319,dir===-1?'Power in':dir===1?'Power out':'Net power',
        num(m.volts) && num(m.amps) ? amt(Math.abs(m.volts*m.amps),'W',1):dash,end);
    row(cv,32,366,num(r.avg)?'Average over '+Math.floor(r.span/1000)+' s':'Average current',
        num(r.avg)?amt(Math.abs(r.avg),'A',2):dir?'Measuring…':dash,end);
}

function auxiliary(cv,s) {
    const a=s.aux, rail=s.rail, x=split+30, end=side-30;
    cv.text('Auxiliary battery',x,120,36,T.text);
    if(a.type==='LTO') {
        battery(cv,x,145,a.soc);
        cv.text(num(a.soc)?a.soc+'%':dash,x+118,187,49,T.text);
        cv.text(amt(a.volts,'V',2),end,185,36,T.text,RIGHT);
        // Keep the PCU's reported sign: the IBS sign convention only
        // applies to the main battery.
        row(cv,x,252,'Battery current',signed(a.amps),end);
        row(cv,x,311,'Battery health',num(a.soh)?a.soh+'%':dash,end);
        row(cv,x,366,'Converter',signed(rail.amps),end);
        return;
    }
    row(cv,x,174,'Supply voltage',amt(rail.volts,'V',2),end);
    row(cv,x,228,'Converter current',signed(rail.amps),end);
    UI.rule(cv,x,249,end-x);
    const t=s.trend;
    if (t) {
        cv.text('Average over '+t.minutes+' min',x,291,28,T.dim);
        cv.text(t.charging?'Charging':'Discharging',x,350,32,t.charging?T.green:T.amber);
        UI.fit(cv,t.low+' to '+t.high+' A',end,350,32,214,T.text,RIGHT);
    } else if (a.type==='BUM' && (num(a.chargeAh)||num(a.dischargeAh))) {
        cv.text('Since reset',x,287,27,T.dim);
        cv.text('In',x,344,28,T.dim);
        cv.text(amt(a.chargeAh,'Ah',0),x+39,344,30,T.text);
        cv.text('Out',x+211,344,28,T.dim);
        cv.text(amt(a.dischargeAh,'Ah',0),x+267,344,30,T.text);
    } else {
        UI.lines(cv,'Charge level and battery current unavailable.',x,299,28,end-x,T.dim);
    }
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
    UI.rule(cv,0,footer,side);
    const ink=atLimit?T.red:steady || !num(rate.minutes)?T.dim:T.amber;
    if (!num(s.seconds)) {
        // When the car does not report an accessory countdown, use the
        // space for the basis of the estimate rather than a second timer.
        cv.text('Estimated time to start reserve',32,435,33,T.text);
        UI.fit(cv,eta,side-30,435,38,355,ink,RIGHT);
        const detail=atLimit || !num(margin) || steady ? '' :
            !num(s.main.amps) ? 'Current unavailable' :
            !num(rate.minutes) ? 'Needs 15 s of steady discharge' :
            'Based on the last '+Math.floor(rate.span/1000)+' s of discharge';
        cv.text(note,32,486,27,T.dim);
        if(detail) UI.fit(cv,detail,side-30,486,27,490,T.dim,RIGHT);
        return;
    }

    cv.text('Est. time to reserve',32,435,30,T.text);
    UI.fit(cv,eta,split-30,435,34,237,ink,RIGHT);
    cv.text(note,32,486,27,T.dim);
    const x=split+30, end=side-30;
    const secs=Math.max(0,s.seconds-age);
    const time=secs===0?'Checking…':Math.floor(secs/60)+' min '+secs%60+' s';
    cv.text('Accessory timer',x,435,30,T.text);
    UI.fit(cv,time,end,435,31,215,T.text,RIGHT);
    cv.text('Separate from battery reserve',x,486,27,T.dim);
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
    cv.text(historical?'Last known status':'Consumer status',side+30,49,35,historical?T.amber:T.text);
    const summary=known===CONSUMERS.length ? (active?active+' on':'All off') :
        active?'At least '+active+' on':known?'Partial data':'No data';
    if(summary) cv.text(summary,1568,48,30,active?T.orange:T.dim,RIGHT);
    UI.rule(cv,side+2,72,1598-side);
    CONSUMERS.forEach(([key,label],i)=>{
        const y=118+i*89, state=s.cabin[key];
        const value=state===true?'On':state===false?'Off':'Unavailable';
        if(i) UI.rule(cv,side+18,y-45,1560-side);
        if(state===true) cv.rampRect(side+2,y-44,1598-side,87,0,['#ce501b30','#76361925','#e2852800']);
        consumerIcon(cv,key,side+50,y,state===true?T.orange:T.dim);
        UI.fit(cv,label,side+95,y+11,31,state==null?280:350,T.text);
        UI.fit(cv,value,1568,y+11,31,162,state===true?T.orange:T.dim,RIGHT);
    });
}

function message(cv,reason,retry) {
    const title=reason || (retry?'Waiting for the car':'Reading batteries…');
    const detail=reason ? 'To check again, reopen Battery monitor.' :
        retry ? 'Battery readings unavailable. Trying again automatically.' :
            'Checking both batteries and vehicle systems.';
    UI.panel(cv,0,73,1600,447);
    battery(cv,48,184,null);
    cv.text(title,197,225,44,reason||retry?T.amber:T.text);
    UI.lines(cv,detail,199,289,32,1040,T.dim);
}

function render(cv,state,back,direct) {
    const {sample:s,age,reason,busy,retry,historical,issue}=state;
    UI.keyFace(cv,0,0,317,73,false);
    UI.arrow(cv,32,36,'left');
    cv.text(direct?'Cockpit Tools':'Vehicle power',65,48,33,T.orange);
    if(cv.own) cv.target(0,0,317,73,back,'BATTERIES',2);
    if(historical) cv.text('Last reading '+age+' s ago',350,48,31,T.amber);
    const status=reason?'Paused':retry?'Retry in '+retry+' s':historical?'Refreshing…':s?'Updated '+age+' s ago':busy?'Reading…':'Waiting';
    UI.fit(cv,status,(s?side:1600)-30,46,26,282,reason||retry||historical?T.amber:T.dim,RIGHT);
    UI.rule(cv,317,72,(s?side:1600)-317);
    if(reason || !s) return message(cv,reason,retry);

    UI.panel(cv,0,73,side,footer-73);
    mainBattery(cv,s);
    auxiliary(cv,s);
    if (historical) {
        UI.rule(cv,0,footer,side);
        cv.text(issue || 'Waiting for an update',32,435,33,T.amber);
        cv.text('Readings are not live. Retrying automatically.',32,486,27,T.dim);
    } else estimate(cv,s,age);
    consumers(cv,s,historical);
    UI.divider(cv,split,73,!historical && num(s.seconds)?447:footer-73);
    UI.divider(cv,side,0,520);
}

module.exports={render};
