'use strict';

// VehicleCondition is a passive notifier, not an ignition-cycle ID.
// Only bridge a page/focus gap if the very same listener witnessed a
// continuous stream of qualified drive-ready notifications. No disk token.
function create(ctx,now,lost){
    let watch=null,expiry=null;
    const fresh=t=>watch && watch.ready && t>=watch.last && t-watch.last<=3000;
    function leave(){
        clearTimeout(expiry);expiry=null;
        const old=watch;watch=null;
        if(old && old.link && old.link.shutdown)Promise.resolve().then(()=>old.link.shutdown()).catch(()=>{});
    }
    function enter(){
        clearTimeout(expiry);expiry=null;
        if(watch)return;
        const w=watch={last:null,ready:false};
        function VehicleCondition(v){
            if(w!==watch)return;
            const t=now();
            const ready=!!v && [10,'FAHREN'].includes(v.statusConditionVehicle) &&
                [2,'SIGNALWERT_GUELTIG'].includes(v.qualifierStatusConditionVehicle);
            const broken=w.ready && (!ready || !fresh(t));
            const changed=w.last!==null && w.ready!==ready;
            w.last=t;w.ready=ready;
            if(broken || changed)lost();
        }
        ctx.signals.watch('de.bmw.infrastructure.VehicleCondition','1',{VehicleCondition},ctx.log)
            .then(link=>{
                if(w===watch)w.link=link;
                else if(link && link.shutdown)return link.shutdown();
            }).catch(()=>{});
    }
    function idle(){
        if(!fresh(now())){leave();return false;}
        expiry=setTimeout(()=>{leave();lost();},600000);
        return true;
    }
    return {enter,leave,idle,fresh,expired:t=>watch && watch.ready && !fresh(t)};
}
module.exports={create};
