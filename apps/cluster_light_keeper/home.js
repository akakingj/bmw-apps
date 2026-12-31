'use strict';

const UI = require('./interface');
const {T,MID} = UI;

// Order is also the controller sequence. Entries only navigate; they never
// run a test, change a setting, upload data, or request shutdown.
const routes = [
    ['monitor','DPF Monitor','dpf'],
    ['batteries','Battery monitor','power'],
    ['layout','Cluster display','display',0],
    ['gong','Green light gong','status'],
    ['regen','DPF alerts','display',7],
    ['wheels','Wheels & xDrive','wheels'],
    ['climate','Climate','rear',1],
    ['seats','Seats & massage','rear',2],
    ['shades','Sun shades','rear',5],
    ['lighting','Lighting','rear',7],
    ['screens','Rear screens','rear',6],
    ['weather','Weather & traffic','power'],
    ['logs','Diagnostic reports','power'],
    ['shutdown','Shut down','power']
];
const WIDTH=444, STEP=72, HEADER=62, BOTTOM=HEADER+5*STEP;
const key=i=>'HOME:'+routes[i][0];
const speedName={standard:'Standard',compact:'Compact',bold:'Bold'};
const group=i=>i<6?0:i<11?1:2;
const angle=i=>group(i)*4;

function caption(cv,i,cfg,status,temps) {
    const id=routes[i][0], x=36;
    const hint={
        monitor:'Soot, temperature and regeneration',
        batteries:'Charge, current and active systems',
        layout:cfg.enabled ? speedName[cfg.speed]+' speed digits   /   '+cfg.feather+' px map blend' : 'Map style, speed digits and cluster pages',
        gong:status.alertsOff ? 'Green light alert off in Cluster Functions' :
            status.gong==='ready' && status.mini && (!status.greenEvent || status.greenEvent.result==='pending') ?
                'POC saved   /   Waiting for Cluster Functions' : 'Camera profile and BMW gong',
        regen:!cfg.enabled?'Enable Cluster display to show DPF alerts':
            'Cluster and head-up display   /   '+(cfg.regen?'On':'Off'),
        wheels:'Axle steering, dampers and tyre comparison',
        climate:'Temperature, air flow and automatic mode',
        seats:'Seat position, Executive Lounge and massage',
        shades:'Rear windows and panoramic roof blinds',
        lighting:'Rear reading and courtesy lights',
        screens:'Left and right entertainment controls',
        weather:'Check the ConnectedDrive connection',
        logs:'App logs and private uploads',
        shutdown:'Check parking conditions before shutdown'
    };
    UI.rule(cv,24,348,664);
    cv.fillRect(x,346,48,3,T.orange);
    cv.text(id==='climate'?'Rear climate':routes[i][1],x,413,42,T.text);
    if(id==='climate' && (temps.left!=null || temps.right!=null)) {
        const temp=t=>t==null?'—':t+'°C';
        cv.text('Left',x,469,30,T.dim);
        cv.text(temp(temps.left),x+74,469,34,T.text);
        cv.fillRect(x+194,442,1,31,'#646b71');
        cv.text('Right',x+224,469,30,T.dim);
        cv.text(temp(temps.right),x+312,469,34,T.text);
    } else UI.fit(cv,hint[id],x,468,32,642,T.dim);
}

function studio(cv,draw,frame){
    const c=356;
    cv.gradientRect(0,0,712,520,[[0,'#080b10'],[.22,'#171e26'],[.4,'#415365'],[.41,'#263544'],[.66,'#10151c'],[1,'#080a0d']]);
    cv.rampRect(0,0,712,520,0,['#030608bf','#03060800','#030608ba']);
    cv.rampRect(0,212,712,2,0,['#818f9800','#b9d1dfae','#818f9800']);
    const model='740Ld',x=c-(cv.textWidth(model,45)+14+cv.textWidth('xDrive',36))/2;
    cv.text(model,x,56,45,T.text);
    cv.text('xDrive',x+cv.textWidth(model,45)+14,56,36,'#bac9d6');
    for(let i=0;i<5;i++){
        const w=636-i*34;
        cv.rampRect(c-w/2,272+i*3,w,45-i*6,20,['#01020700','#01030656','#01020700']);
    }
    if(!draw(cv,String(frame),0,73))require('./sedan')(cv,138,101);
}

