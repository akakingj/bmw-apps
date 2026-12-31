'use strict';

// One foreground press, two existing read-only interlocks from
// power-controller.js. No commands, saved authorization or background retry.
const VEHICLE = 'de.bmw.infotainment.vehicle.Vehicle2';
const READ = {maxRetries:0, callTimeoutMs:1000, pendingTimeoutMs:1150, hardTimeoutMs:1200};
const UNKNOWN = 'Park and zero speed not verified.';
const STOP = 'Stop and select Park first.';
const denied = message => ({ok:false, message, valid:()=>false});
const zero = v => !!v && v.speedVehicleCentreOfGravity === 0;
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
function clock() {
    const t = process.hrtime();
    return t[0]*1000 + t[1]/1e6;
}

function create(ctx,now=clock) {
    let busy=false, generation=0;
    return async function check(active) {
        if (busy) return denied('Already checking Park.');
        busy=true;
        const id=++generation, opened=now();
        let cancelled=false, motion=false, timer;
        const here=()=>!cancelled && id===generation && active()===true;
        async function verify() {
            if (!here()) return denied(UNKNOWN);
            const {Diag,replyTo}=require('./kit/diag');
            const diag=new Diag(ctx.signals,ctx.log);
            diag.quiet=true;
            let speed;
            try {
                // A notification can veto the check even if the two explicit
                // speed reads bracketing the diagnostic reads are both zero.
                speed=await ctx.signals.watch(VEHICLE,'1',{
                    statusCarSpeed2(v) { if (!zero(v)) motion=true; }
                },ctx.log);
                if (!here() || !speed || speed.error || !speed.proxy) return denied(UNKNOWN);
                if (motion) return denied(STOP);
                await diag.init();
                if (!here() || diag.error || !diag.p) return denied(UNKNOWN);
                const ready=()=>speed.available===true && diag.available===true;
                for (let i=0; i<20 && here() && !ready(); i++) await pause(50);
                const start=now();
                const fresh=()=>here() && ready() && !motion && now()-start>=0 && now()-start<=1800;
                if (!fresh()) return denied(UNKNOWN);
                const stopped=async()=>zero(await speed.proxy.getValue('statusCarSpeed2',650));
                if (!await stopped() || !fresh()) return denied(STOP);
                // EGS requested and actual range must both be Park; corroborate
                // Vehicle2 with the engine controller's road speed. Require
                // exact ECU, positive response, echoed DID and both zero bytes.
                for (const [ecu,hi,lo] of [[0x18,0xDA,0x2E],[0x12,0x47,0x3A]]) {
                    if (!fresh()) return denied(UNKNOWN);
                    const did=[hi,lo];
                    const r=await diag.physical(ecu,0x22,did,900,replyTo(0x22,did),READ);
                    if (!fresh() || !r || r.length!==5 || r[0]!==0x62 || r[1]!==hi || r[2]!==lo)
                        return denied(UNKNOWN);
                    if (r[3]!==0 || r[4]!==0) return denied(STOP);
                }
                if (!await stopped() || !fresh()) return denied(STOP);
                const completed=now();
                // Never reuse an earlier press, authorize a delayed task, or
                // carry the result over a loss of focus.
                const valid=()=>{
                    const t=now();
                    return here() && !motion && t>=completed && t-completed<=300 &&
                        t-start<=1800 && t-opened<=4500;
                };
                return valid()?{ok:true,message:'Park confirmed.',valid}:denied(UNKNOWN);
            } finally {
                for (const p of [speed,diag.p]) if (p && p.shutdown)
                    Promise.resolve().then(()=>p.shutdown()).catch(()=>{});
            }
        }
        try {
            return await Promise.race([verify(),new Promise(resolve=>{
                timer=setTimeout(()=>{ cancelled=true; resolve(denied(UNKNOWN)); },4500);
            })]);
        } catch (_) {
            return denied(UNKNOWN);
        } finally {
            clearTimeout(timer);
            busy=false;
        }
    };
}
module.exports={create};
