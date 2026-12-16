'use strict';

const {bodyStatus}=require('./power-cabin');

// BMW G12: D83BX7C0 BZEDIAG_STARTFAEHIGKEITSGRENZE and BDC_G11
// NACHLAUFZEIT_KLEMME_30B. These two limits are independent.
const READ = {maxRetries:0, callTimeoutMs:850, pendingTimeoutMs:900, hardTimeoutMs:1000};
const POLL = 5000, STALE = 12500, WINDOW = 60000, WARMUP = 15000;
const word = (u,i) => (u[i]<<8) | u[i+1];

async function field(diag, ecu, did, size) {
    const id = [did >> 8,did & 255];
    const matches = u => u && u[0]===0x62 && u[1]===id[0] && u[2]===id[1];
    const u = await diag.physical(ecu,0x22,id,750,
        x => matches(x) || (x && x[0]===0x7f && x[1]===0x22), READ);
    return matches(u) && [].concat(size).includes(u.length-3) && u.every(b => Number.isInteger(b) && b>=0 && b<=255) ? u.slice(3) : null;
}

function reserveAh(data) {
    if (!data || data[7]!==1) return null;
    // Signed hundredths of an Ah above BMW's upper start limit, not the
    // recharge threshold at byte 0 or the lower starting limit at byte 4.
    const raw = word(data,2);
    if (raw===65535 || raw===32767 || raw===32768) return null;
    const ah = (raw>=32768 ? raw-65536 : raw)/100;
    return Math.abs(ah)<=150 ? ah : null;
}

// Integrate over elapsed time, not sample count: reads can take longer when
// the gateway is busy. Drop the whole trend on a gap or a change of direction.
function rateWindow() {
    let points = [];
    return (at, amps, margin) => {
        const last = points[points.length-1];
        const flow = n => !Number.isFinite(n) ? null : n>=0.1 ? 1 : n<=-0.1 ? -1 : 0;
        const direction = flow(amps);
        if (!last || !direction || direction!==flow(last.amps) || at<=last.at || at-last.at>STALE) points=[];
        if (direction) points.push({at,amps});
        while (points.length>1 && points[1].at<=at-WINDOW) points.shift();
        let sum=0, span=0;
        for (let i=1;i<points.length;i++) {
            const a=points[i-1], b=points[i], start=Math.max(a.at,at-WINDOW);
            const first=a.amps+(b.amps-a.amps)*(start-a.at)/(b.at-a.at);
            sum+=(first+b.amps)*(b.at-start)/2;
            span+=b.at-start;
        }
        const avg = span>=WARMUP && points.length>=4 ? sum/span : null;
        const minutes = direction!==1 || !Number.isFinite(margin) ? null :
            margin<=0 ? 0 : avg!==null ? 60*margin/avg : null;
        return {avg,minutes,span,direction};
    };
}

// ES2 counts whole amp-hours. Each counter's difference is uncertain by
// up to 1 Ah. Only show a session average if even the bounds agree on sign.
function counters() {
    let first=null, previous=null;
    return (at,aux)=>{
        const {chargeAh:into,dischargeAh:out}=aux;
        if (aux.type!=='BUM' || !Number.isInteger(into) || !Number.isInteger(out)) {
            first=previous=null;
            return null;
        }
        const point={at,into,out};
        if (!previous || at<=previous.at || at-previous.at>STALE ||
            into<previous.into || out<previous.out || into-previous.into>1 || out-previous.out>1) first=point;
        previous=point;
        const change=(into-first.into)-(out-first.out);
        const hours=(at-first.at)/3600000;
        if (hours<0.25 || Math.abs(change)<=2) return null;
        return {charging:change>0, minutes:Math.floor(60*hours),
            low:Math.floor((Math.abs(change)-2)/hours), high:Math.ceil((Math.abs(change)+2)/hours)};
    };
}

