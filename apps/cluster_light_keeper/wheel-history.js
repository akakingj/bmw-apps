'use strict';

// Display summaries only. Nothing loaded here can authorise a gearbox
// request, seed an estimator, or turn a previous reading into a live one.
const fs=require('fs'),path=require('path');
const DAY=86400000, lifetime=90*DAY;
const tyre='255/35 R21 / 295/30 R21';
const labels={DA1D:'Gearbox · fine',batch:'Gearbox · grouped',single:'Gearbox · sequential',DBE4:'Reported speed'};
const present=r=>Number.isFinite(r.value) || !!r.range;
function age(at,t){
    const sec=Math.floor((t-at)/1000);
    if(sec<0)return 'Clock changed';
    if(sec<60)return sec+' s ago';
    if(sec<3600)return Math.floor(sec/60)+' min ago';
    if(sec<86400)return Math.floor(sec/3600)+' h ago';
    return Math.floor(sec/86400)+' d ago';
}
function clean(r,t){
    if(!r || !Number.isSafeInteger(r.at) || r.at<1577836800000 || t<r.at || t-r.at>lifetime ||
        !Number.isInteger(r.n) || r.n<15 || r.n>360 || !Number.isFinite(r.sec) ||
        r.sec<8 || r.sec>190 || !['Limited','Consistent'].includes(r.confidence) ||
        !Object.prototype.hasOwnProperty.call(labels,r.source))return null;
    const {at,n,sec,confidence,source}=r;
    const row={at,n,sec,confidence,source};
    const bounded=x=>Number.isFinite(x) && Math.abs(x)<=15;
    if(source==='single' || source==='batch'){
        if(r.value!==null || !Array.isArray(r.range) || r.range.length!==2 ||
            !r.range.every(bounded) || r.range[0]>=r.range[1] || confidence!=='Limited')return null;
        row.value=null;row.range=r.range.slice();
    }else{
        if(!bounded(r.value) || Math.abs(r.value)>4.1 || r.range)return null;
        row.value=r.value;
    }
    return row;
}
function create(dir,log,now=Date.now){
    const file=dir && path.join(dir,'wheel-history.json');
    let rows=[],head={},dirty=false,failed=false,writeAt=0;
    try{
        const st=file && fs.lstatSync(file);
        if(st && st.isFile() && st.size<=16384){
            const data=JSON.parse(fs.readFileSync(file,'utf8'));
            if(data.schema===1 && data.tyre===tyre && Array.isArray(data.rows) && data.rows.length<=24)
                rows=data.rows.map(r=>clean(r,now())).filter(Boolean).sort((a,b)=>b.at-a.at);
        }
    }catch(_){}
    function flush(){
        if(!dirty || !file)return;
        writeAt=now();
        const tmp=file+'.'+process.pid+'.tmp';
        try{
            try{fs.unlinkSync(tmp);}catch(_){}
            fs.writeFileSync(tmp,JSON.stringify({schema:1,tyre,rows}),{mode:0o600,flag:'wx'});
            fs.renameSync(tmp,file);
            dirty=failed=false;
        }catch(_){
            if(!failed && log)log.warn('Wheels: could not save rolling history');
            failed=true;
        }
    }
    function separate(){head={};}
    function clear(){
        rows=[];separate();dirty=true;flush();
        return !failed;
    }
    function record(item,source,t){
        if(!present(item) || item.reason!=='Sampling' || t-item.at>1100)return;
        const row=clean({...item,source},t);
        if(!row)return;
        const kind=source==='DBE4'?'speed':'rotation';
        const prev=head[kind];
        if(prev && row.at<=prev.row.at)return;
        const fresh=!prev || prev.row.source!==source || row.at-prev.since>=180000;
        if(!fresh)rows=rows.filter(x=>x!==prev.row);
        head[kind]={row,since:fresh?row.at:prev.since};
        rows.unshift(row);
        rows.sort((a,b)=>b.at-a.at);
        // Keep space for the last real gearbox readings even when only
        // reported speeds are available on a later trip.
        let speed=0,rotation=0;
        rows=rows.filter(x=>x.source==='DBE4'?++speed<=12:++rotation<=12);
        dirty=true;
        if((fresh && !failed) || t-writeAt>=60000)flush();
    }
    function list(t){
        return rows.filter(x=>x.at<=t && t-x.at<=lifetime);
    }
    return {record,list,separate,flush,clear,failed:()=>failed};
}
module.exports={create,labels,age,present};
