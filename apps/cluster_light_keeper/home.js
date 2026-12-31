'use strict';

const UI = require('./interface');
const {T} = UI;

// Targets only navigate. The dial has one stop per section; the markers
// on the car are touch shortcuts to the same destinations.
const routes=[
    ['monitor','DPF Monitor','dpf'],
    ['layout','Cluster','display',0],
    ['climate','Rear cabin','rear',1],
    ['batteries','Battery','power'],
    ['wheels','Wheels & xDrive','wheels'],
    ['weather','Services','power']
];
const key=i=>'HOME:'+routes[i][0];
const boxes=[[42,34,304],[494,14,262],[844,14,288],[1280,34,278],[32,386,350],[1278,386,280]];
const leads=[
    [[346,117],[404,117],[522,239]],[[625,97],[625,192]],[[988,97],[988,202]],
    [[1282,117],[1227,117],[1188,236]],[[380,427],[407,427],[453,336]]
];
const nodes=leads.map(line=>line[line.length-1]);
function render(cv,art,selected,temps,open){
    cv.gradientRect(0,0,1600,520,[[0,'#06101b'],[.54,'#11283b'],[.67,'#24435a'],[1,'#06101b']]);
    for(let i=-9;i<=9;i++)cv.line(800+85*i,283,800+143*i,520,1,'#7096ae28');
    for(const y of [283,306,338,378,424,485])cv.fillRect(0,y,1600,1,'#7096ae26');
    cv.rampRect(0,0,1600,520,0,['#03080ee0','#0b1c2a00','#03080ee0']);
    for(let i=0;i<6;i++)cv.rampRect(230,366+i*5,1140,58-i*9,8,['#00000000','#01050ac0','#01050ac0','#00000000']);
    if(!art.vehicle(cv,'map'))art(cv,'0',444,103);
    leads.forEach((line,i)=>{
        const [x,y]=nodes[i];
        cv.polyline(line,2,'#a8dfff');
        cv.circle(x,y,14,'#a8deff');
        cv.circle(x,y,12,i===selected?'#2d8abb':'#104468');
        cv.circle(x,y,5,T.text);
    });
    routes.forEach(([id,label],i)=>{
        const [x,y,w]=boxes[i], on=i===selected, h=83;
        if(on)UI.highlight(cv,x,y,w,h);
        else {
            cv.gradientRect(x,y,w,h,[[0,'#0a1a2a80'],[1,'#193650']]);
            cv.fillRect(x,y+h-2,w,2,'#567692');
        }
        UI.tabIcon(cv,id==='climate'?'rear':id,x+42,y+41,on?T.text:T.orange);
        UI.fit(cv,label,x+81,y+53,35,w-(i===5?128:96),T.text);
        if(i===5)UI.arrow(cv,x+w-31,y+41,'right',T.orange,11);
        if(cv.own)cv.target(x,y,w,h,()=>open(i),key(i),2);
    });
    if(routes[selected][0]==='climate'&&(temps.left!=null||temps.right!=null)){
        cv.text('Rear left',555,456,28,T.dim);
        cv.text(temps.left==null?'—':temps.left+'°C',693,456,30,T.text);
        cv.text('Rear right',835,456,28,T.dim);
        cv.text(temps.right==null?'—':temps.right+'°C',988,456,30,T.text);
    }
}
// The home screen reads just the climate pair, only after the dial settles.
// Never start the seat, lighting or diagnostic sessions to populate a caption.
function create(ctx, art, open, redraw) {
    let selected=0, pressed=-1, restore=true;
    let sampling=false, epoch=0, nextRead=0, pending=false, temps={};
    function stop() {
        sampling=false; epoch++; nextRead=0; temps={}; restore=true; pressed=-1;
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
    }
    function touch(phase,x,y){
        const hit=nodes.findIndex(([u,v])=>Math.hypot(u-x,v-y)<40);
        if(phase===1)pressed=hit;
        if(pressed<0)return false;
        if(phase===3){
            const last=pressed;
            pressed=-1;
            if(last===hit)choose(hit);
        }
        return true;
    }
    return {stop,tick,move,touch,enter:()=>choose(selected),render:cv=>render(cv,art,selected,temps,choose)};
}
module.exports={create,routes,key,render};