function powerWarning(v) {
    if (!v) return null;
    const c=v.controlParkConsumer, e=v.statusEnergyPowerMangement;
    if (c===2 || c==='STANDVERBRAUCHER_MUESSEN_SICH_ABSCHALTEN' ||
        e===1 || e==='ABSCHALTEN_DER__KL_30_F' || e===2 || e==='KEINE_STANDVERBRAUCHER__ZULAESSIG')
        return 'BMW: switch off loads';
    if (c===1 || c==='VORANKUENDIGUNG_ABSCHALTUNG_STANDVERBRAUCHER') return 'BMW: cut-off pending';
    return null;
}

// Triggered by the visible screen's tick only; no background timer, wakeup,
// session change or diagnostic write. A pending read is never overlapped.
function createMonitor(opts) {
    const {diag, visible, redraw, readBatteries, readAux, readCabin, readPark} = opts;
    const clock=opts.clock || Date.now;
    let trend=counters(), rate=rateWindow(), generation=0, busy=false, sample=null, reason='', due=0, lastAge=-1;
    function reset() {
        generation++;
        sample=null;
        reason='';
        due=0;
        lastAge=-1;
        rate=rateWindow(); trend=counters();
    }
    function state() {
        const elapsed=sample ? clock()-sample.at : 0;
        return {sample:elapsed>=0 && elapsed<STALE ? sample : null,
            age:Math.floor(elapsed/1000),reason,busy};
    }
    async function poll() {
        if (!visible()) return;
        const now=clock();
        if (sample && (now<sample.at || now-sample.at>=STALE)) {
            sample=null; rate=rateWindow(); trend=counters(); redraw();
        }
        const age=state().age;
        if (age!==lastAge) {lastAge=age; redraw();}
        if (busy || reason || (due>now && due-now<=POLL)) return;
        const ticket=generation;
        const current=()=>ticket===generation && visible();
        const active=()=>current() && clock()>=now && clock()-now<9000;
        // Bound this entire series as well as each request. The transport in
        // power-page also rejects requests if the page closes during init.
        const reader={
            async physical(ecu,service,...rest) {
                if (service!==0x22 || !active()) throw Error('Read cancelled');
                return diag.physical(ecu,service,...rest);
            }
        };
        busy=true;
        due=now+POLL;
        redraw();
        try {
            const warning=powerWarning(await readPark());
            if (!current()) return;
            if (warning) {sample=null;reason=warning;return;}
            if (!active()) throw Error('Expired');
            const readings=await readBatteries(reader,active);
            if (!active()) throw Error('Expired');
            const {main,aux:rail}=readings;
            if (main.volts===null && main.soc===null && rail.volts===null) throw Error('No response');
            const at=clock();
            const runOn=await field(reader,0x40,0xdb2e,2);
            const seconds=runOn ? word(runOn,0) : null;
            if (seconds===0) {
                if (current()) {sample=null;reason='Accessory power is off';}
                return;
            }
            const margin=reserveAh(await field(reader,0x12,0x40b6,9));
            // DDE 40B5: the overall signed SOH and its quality are bytes
            // 19 and 20, not the capacity-specific ageing factor at byte 0.
            const health=await field(reader,0x12,0x40b5,22);
            main.soh=health && health[19]<=100 && health[20]<=100 ? health[19] : null;
            const aux=await readAux(reader,active);
            // Keep TASU requests serial. Cabin getters run independently on
            // SOME/IP; one missing body field cannot discard battery data.
            const cabinRead=readCabin(active);
            async function optional(did,size) {
                if (!active() || clock()-now>=7650) return null;
                try { return await field(reader,0x40,did,size); } catch (_) { return null; }
            }
            const wheel=await optional(0xd074,5);
            const lights=await optional(0xd542,[19,32]);
            const cabin=Object.assign({},await cabinRead,bodyStatus(wheel,lights));
            if (!active()) throw Error('Expired');
            sample={at,main,rail,aux,trend:trend(at,aux),margin,seconds:seconds>=65534 ? null : seconds,
                rate:rate(at,main.amps,margin),cabin};
        } catch (_) {
            if (current()) {sample=null;reason='Readings unavailable';}
        } finally {
            busy=false;
            if (current()) {
                // Leave breathing room even after a slow sample.
                due=Math.max(due,clock()+1000);
            }
            redraw();
        }
    }
    return {poll,reset,state};
}

module.exports={createMonitor};
