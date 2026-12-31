'use strict';

// Crops in the original G12 art. Preserve the camera frame so the animated
// rims register with exactly the same hubs on every page.
const bounds={'040':[227,375,1523,883],'090':[125,364,1780,853],'140':[390,361,1699,894]};
const views={
    map:['090',800,257,1000], battery:['090',810,233,841],
    batteryAux:['140',1205,267,716], batteryLoads:['040',1205,267,716],
    wheels:['040',800,255,616], dampers:['140',800,255,616],
    dpf:['140',800,295,434], health:['040',400,366,460],
    gong:['140',1190,326,592]
};
function attach(g12,draw) {
    g12.cabin=draw;
    g12.vehicle=g12.tour.vehicle=function(cv,view,motion=cv.motion){
        const [id,cx,cy,w]=views[view];
        const [x,y,right,bottom]=bounds[id], scale=w/(right-x);
        const left=Math.round(cx-w/2),top=Math.round(cy-(bottom-y)*scale/2);
        if(!draw(cv,id+'-'+w,left,top))return false;
        if(motion)motion.draw(cv,id,left-x*scale,top-y*scale,scale);
        return true;
    };
}
module.exports={attach,bounds,views};
