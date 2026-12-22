'use strict';

// Use BMW's user settings, never ECU coding or diagnostic output controls.
const path = require('path'), fs = require('fs');
const KOMBI = 'de.bmw.infotainment.KombiIF';
const COMFORT = 'de.bmw.infotainment.misc.ComfortFunctionIuK';
const AMBIENT = 'de.bmw.body.interiorillumination.AmbientLight';
const LAMP = 'de.bmw.body.interiorillumination.flexlight.FlexLight';
const MONITOR = 'de.bmw.infotainment.lifecycle.monitor.Monitor';
const RSE = 'de.bmw.infotainment.rsedisplaycontrol.RSEDisplayControl';
const seats = ['DRIVER','PASSENGER','DRIVER_2ND_TIER','PASSENGER_2ND_TIER'];
const offsets = Array.from({length:21}, (_,i)=>i-10);
const suffix = n => n < 0 ? 'MINUS_' + (-n) : n > 0 ? 'PLUS_' + n : '0';
const oldSuffix = n => n < 0 ? '_MINUS_' + (-n) : String(n);
function level(value, spelling) {
    const found = offsets.find(n => value === n + 11 || value === 'HELLIGKEITSSTUFE_' + spelling(n));
    return found == null ? null : found;
}
function hudOffset(v) {
    if (!v || ![2,'HUD_ANZEIGEBEREIT'].includes(v.statusBacklightHUD3)) return null;
    // The D83-era status enum and setter spell the same level differently.
    return level(v.statusBrightnessOffsetHUD3,oldSuffix);
}
function hudRequest(n) {
    if (!offsets.includes(n)) throw Error('Invalid brightness offset');
    return {
        brightnessOffsetHUD3:'HELLIGKEITSSTUFE_' + suffix(n),
        standscreenHUD:'KEINE_AENDERUNG', heightAdjustmentHUD3:'KEINE_AENDERUNG',
        operationSelectionRadiobuttonHUD:'KEINE_AENDERUNG', rotationAdjustmentHUD:'KEINE_AENDERUNG',
        operationSelectionDisplayHUD3:0x7fffffff, // ConfigHUDSelection2Wrapper default
        operationSportDisplayHUD:'KEINE_AENDERUNG', operationAdditionalDisplayHUD:'KEINE_AENDERUNG'
    };
}
// Paired KombiIF status and operation wrappers use the same integer defaults.
// The masks have no named no-change value. Never replay a live selection as
// an operation, or send a default over a different/unknown current mask.
const content32 = 0x7fffffff, content16 = 0xffff;
function clusterRequest(n) {
    if (!offsets.includes(n)) throw Error('Invalid brightness offset');
    return {
        operationActivationInstrumentPackContent2:content32,
        operationActivationPreselectInstrumentPack2:'KEINE_AENDERUNG',
        operationNavigationDisplayType:'KEINE_AENDERUNG',
        brightnessOffsetInstrumentPack2:'HELLIGKEITSSTUFE_' + suffix(n),
        operationEntertainmentSTGDisplay:'KEINE_AENDERUNG',
        operationDZMorPowermeterDisplay:'KEINE_AENDERUNG'
    };
}
function legacyClusterRequest(n) {
    if (!offsets.includes(n)) throw Error('Invalid brightness offset');
    return {
        operationActivationInstrumentPackBC:content32,
        operationActivationInstrumentPackContent:content16,
        operationActivationPreselectInstrumentPack:'KEINE_AENDERUNG',
        brightnessOffsetInstrumentPack:'HELLIGKEITSSTUFE_' + oldSuffix(n)
    };
}
const menuNames=['AMBIENTEBELEUCHTUNG_AUS',
    ...Array.from({length:12},(_,i)=>'FARBAUSWAHL_'+(i+1)), 'INDIVIDUALMODUS', 'KOPPLUNG_AN_FES'];
function menuSlot(raw) {
    const value=raw && raw.statusMenuAmbientePanoramicRoofInteriorLighting;
    const n=Number.isInteger(value) ? value : menuNames.indexOf(value);
    return n>=0 && n<menuNames.length ? n : null;
}
function ambientMode(raw) {
    return flag(raw && raw.statusModeAmbientePanoramicRoofInteriorLighting,'EIN','AUS');
}
// Ambient Config selects a menu entry while leaving mode, hue and all
// brightness fields untouched. Mode-only firmware uses the older on/off bit.
function ambientRequest(value) {
    const menu=typeof value!=='boolean';
    if (menu && (!Number.isInteger(value) || !menuNames[value])) throw Error('Invalid ambient menu');
    return {
        controlDynamicInteriorLighting:'SIGNAL_UNBEFUELLT',
        controlDynamicAmbienteInteriorLighting:'SIGNAL_UNBEFUELLT',
        controlBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting:255,
        controlHueInteriorLighting:4095,
        controlHueValueLayer1IndividualGroup:255,
        controlHueValueLayer2IndividualGroup:255,
        controlHueValueLayer3IndividualGroup:255,
        controlMenuAmbientePanoramicRoofInteriorLighting:menu ? menuNames[value] : 'SIGNAL_UNBEFUELLT',
        controlModeAmbientePanoramicRoofInteriorLighting:menu ? 'SIGNAL_UNBEFUELLT' : value ? 'EIN' : 'AUS'
    };
}
const flag = (v, on, off) => v===on || v===1 ? true : v===off || v===0 ? false : null;
const sleep = n=>new Promise(resolve=>setTimeout(resolve,n));

