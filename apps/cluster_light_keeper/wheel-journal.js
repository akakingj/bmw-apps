'use strict';
const UI=require('./interface');
const {T,MID,RIGHT}=UI;
const {present,age,labels}=require('./wheel-history');
function latest(s,i,t){
    const live=i?s.reported:s.result;
    if(live && present(live) && live.reason==='Sampling')return null;
    return (s.history||[]).find(x=>(x.source==='DBE4')===!!i && x.at<=t);
}
function button(cv,x,w,text,name,click){
    cv.gradientRect(x,453,w,62,[[0,'#2b2e33'],[1,'#14171a']]);
    cv.text(text,x+w/2,494,29,T.orange,MID);
    if(cv.own && click)cv.target(x,448,w,72,()=>click(name),'WHEEL:'+name,2);
}
function draw(cv,rows,page,confirm,resetAllowed,cmd,format,t){
    const pages=Math.max(1,Math.ceil(rows.length/4));
    page=Math.max(0,Math.min(pages-1,page));
    cv.text('Saved comparisons',32,123,36,T.text);
    cv.text('UTC',330,122,26,T.dim);
    cv.text('Rear compared with front',801,122,28,T.dim,MID);
    cv.text('Page '+(page+1)+' / '+pages,1567,121,28,T.dim,RIGHT);
    if(!rows.length)cv.text('No completed readings saved yet.',800,284,36,T.dim,MID);
    rows.slice(4*page,4*page+4).forEach((row,i)=>{
        const y=145+i*75;
        UI.rule(cv,32,y,1536);
        const utc=new Date(row.at).toISOString();
        cv.text(utc.slice(8,10)+'/'+utc.slice(5,7)+'  '+utc.slice(11,16),33,y+49,29,T.amber);
        cv.text(row.source==='DBE4'?'Reported speed':'Circumference',282,y+49,32,T.text);
        UI.fit(cv,format(row),682,y+49,33,308,T.text,MID);
        cv.text(row.n+' samples',1035,y+48,27,T.dim,RIGHT);
        cv.text(row.sec.toFixed(1)+' s',1178,y+48,27,T.dim,RIGHT);
        cv.text(row.source==='DBE4'?'DSC · km/h':labels[row.source],1566,y+48,27,T.dim,RIGHT);
    });
    if(confirm && resetAllowed){
        cv.text('Clear all readings and recheck rotation for new tyres?',32,495,30,T.amber);
        button(cv,1005,260,'Cancel','cancel',cmd);
        button(cv,1270,318,'Clear history','clear',cmd);
        return;
    }
    button(cv,12,290,'Comparison','return',cmd);
    if(pages>1){
        if(page>0)button(cv,307,224,'Newer','newer',cmd);
        if(page+1<pages)button(cv,536,224,'Older','older',cmd);
    }
    if(resetAllowed && rows.length)button(cv,1270,318,'New tyres','reset',cmd);
    else if(rows.length)cv.text('Park to clear after a tyre change',1566,494,27,T.dim,RIGHT);
}
module.exports={draw,button,latest,labels,age};
