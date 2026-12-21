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

// Log codes and timing only, never raw replies or vehicle identifiers.
function classify(err) {
    const msg=String(err && err.message || err);
    if (/busy|temporarily.not.accepted/i.test(msg)) return 'busy';
    if (/timeout|timed out/i.test(msg)) return 'timeout';
    if (/unavailable|not available/i.test(msg)) return 'service unavailable';
    if (/refused/i.test(msg)) return 'refused';
    if (msg==='Expired' || msg==='No response') return msg;
    return 'read error';
}

const RETRY_MS=[5000,10000,20000,30000];
const HISTORY_MS=30000;
function retryLabel(issues) {
    if (issues.some(s=>/busy|NRC 0x21/.test(s))) return 'Vehicle diagnostics busy';
    if (issues.some(s=>/timeout|Expired/.test(s))) return 'Reading timed out';
    if (issues.some(s=>/service unavailable/.test(s))) return 'Diagnostics unavailable';
    return 'No battery reading';
}

// Only the visible screen's tick can start a read. No timer can wake the car.
function createMonitor(opts) {
    const {diag, visible, redraw, readBatteries, readAux, readCabin, readPark, log} = opts;
    const clock=opts.clock || Date.now;
    let trend=counters(), rate=rateWindow(), generation=0, busy=false, sample=null, reason='', due=0;
    let failures=0, lastDisplay='', lastEvent='', lastIssue='';
    function report(event,detail,warning) {
        if (event===lastEvent) return;
        lastEvent=event;
        if (log) log[warning?'warn':'info']('Battery monitor: '+event+detail);
    }
    function clearReadings() {
        sample=null;
        rate=rateWindow(); trend=counters();
    }
    let sent=null, sharing=null;
    function share(now,force) {
        if (!opts.publish || (!force && sent!==null && now>=sent && now-sent<1000)) return;
        sent=now;
        const ok=opts.publish(state(),now);
        if (log && sharing!==ok) log.info('Battery monitor: cluster sharing '+(ok?'active':'unavailable'));
        sharing=ok;
    }
    function reset() {
        if (sent!==null) opts.publish(null,clock());
        sent=sharing=null;
        generation++;
        clearReadings();
        reason=lastDisplay=lastEvent=lastIssue='';
        due=failures=0;
    }
    function state() {
        const now=clock(), elapsed=sample ? now-sample.at : 0;
        // A missed poll is not a new sample. Keep the whole prior snapshot
        // together briefly; never update its timestamp or mix individual fields.
        const recent=sample && elapsed>=0 && elapsed<HISTORY_MS;
        return {sample:recent ? sample : null,
            historical:!!recent && (failures>0 || elapsed>=STALE),
            issue:failures ? lastIssue : '',
            age:recent ? Math.floor(elapsed/1000) : 0,reason,busy,
            retry:failures ? Math.max(0,Math.ceil((due-now)/1000)) : 0};
    }
    function stop(why) {
        clearReadings();
        failures=0;
        reason=why;
        report('stopped: '+why,'',true);
    }
    async function poll() {
        if (!visible()) return;
        const now=clock();
        if (sample && (now<sample.at || now-sample.at>=HISTORY_MS)) clearReadings();
        share(now,false);
        const {age,retry,historical}=state(), display=age+':'+retry+':'+historical;
        if (display!==lastDisplay) {lastDisplay=display; redraw();}
        if (busy || reason || (due>now && due-now<=RETRY_MS[RETRY_MS.length-1])) return;
        const ticket=generation;
        const current=()=>ticket===generation && visible();
        const active=()=>current() && clock()>=now && clock()-now<9000;
        const issues=[];
        let stage='park status', blocked=false;
        // Capture failures here: the battery decoders deliberately return
        // partial records on transport errors. Don't send more after a refusal.
        const reader={
            async physical(ecu,service,data,...rest) {
                if (service!==0x22 || !active()) throw Error('Read cancelled');
                if (blocked) return null;
                stage=ecu.toString(16)+':'+word(data,0).toString(16);
                try {
                    const reply=await diag.physical(ecu,service,data,...rest);
                    if (!reply) issues.push(stage+' timeout');
                    else if (reply[0]===0x7f) issues.push(stage+' NRC 0x'+Number(reply[2]).toString(16));
                    return reply;
                } catch (e) {
                    issues.push(stage+' '+classify(e));
                    blocked=true;
                    return null;
                }
            }
        };
        busy=true;
        due=now+POLL;
        redraw();
        try {
            const warning=powerWarning(await readPark());
            if (!current()) return;
            if (warning) return stop(warning);
            if (!active()) throw Error('Expired');
            stage='battery';
            const readings=await readBatteries(reader,active);
            if (!active()) throw Error('Expired');
            const {main,aux:rail}=readings;
            if (main.volts===null && main.soc===null && rail.volts===null) throw Error('No response');
            const at=clock();
            const runOn=await field(reader,0x40,0xdb2e,2);
            const seconds=runOn ? word(runOn,0) : null;
            if (seconds===0) {
                if (current()) stop('Accessory power is off');
                return;
            }
            // Once the batteries have replied, late optional fields must not
            // turn that valid sample into a transport failure. Keep reads serial.
            const room=()=>active() && clock()-now<7650;
            const margin=room() ? reserveAh(await field(reader,0x12,0x40b6,9)) : null;
            // DDE 40B5: the overall signed SOH and its quality are bytes
            // 19 and 20, not the capacity-specific ageing factor at byte 0.
            const health=room() ? await field(reader,0x12,0x40b5,22) : null;
            main.soh=health && health[19]<=100 && health[20]<=100 ? health[19] : null;
            let aux={};
            if (room()) {
                try { aux=await readAux(reader,room); }
                catch (e) { issues.push('aux '+classify(e)); }
            }
            // Keep TASU requests serial. Cabin getters run independently on
            // SOME/IP; one missing body field cannot discard battery data.
            const cabinRead=room() ? Promise.resolve().then(()=>readCabin(active)).catch(e=>{
                issues.push('cabin '+classify(e));
                return {};
            }) : {};
            async function optional(did,size) {
                if (!room()) return null;
                try { return await field(reader,0x40,did,size); } catch (_) { return null; }
            }
            const wheel=await optional(0xd074,5);
            const lights=await optional(0xd542,[19,32]);
            const cabin=Object.assign({},await cabinRead,bodyStatus(wheel,lights));
            if (!current()) return;
            if (clock()<at || clock()-at>=STALE) throw Error('Expired');
            if (!active()) issues.push('optional time limit');
            sample={at,main,rail,aux,trend:trend(at,aux),margin,seconds:seconds>=65534 ? null : seconds,
                rate:rate(at,main.amps,margin),cabin};
            const detail=' ('+(clock()-now)+' ms)';
            if (failures) report('recovered after '+failures+' failed sample(s)',detail,false);
            failures=0;
            report(issues.length?'partial: '+issues.join(', '):'reading',detail,issues.length>0);
        } catch (e) {
            if (current()) {
                const cause=classify(e);
                if (!issues.length || cause!=='No response') issues.push(stage+' '+cause);
                lastIssue=retryLabel(issues);
                // One off-cycle poll after a transient miss avoids repeatedly
                // colliding with another five-second reader. No request in flight.
                const quick=failures===0 && state().sample &&
                    issues.some(s=>/busy|NRC 0x21|timeout|Expired/.test(s));
                const delay=quick ? 2000 : RETRY_MS[Math.min(failures,RETRY_MS.length-1)];
                failures++;
                due=clock()+delay;
                report('retry in '+delay/1000+' s: '+issues.join(', '),' ('+(clock()-now)+' ms)',true);
            }
        } finally {
            busy=false;
            if (current()) {
                due=Math.max(due,clock()+1000);
                share(clock(),true);
            }
            redraw();
        }
    }
    return {poll,reset,state};
}

module.exports={createMonitor};