function bounded(task,ms) {
    return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Timeout')),ms);
        Promise.resolve(task).then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});
    });
}
function providers(signals,wait,log) {
    const proxies = new Map(), fields = {}, channels=new Map();
    // One availability subscription per provider. Keep status events as
    // well as getters: a few firmwares notify while the getter times out.
    async function proxy(iface,id,allowed) {
        const key = iface + '#' + id;
        if (!proxies.has(key)) {
            const opened = signals.proxy(iface,id).catch(async e=>{
                if (!allowed()) throw e;
                await wait(180);
                if (!allowed()) throw e;
                return signals.proxy(iface,id);
            }).then(async p=>{
                const state={p,epoch:0};
                let offered;
                state.ready=()=>p.isAvailable ? p.isAvailable() : offered!==false;
                if (signals.onAvailable) {
                    try {
                        await bounded(signals.onAvailable(p,on=>{
                            if (!on) state.epoch++;
                            offered=on;
                        }),800);
                    } catch (_) { /* p.isAvailable() is sufficient on older units. */ }
                }
                for (let i=0; allowed() && !state.ready() && i<10; i++) await wait(160);
                return state;
            });
            proxies.set(key,opened);
        }
        const state=await bounded(proxies.get(key),3600);
        if (!state.ready()) throw Error('Not offered');
        return state;
    }
    async function channel(iface,id,name,allowed) {
        const key=iface+'#'+id+'.'+name;
        if (!channels.has(key)) channels.set(key,proxy(iface,id,allowed).then(async state=>{
            const {p}=state;
            let last,version=0,inflight;
            if (allowed() && signals.on && iface!==MONITOR) {
                try {
                    await bounded(signals.on(p,name,value=>{
                        last={value,epoch:state.epoch};
                        version++;
                    }),900);
                } catch (_) { log(name+' using getter only'); }
            }
            return {
                p,version:()=>version,ready:state.ready,latest:()=>last && last.value,
                async read(after) {
                    if (!state.ready()) throw Error('Not offered');
                    const fresh=()=>version>after && last && last.epoch===state.epoch;
                    if (fresh()) return last.value;
                    const epoch=state.epoch;
                    // Four lamps share the same list. Do not send four concurrent reads.
                    if (!inflight) inflight=bounded(p.getValue(name,1800),2000)
                        .then(v=>{inflight=null;return v;},e=>{inflight=null;throw e;});
                    let raw;
                    try { raw=await inflight; }
                    catch (e) { if (!fresh()) throw e; }
                    if (fresh()) return last.value;
                    if (epoch!==state.epoch || !state.ready()) throw Error('Provider changed');
                    return raw;
                }
            };
        }));
        return channels.get(key);
    }
    function field(key,iface,name,decode,target,encode,property=name,id='1') {
        fields[key] = {
            target, get:allowed=>channel(iface,id,name,allowed), decode,
            write:(p,v)=>signals.set(p,property,encode(v),2000)
        };
    }
    field('hud', KOMBI, 'statusHUDSelection', hudOffset,-10,hudRequest,'hudSelection');
    field('cluster',KOMBI,'statusConfigurationKombi5',
        v=>level(v && v.statusBrightnessOffsetInstrumentPack2,suffix),-10,clusterRequest,'operationConfigKombi');
    fields.cluster.maskOK = v=>v.statusActivationInstrumentPackContent2===content32;
    field('legacyCluster',KOMBI,'statusKombiSelection',
        v=>level(v && v.statusBrightnessOffsetInstrumentPack,oldSuffix),-10,legacyClusterRequest,'kombiSelection');
    fields.legacyCluster.maskOK = v=>v.statusActivationInstrumentPackBC===content32 &&
        v.statusActivationInstrumentPackContent===content16;
    field('ambient',COMFORT,'statusAmbientLightInteriorColour',ambientMode,false,ambientRequest,'ambientLightInteriorColour');
    field('menu',COMFORT,'statusAmbientLightInteriorColour',menuSlot,0,ambientRequest,'ambientLightInteriorColour');
    field('direct', AMBIENT,'ambientLightActive',v=>typeof v==='boolean'?v:null,false,v=>v);
    for (const id of ['FondL','FondR']) {
        field(id,MONITOR,'userMonitorControl',v=>flag(v,'DISPLAY_ON','DISPLAY_OFF'),false,
            on=>on?'DISPLAY_ON':'DISPLAY_OFF','userMonitorControl',id);
        // Only blank a monitor actually showing a picture. No power or session changes.
        fields[id].visible = async p=>[2,'MONITOR_READY'].includes(await p.getValue('statusMonitorReady',650))
            && [2,'PICTURE_IS_VISIBLE'].includes(await p.getValue('statusPicture',650));
    }
    field('rse',RSE,'displayState',v=>flag(v,'ON','OFF'),false,on=>on?'ON':'OFF','displayState','3');
    fields.rse.visible=async p=>[1,'AVAILABLE'].includes(await p.getValue('normalModeReady',650));
    seats.forEach((position,i)=>{
        fields[position]={
            target:false, get:allowed=>channel(LAMP,'1','coneStatusList',allowed),
            decode:list=>{
                const c=Array.isArray(list) && list.find(l=>l && (l.position===position || l.position===i+1));
                // Never alter courtesy mode or substitute a roof light.
                return c ? flag(c.activeFunction,'READING_LIGHT','OFF') : null;
            },
            write:(p,enable)=>signals.call(p,'setReadingLight',{position,enable},2000)
        };
    });
    function close() {
        for (const task of proxies.values()) task.then(({p})=>p.shutdown && p.shutdown()).catch(()=>{});
        channels.clear();
        proxies.clear();
    }
    return {fields,close};
}