function panel(cv,start,selected) {
    const x=start?1156:712;
    cv.gradientRect(x,0,WIDTH,BOTTOM,[[0,'#111419'],[1,'#24272d']]);
    const accent=group(selected)===(start?1:0);
    cv.rampRect(x,0,WIDTH,HEADER,0,['#1f242a','#13161a']);
    cv.text(start?'Rear cabin':'Driving',x+25,43,33,accent?T.orange:'#c7cdd3');
    cv.fillRect(x,0,WIDTH,2,accent?T.orange:'#545c65');
    const count=start?5:6,step=(BOTTOM-HEADER)/count;
    for(let n=0;n<count;n++){
        const i=start+n,y=HEADER+n*step,mid=y+step/2,hot=i===selected;
        if(hot)UI.highlight(cv,x,y,WIDTH,step);
        else if(n===0 || selected!==i-1)UI.rule(cv,x+15,y,WIDTH-30);
        UI.tabIcon(cv,routes[i][0],x+45,mid,hot?T.orange:'#c5ced8');
        UI.fit(cv,routes[i][1],x+86,mid+11,34,WIDTH-139,T.text);
        UI.arrow(cv,x+WIDTH-29,mid,'right',hot?T.orange:'#87929c',9);
    }
}

function render(cv,art,frame,selected,cfg,status,temps,open){
    studio(cv,art,frame);
    caption(cv,selected,cfg,status,temps);
    panel(cv,0,selected);
    panel(cv,6,selected);
    const dock=[712,1030,1375,1600];
    cv.gradientRect(712,BOTTOM,888,520-BOTTOM,[[0,'#282e34'],[1,'#121519']]);
    UI.rule(cv,712,BOTTOM,888);
    routes.forEach(([id,label],i)=>{
        if(i<11){
            const step=i<6?60:STEP;
            if(cv.own)cv.target(i<6?712:1156,HEADER+step*(i<6?i:i-6),WIDTH,step,()=>open(i),key(i),2);
            return;
        }
        const x=dock[i-11],w=dock[i-10]-x,hot=i===selected,mid=471;
        if(hot)UI.highlight(cv,x,BOTTOM,w,520-BOTTOM);
        if(i>11)cv.fillRect(x,441,1,60,'#4e535a');
        const left=x+(w-cv.textWidth(label,29)-55)/2;
        UI.tabIcon(cv,id,left+19,mid,hot||id==='shutdown'?T.orange:'#c5ced8');
        cv.text(label,left+55,mid+10,29,T.text);
        if(cv.own)cv.target(x,BOTTOM,w,520-BOTTOM,()=>open(i),key(i),2);
    });
    cv.fillRect(1155,0,1,BOTTOM,'#484e56');
    UI.divider(cv,711,0,520);
}

// The home screen reads just the climate pair, only after the dial settles.
// Never start the seat, lighting or diagnostic sessions to populate a caption.
function create(ctx, art, open, redraw) {
    let selected=0, frame=0, nextFrame=0, restore=true;
    let sampling=false, epoch=0, nextRead=0, pending=false, temps={};
    function stop() {
        sampling=false; epoch++; nextRead=0; temps={}; restore=true;
    }
    async function read(ticket) {
        pending=true;
        let proxy, pair={};
        try {
            const decode=require('./rear-control').temperatures;
            proxy=await ctx.signals.proxy('de.bmw.infotainment.climate.Climate','1');
            for(const modern of [true,false]){
                if(epoch!==ticket) return;
                try {
                    const v=await proxy.getValue(modern?'statusACFond2':'statusClimateFond',1000);
                    pair=decode(v,modern);
                    if(pair.left!=null || pair.right!=null) break;
                }catch(_){}
            }
        }catch(_){} finally {
            if(proxy && proxy.shutdown)try{await proxy.shutdown();}catch(_){}
            pending=false;
            if(epoch===ticket){temps=pair;redraw();}
        }
    }
    function choose(i){
        selected=i;
        open(routes[i]);
    }
    function move(step){
        selected=(selected+step+routes.length)%routes.length;
        redraw();
    }
    function tick(now,visible) {
        if(!visible){if(sampling)stop();return;}
        const d=ctx.display;
        const own=d && d.own();
        if(own && !d.sheet){
            if(restore){
                d._focus({k:'tgt:'+key(selected)});
                restore=false;
            }
            const i=routes.findIndex((r,n)=>d.focusKey==='tgt:'+key(n));
            if(i!==-1 && i!==selected){selected=i;redraw();}
        }
        if(routes[selected][0]==='climate' && ctx.signals && !(d && d.sheet)){
            if(!sampling){sampling=true;nextRead=now+350;}
            if(!pending && now>=nextRead){nextRead=now+5000;read(epoch);}
        }else if(sampling){sampling=false;epoch++;temps={};}
        const target=angle(selected);
        if(frame!==target && now>=nextFrame){
            frame=own ? frame+Math.sign(target-frame) : target;
            nextFrame=now+55;
            redraw();
        }
    }
    return {stop,tick,move,enter:()=>choose(selected),
        render:(cv,cfg,status)=>render(cv,art,frame,selected,cfg,status,temps,choose)};
}
module.exports={create,routes,key,angle,render};
