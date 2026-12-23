'use strict';

const UI = require('./interface');
const {T,MID,RIGHT} = UI;
const routes = [
    ['layout','Cluster layout','display',0],
    ['pages','Cluster pages','display',5],
    ['gong','Green light gong','status'],
    ['regen','DPF alerts','display',7],
    ['climate','Rear climate','rear',1],
    ['seats','Seats & massage','rear',2],
    ['shades','Shades & lights','rear',5],
    ['screens','Rear screens','rear',6],
    ['batteries','Battery monitor','power'],
    ['weather','Weather & traffic','power'],
    ['logs','Upload logs','power'],
    ['shutdown','Shut down','power']
];
const WIDTH=444, STEP=84, HEADER=72, BOTTOM=408;
const key=i=>'HOME:'+routes[i][0];
const speedName={standard:'Standard',compact:'Compact',bold:'Bold'};
const on=v=>v?'On':'Off';

function summary(i, cfg, status, temps) {
    switch (i) {
    case 0: return ['Map edge',cfg.feather+' px','Speed',speedName[cfg.speed]];
    case 1: return ['Battery',on(cfg.health),'DPF',on(cfg.dpf)];
    case 2: return ['BMW gong',status.gong==='ready' && status.mini?'Ready':'Check status'];
    case 3: return ['Regeneration alerts',on(cfg.regen)];
    case 4: {
        const temp=t=>t==null?'—':t+'°C';
        return ['Left',temp(temps.left),'Right',temp(temps.right)];
    }
    case 5: return ['Position   /   Massage   /   Lounge'];
    case 6: return ['Windows   /   Roof shades   /   Lights'];
    case 7: return ['Left and right rear screens'];
    case 8: return ['Main battery   /   Auxiliary supply'];
    case 9: return ['Weather and real-time traffic'];
    case 10: return ['ConnectedDrive','Private GitHub'];
    case 11: return ['Check parking conditions first'];
    }
}

function glyph(cv,i,x,y,c) {
    if(i===8){
        cv.strokeRoundRect(x-19,y-12,35,24,3,3,c);
        cv.fillRect(x+18,y-5,4,10,c);
        for(let n=-11;n<=7;n+=9)cv.fillRect(x+n,y-7,3,14,c);
    }else if(i===9){
        cv.arc(x,y,17,20,0,360,c);
        cv.line(x-18,y,x+18,y,2.5,c);
        for(const s of [-1,1]){
            cv.polyline([[x,y-18],[x+s*7,y-10],[x+s*9,y],[x+s*7,y+10],[x,y+18]],2.5,c);
            cv.polyline([[x-14,y+s*12],[x,y+s*9],[x+14,y+s*12]],2.5,c);
        }
    }else if(i===10){
        cv.polyline([[x-13,y-5],[x,y-18],[x+13,y-5]],3,c);
        cv.line(x,y-17,x,y+7,3,c);
        cv.polyline([[x-18,y+3],[x-18,y+17],[x+18,y+17],[x+18,y+3]],3,c);
    }else UI.tabIcon(cv,'power',x,y,c);
}

function active(cv,x,y,w,h) {
    cv.gradientRect(x,y,w,h,[[0,'#dc4525'],[.45,'#b82e1c'],[.94,'#921912'],[1,'#c73d1f']]);
    cv.fillRect(x,y,w,2,'#ff9569');
    cv.fillRect(x,y+h-3,w,3,T.orange);
}

function panel(cv,start,selected,cfg,status) {
    const x=start?1600-WIDTH:0;
    const accent=selected>=start && selected<start+4 ? T.orange : '#dde3eb';
    cv.gradientRect(x,0,WIDTH,BOTTOM,[[0,'#101317'],[1,'#25282d']]);
    cv.fillRect(x,0,WIDTH,2,accent===T.orange?T.orange:'#707881');
    UI.tabIcon(cv,start?'rear':'display',x+46,37,accent);
    cv.text(start?'Rear passengers':'Driver',x+87,49,38,accent);
    const values=[speedName[cfg.speed],Number(cfg.health)+Number(cfg.dpf)+' on',
        status.gong==='ready' && status.mini?'Ready':'',on(cfg.regen)];
    for(let n=0;n<4;n++){
        const i=start+n,y=HEADER+n*STEP,mid=y+42,hot=i===selected;
        if(hot)active(cv,x,y,WIDTH,STEP);
        else UI.rule(cv,x,y,WIDTH);
        const value=start?'':values[n];
        const right=x+WIDTH-53;
        UI.fit(cv,routes[i][1],x+24,mid+11,34,WIDTH-95-cv.textWidth(value,28),T.text);
        if(value)cv.text(value,right,mid+10,28,hot?T.text:T.dim,RIGHT);
        UI.arrow(cv,x+WIDTH-27,mid,'right',hot?T.text:T.orange,9);
    }
}