// Only store the known controls' previous values, never a service name or
// request body. Interrupted exits offer an explicit Restore on the next visit.
function journal(dir) {
    const file=path.join(dir,'night-return.json');
    return {
        load() {
            try { return JSON.parse(fs.readFileSync(file,'utf8')); }
            catch (e) { if(e.code==='ENOENT') return {}; throw e; }
        },
        save(values) {
            fs.writeFileSync(file+'.tmp',JSON.stringify(values),{mode:0o600});
            fs.renameSync(file+'.tmp',file);
        }
    };
}
function create(ctx, options={}) {
    const store=options.store || journal(ctx.dataDir), wait=options.wait || sleep;
    const log=s=>ctx.log && ctx.log.warn('Night Panel: '+s);
    const {fields,close}=providers(ctx.signals,wait,log);
    const saved={};
    const names={hud:'HUD',cluster:'Cluster',ambient:'Ambient',reading:'Reading lights',rear:'Rear display'};
    const group=k=>seats.includes(k) ? 'reading' : ['FondL','FondR','rse'].includes(k) ? 'rear' :
        k==='legacyCluster' ? 'cluster' : ['menu','direct'].includes(k) ? 'ambient' : k;
    const confirmed=new Set();
    const applied=()=>Object.keys(names).filter(k=>confirmed.has(k));
    const report=()=>applied().map(k=>names[k]);
    let skipped=false,results={};
    function note(k,text) {
        const key=group(k);
        // Prefer actionable failures to an already-off sibling on shared rows.
        if (!confirmed.has(key) && (!results[key] || ['No signal','Unavailable','Already off'].includes(results[key])))
            results[key]=text;
    }
    let valid=true;
    try {
        const values=store.load();
        if (offsets.includes(values.cluster) && offsets.includes(values.legacyCluster)) throw Error('Ambiguous cluster backup');
        if (values.menu!==undefined) {
            if (!Number.isInteger(values.menu) || values.menu<1 || values.menu>14 ||
                values.ambient===true || values.direct===true) throw Error('Invalid menu backup');
            saved.menu=values.menu;
        }
        for(const k of Object.keys(fields)) if (k!=='menu' && (fields[k].target===-10 ?
            (offsets.includes(values[k]) && values[k]!==-10) : values[k]===true)) saved[k]=values[k];
    } catch (_) { valid=false;log('restore file unreadable'); }
    const pending=()=>Object.keys(saved).length>0;
    function remember(k,v) {
        const next=Object.assign({},saved);
        if (v==null) delete next[k]; else next[k]=v;
        store.save(next);
        if (v==null) delete saved[k]; else saved[k]=v;
    }

    // Sample fresh statuses only. A timeout is not an off/zero value; retry
    // reads, never writes. Notifications received during the setter count.
    async function sample(channel,accept,allowed,after=0,delays=[0,220]) {
        for (const delay of delays) {
            if (!allowed()) break;
            if (delay) await wait(delay);
            if (!allowed()) break;
            try {
                const raw=await channel.read(after);
                if (allowed() && accept(raw)) return raw;
            } catch (_) { /* a notification or the next getter may still answer */ }
            after=channel.version();
        }
        return null;
    }

    // Return true for a recognised value, even if the request was refused.
    // Alternate APIs must never override a known off state or an interlock.
    async function apply(k, undo, allowed) {
        let f=fields[k];
        let known=false;
        try {
            const channel=await f.get(allowed);
            const raw=await sample(channel,v=>f.decode(v)!=null ||
                (!undo && k==='ambient' && menuSlot(v)!=null),allowed);
            if (!allowed()) { note(k,'Cancelled'); return true; }
            if (raw==null) { note(k,'No signal'); return false; }
            // Some variants retain the last colour even while switched off.
            // Never undo a driver's off state. Use the actual slot when known.
            if (!undo && k==='ambient' && ambientMode(raw)!==false && menuSlot(raw)!=null) {
                k='menu'; f=fields[k];
            }
            const now=f.decode(raw);
            known=true;
            const wanted=undo ? saved[k] : f.target;
            if (undo && now!==f.target) {
                // Already restored, or a person changed this setting since activation.
                remember(k,null);
                return true;
            }
            if (now===wanted) { note(k,wanted===-10 ? 'At minimum' : 'Already off'); return true; }
            if (!undo && f.visible && !await f.visible(channel.p)) { note(k,'Unavailable'); return true; }
            if (!allowed()) { note(k,'Cancelled'); return true; }
            if (f.maskOK && !f.maskOK(raw)) {
                skipped=true;
                note(k,'Layout protected');
                log(k+' brightness skipped: display selection mask not neutral');
                return true;
            }
            if (!undo) {
                try { remember(k,now); }
                catch (_) { note(k,'Save failed'); log(k+' backup failed'); return true; }
            }
            // The kit serializes native calls. Check again at dispatch in
            // case Wake or a newer user choice arrived while this was queued.
            const p=channel.p;
            let version=channel.version(),queued=true,dispatched=false;
            const guarded = method=>(...args)=>{
                const latest=channel.latest();
                if (!queued || !allowed() || !channel.ready() || (channel.version()!==version &&
                    (f.decode(latest)!==now || (f.maskOK && !f.maskOK(latest)) ||
                    (k==='menu' && !undo && ambientMode(latest)===false))))
                    throw Error('Request superseded');
                version=channel.version();
                dispatched=true;
                return p[method](...args);
            };
            const target=p.setValue || p.callMethod ?
                {setValue:guarded('setValue'),callMethod:guarded('callMethod')} : p;
            try { await bounded(f.write(target,wanted),4500); }
            catch (e) { log(k+' request unconfirmed: '+e.message); }
            queued=false;
            if (target!==p && !dispatched) {
                if (!undo) remember(k,null);
                note(k,'Cancelled');
                return true;
            }
            const seen=await sample(channel,v=>f.decode(v)===wanted,allowed,version,[140,350]);
            if (!allowed()) { note(k,'Cancelled'); return true; }
            if (seen!==null) {
                if (undo) remember(k,null);
                else {
                    confirmed.add(group(k));
                    results[group(k)]=wanted===-10 ? 'Minimum' : 'Off';
                }
                return true;
            }
            note(k,'No readback');
            log(k+' readback pending');
        } catch (e) { note(k,'No signal'); log(k+' unavailable: '+e.message); }
        return known;
    }

    async function start(allowed=()=>true,customScene=false) {
        if (!valid || pending() || !allowed()) return false;
        confirmed.clear();
        results={};
        skipped=false;
        try {
            await Promise.all([
                apply('hud',false,allowed),
                (async()=>{
                    if (!await apply('cluster',false,allowed) && allowed())
                        await apply('legacyCluster',false,allowed);
                })(),
                (async()=>{
                    if (customScene) return;
                    if (!await apply('ambient',false,allowed) && allowed())
                        await apply('direct',false,allowed);
                })(),
                (async()=>{
                    const seen=await Promise.all(['FondL','FondR'].map(k=>apply(k,false,allowed)));
                    if (!seen.some(Boolean) && allowed()) await apply('rse',false,allowed);
                })(),
                ...seats.map(k=>apply(k,false,allowed))
            ]);
            return true;
        } finally { close(); }
    }
    async function restore() {
        try {
            await Promise.all(Object.keys(saved).map(k=>apply(k,true,()=>true)));
            return valid && !pending();
        } finally { close(); }
    }
    return {start,restore,pending,report,applied,status:()=>Object.assign({},results),
        clusterSkipped:()=>skipped,valid:()=>valid};
}
module.exports={create};
