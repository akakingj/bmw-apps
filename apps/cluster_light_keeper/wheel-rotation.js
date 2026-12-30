'use strict';

// GSZFBCE SG_FUNKTIONEN, service 22. These four records are independent
// unsigned bytes in rad/s with ADD -40. NOT the DA1D word encoding.
const ids=[0x6021,0x6022,0x6023,0x6024]; // FL FR RL RR
function request(source,index){
    const list=source==='batch'?ids:[ids[index]];
    const data=[];
    for(const id of list)data.push(id>>8,id&255);
    return data;
}
function decode(b,source,index){
    const data=request(source,index);
    // Require every requested identifier in order; an omitted, duplicated
    // or foreign record must not shift wheel positions.
    if(!b || b[0]!==0x62 || b.length!==1+3*data.length/2)return null;
    const rates=[];
    for(let i=0;i<data.length/2;i++){
        const j=1+i*3,n=b[j+2];
        if(b[j]!==data[2*i] || b[j+1]!==data[2*i+1] ||
            !Number.isInteger(n) || n<=0 || n>=255)return null;
        rates.push(n-40);
    }
    return rates;
}

// For one shared integer encoding the quantization cell may start
// anywhere from q-1 to q (truncation, nearest, ceiling). Enclose ALL
// such placements in 16 overlapping slices. Never pick a favourite
// rounding rule, estimate an offset, or fit the axles to one another.
// Each corner must admit one rate/reference-speed slope across the
// steady runs. Use the same speed envelope for all four wheels; the
// front/rear split of reported km/h is not used in this ratio.
function refine(rows){
    if(rows.length<15)return null;
    const rates=new Set(rows.map(r=>r.q[0]));
    if(rates.size<5 || Math.max(...rates)-Math.min(...rates)<8)return null;
    let low=Infinity,high=-Infinity;
    for(let i=0;i<16;i++){
        const a=i/16-1,b=(i+1)/16;
        const min=[0,0,0,0],max=[Infinity,Infinity,Infinity,Infinity];
        let ok=true;
        for(const row of rows){
            for(let k=0;k<4;k++){
                min[k]=Math.max(min[k],(row.q[k]+a)/row.highSpeed);
                max[k]=Math.min(max[k],(row.q[k]+b)/row.lowSpeed);
                if(min[k]>max[k]){ok=false;break;}
            }
            if(!ok)break;
        }
        if(!ok)continue;
        low=Math.min(low,100*((min[0]+min[1])/(max[2]+max[3])-1));
        high=Math.max(high,100*((max[0]+max[1])/(min[2]+min[3])-1));
    }
    // A poor fit across speeds cannot manufacture a precise result.
    return high-low>=.15?[low,high]:null;
}
module.exports={request,decode,refine};
