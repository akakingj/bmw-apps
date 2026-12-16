'use strict';
const UI=require('./interface');
const {T,RIGHT}=UI;
const num=Number.isFinite;
const dash='—';
const amt=(v,unit,places) => num(v) ? v.toFixed(places)+' '+unit : dash;
const signed=v => num(v) ? (v>0?'+':'')+amt(v,'A',2) : dash;
const colour=d => d===1?T.amber:d===-1?T.green:T.text;
function duration(minutes) {
    if (!num(minutes)) return dash;
    if (minutes<=0) return 'At reserve';
    if (minutes<1) return '< 1 min';
    if (minutes>=1440) return '> 24 h';
    const m=Math.floor(minutes);
    return m<60 ? m+' min' : Math.floor(m/60)+' h'+(m%60?' '+(m%60)+' min':'');
}

function row(cv,x,y,label,value,ink) {
    UI.rule(cv,x,y-37,430);
    cv.text(label,x,y,27,T.dim);
    UI.fit(cv,value,x+430,y,29,212,ink || T.text,RIGHT);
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
function mainBattery(cv,s) {
    const m=s ? s.main : {}, r=s ? s.rate : {};
    cv.text('Main battery',32,117,34,T.text);
    if (num(m.soh)) cv.text('Health '+m.soh+'%',462,116,26,T.dim,RIGHT);
    battery(cv,33,145,m.soc);
    cv.text(num(m.soc)?m.soc+'%':dash,158,184,47,T.text);
    cv.text(amt(m.volts,'V',2),462,183,36,T.text,RIGHT);
    const dir=r.direction;
    row(cv,32,243,dir===-1?'Charging':dir===1?'Discharging':dir===0?'Balanced':'Current',
        amt(Math.abs(m.amps == null?NaN:m.amps),'A',2),colour(dir));
    row(cv,32,298,'Net power',num(m.volts) && num(m.amps) ? amt(Math.abs(m.volts*m.amps),'W',1):dash);
    row(cv,32,353,num(r.avg)?'Mean · '+Math.floor(r.span/1000)+' s':'Mean current',num(r.avg)?amt(Math.abs(r.avg),'A',2):dash);
}

function auxiliary(cv,s) {
    const a=s?s.aux:{}, rail=s?s.rail:{};
    const direct=a.type==='LTO', bum=a.type==='BUM';
    cv.text('Auxiliary battery',528,117,34,T.text);
    cv.text(a.type || '',958,116,26,T.dim,RIGHT);
    if (direct) {
        battery(cv,528,145,a.soc);
        cv.text(num(a.soc)?a.soc+'%':dash,654,184,47,T.text);
        cv.text(amt(a.volts,'V',2),958,183,36,T.text,RIGHT);
        row(cv,528,243,'Battery current',signed(a.amps));
        row(cv,528,298,'Battery health',amt(a.soh,'%',1));
        row(cv,528,353,'Converter',signed(rail.amps));
    } else {
        cv.text('Auxiliary rail',528,177,30,T.dim);
        cv.text(amt(rail.volts,'V',2),958,180,39,T.text,RIGHT);
        row(cv,528,243,'Converter',signed(rail.amps));
        if (bum && s.trend) {
            const t=s.trend;
            row(cv,528,298,'Trend period',t.minutes+' min');
            row(cv,528,353,t.charging?'Avg. charging':'Avg. discharge',
                t.low+' to '+t.high+' A',t.charging?T.green:T.amber);
        } else if (bum) {
            row(cv,528,298,'Total charged',amt(a.chargeAh,'Ah',0));
            row(cv,528,353,'Total discharged',amt(a.dischargeAh,'Ah',0));
        } else {
            cv.text('Net current and charge level',528,302,28,T.dim);
            cv.text('unavailable.',528,338,28,T.dim);
        }
    }
}

function estimate(cv,s,age) {
    const rate=s?s.rate:{};
    const eta=rate.direction===-1?'Charging':rate.direction===0?'Balanced':
        !s || !num(s.margin) || rate.direction!==1 ? dash :
        rate.minutes===null?'Sampling…':duration(rate.minutes);
    UI.rule(cv,0,379,986);
    cv.text('Est. to PoN',32,429,31,T.text);
    UI.fit(cv,eta,462,429,36,258,rate.minutes===0?T.red:colour(rate.direction),RIGHT);
    cv.text(s && num(s.margin)?amt(s.margin,'Ah',2)+' to start reserve':'Start reserve unavailable',32,482,26,T.dim);

    cv.text('Accessory timer',528,429,30,T.text);
    const secs=s && num(s.seconds)?Math.max(0,s.seconds-age):null;
    const time=secs===null?dash:secs===0?'Checking…':Math.floor(secs/60)+' min '+secs%60+' s';
    UI.fit(cv,time,958,429,31,208,T.text,RIGHT);
    cv.text('BMW 30B run-on time',528,482,26,T.dim);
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

function consumers(cv,s) {
    cv.text('Consumer status',1020,49,35,T.text);
    UI.rule(cv,989,72,611);
    CONSUMERS.forEach(([key,label],i)=>{
        const y=118+i*89;
        const state=s && s.cabin[key];
        const value=!s ? dash : state===true?'On':state===false?'Off':'Unavailable';
        if(i) UI.rule(cv,1006,y-45,576);
        consumerIcon(cv,key,1039,y,state===true?T.orange:T.dim);
        cv.text(label,1086,y+11,31,T.text);
        UI.fit(cv,value,1568,y+11,31,168,state===true?T.orange:state===false?T.text:T.dim,RIGHT);
    });
}

function render(cv,state,back) {
    const {sample:s,age,reason,busy,retry}=state;
    UI.panel(cv,0,73,987,306);
    if (!reason) UI.divider(cv,494,73,445);
    UI.keyFace(cv,0,0,317,73,false);
    UI.arrow(cv,32,36,'left');
    cv.text('Vehicle power',65,48,33,T.orange);
    if(cv.own) cv.target(0,0,317,73,back,'BATTERIES',2);
    cv.text('Battery monitor',351,49,35,T.text);
    const status=reason?'Paused':retry?'Retry in '+retry+' s':s?'Updated '+age+' s ago':busy?'Reading…':'Waiting';
    UI.fit(cv,status,954,46,26,282,reason || retry?T.amber:T.dim,RIGHT);
    UI.rule(cv,317,72,671);
    if(reason) {
        cv.text(reason,44,194,44,T.amber);
        UI.lines(cv,'Monitoring has stopped. Return to Vehicle power and open Battery monitor to check again.',45,269,32,862,T.text);
    } else {
        mainBattery(cv,s);
        auxiliary(cv,s);
        estimate(cv,s,age);
    }
    if (!reason) consumers(cv,s);
    else UI.lines(cv,'Readings cleared',1020,124,34,548,T.dim);
    UI.divider(cv,987,0,520);
}

module.exports={render};