function marker(cv,i){
    const locations=[[289,148],[289,148],[286,146],[289,148],[463,148],[480,165],[474,130],[431,148],
        [570,186],[441,112],[441,112],[570,186]];
    const [dx,y]=locations[i],x=WIDTH+dx;
    if(i>=8){
        cv.circle(x,y,36,'#ff672422');
        cv.circle(x,y,32,T.orange);
        cv.circle(x,y,30,'#0e1117');
        glyph(cv,i,x,y,'#ffba80');
        return;
    }
    const a=i<4?WIDTH:1600-WIDTH,dir=i<4?1:-1,b=114+STEP*(i%4);
    const pts=[[a,b],[a+dir*42,b],[x-dir*41,y],[x,y]];
    cv.polyline(pts,8,'#ff65262c');
    cv.polyline(pts,2.4,'#ff9048');
    cv.circle(x,y,19,'#ff712e40');
    cv.circle(x,y,13,T.orange);
    cv.circle(x,y,11,'#181413');
    cv.circle(x,y,5,'#ffad62');
}

function studio(cv,draw,frame,selected,info){
    cv.gradientRect(WIDTH,0,712,BOTTOM,[[0,'#06080b'],[.56,'#384759'],[.57,'#263444'],[1,'#06090e']]);
    cv.rampRect(WIDTH,0,712,BOTTOM,0,['#030608ba','#03060a00','#030608ba']);
    UI.rule(cv,WIDTH,232,712);
    cv.text('740Ld xDrive',800,54,36,'#edf2f8',MID);
    for(let i=0;i<5;i++){
        const w=630-i*30;
        cv.rampRect(800-w/2,272+i*3,w,45-i*6,20,['#01020700','#01030656','#01020700']);
    }
    if(!draw(cv,String(frame),WIDTH,75))require('./sedan')(cv,582,103);
    if(frame===angle(selected))marker(cv,selected);
    const width=info.map((text,i)=>cv.textWidth(text,i%2?34:29));
    let x=800-(width.reduce((a,b)=>a+b,0)+(info.length-1)*17+(info.length===4?30:0))/2;
    info.forEach((text,i)=>{
        if(i===2){cv.fillRect(x+6,352,1,34,'#697683');x+=30;}
        cv.text(text,x,380,i%2?34:29,i%2?T.text:'#c1d0df');
        x+=width[i]+17;
    });
}
const angle=i=>Math.floor(i/4)*4;

function render(cv,art,frame,selected,cfg,status,temps,open){
    panel(cv,0,selected,cfg,status);
    panel(cv,4,selected,cfg,status);
    studio(cv,art,frame,selected,summary(selected,cfg,status,temps));
    cv.gradientRect(0,413,1600,107,[[0,'#2c3137'],[1,'#111419']]);
    cv.fillRect(0,413,1600,2,'#757e87');
    routes.forEach(([id,label],i)=>{
        if(i<8){
            if(cv.own)cv.target(i<4?0:1600-WIDTH,HEADER+STEP*(i%4),WIDTH,STEP,()=>open(i),key(i),2);
            return;
        }
        const x=(i-8)*400,hot=i===selected, left=x+200-(cv.textWidth(label,34)+62)/2;
        if(hot)active(cv,x,413,400,107);
        else if(i>8)cv.fillRect(x,415,1,105,'#60656b');
        glyph(cv,i,left+21,466,hot?T.text:i===11?'#ffac80':'#cbd5df');
        cv.text(label,left+62,478,34,T.text);
        if(cv.own)cv.target(x,413,400,107,()=>open(i),key(i),2);
    });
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
        if(selected===4 && ctx.signals && !(d && d.sheet)){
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
