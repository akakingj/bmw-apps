'use strict';

// Simulate the independent BMW status and control channels, including the
// different HUD enums on the read and write sides. No transport is loaded.
const assert = require('assert');
const { create } = require('../apps/cluster_light_keeper/night-control');
const manifest = require('../apps/cluster_light_keeper/app.json').signals;
const mode = 'ModeAmbientePanoramicRoofInteriorLighting';
const menu = 'MenuAmbientePanoramicRoofInteriorLighting';
const colour = 'statusAmbientLightInteriorColour';
const bulb = 'DRIVER_2ND_TIER';
const clone = v => v == null ? v : JSON.parse(JSON.stringify(v));

function fixture() {
    const state = {
        statusHUDSelection: { statusBacklightHUD3:'HUD_ANZEIGEBEREIT', statusBrightnessOffsetHUD3:'HELLIGKEITSSTUFE_3' },
        statusAmbientLightInteriorColour: { ['status'+mode]:'EIN' },
        ambientLightActive: true,
        coneStatusList: [
            {position:bulb,activeFunction:'READING_LIGHT'},
            {position:'PASSENGER_2ND_TIER',activeFunction:'INTERIOR_LIGHT'}
        ],
        FondL: 'DISPLAY_ON', FondR: 'DISPLAY_OFF', displayState:'ON', normalModeReady:'AVAILABLE'
    };
    const f = {state, writes:[], invalid:[], reads:[], open:new Set(), saved:{}, missing:new Set(), ignore:new Set()};
    const store = {load:()=>clone(f.saved), save:v=>{ if (f.readOnly) throw Error('Read only'); f.saved = clone(v); }};
    const signals = {
        async proxy(iface, id) {
            const spec = manifest[iface];
            if (!spec || ![].concat(spec._instances).includes(id)) f.invalid.push([iface,id]);
            if (f.missing.has(iface.split('.').pop())) throw Error('Not installed');
            const listeners={};
            const p = {
                listeners,
                isAvailable:()=>!f.offline,
                setValue:(key,v)=>write(p,key,v),
                callMethod:(key,v)=>call(p,key,v),
                id, spec, async shutdown() { f.open.delete(p); },
                async getValue(key) {
                    if (!spec[key] || !spec[key].includes('r')) f.invalid.push(['read',key]);
                    f.reads.push(key);
                    if (f.beforeRead) f.beforeRead(key,p);
                    if (key === 'statusMonitorReady') return 'MONITOR_READY';
                    if (key === 'userMonitorControl') return state[id];
                    if (key === 'statusPicture') return state[id] === 'DISPLAY_ON' ? 'PICTURE_IS_VISIBLE' : 'PICTURE_IS_NOT_VISIBLE';
                    return clone(state[key]);
                }
            };
            f.open.add(p);
            return p;
        },
        async onAvailable(p,fn) { fn(p.isAvailable()); },
        async on(p,key,fn) {
            if (!p.spec[key] || !p.spec[key].includes('s')) f.invalid.push(['subscribe',key]);
            p.listeners[key]=fn;
        },
        async set(p,key,v) {
            if (f.beforeDispatch) f.beforeDispatch(key);
            return p.setValue(key,v);
        },
        async call(p,key,v) {return p.callMethod(key,v);}
    };
    async function write(p,key,v) {
            if (!p.spec[key] || !p.spec[key].includes('w')) f.invalid.push(['set',key]);
            f.writes.push({key,id:p.id,v:clone(v),saved:clone(f.saved)});
            if (f.ignore.has(key)) return;
            if (key === 'hudSelection') {
                const b = v.brightnessOffsetHUD3;
                state.statusHUDSelection.statusBrightnessOffsetHUD3 = b.replace('_PLUS_', '_').replace('_MINUS_', '__MINUS_');
            } else if (key === 'operationConfigKombi') {
                state.statusConfigurationKombi5.statusBrightnessOffsetInstrumentPack2 = v.brightnessOffsetInstrumentPack2;
            } else if (key === 'kombiSelection') {
                state.statusKombiSelection.statusBrightnessOffsetInstrumentPack = v.brightnessOffsetInstrumentPack;
            } else if (key === 'ambientLightInteriorColour') {
                for (const field of [mode,menu]) if (v['control'+field]!=='SIGNAL_UNBEFUELLT')
                    state[colour]['status'+field] = v['control'+field];
                if (f.notify && p.listeners[colour]) p.listeners[colour](clone(state[colour]));
            }
            else if (key === 'ambientLightActive' || key === 'displayState') state[key] = v;
            else if (key === 'userMonitorControl') state[p.id] = v;
            else f.invalid.push(key);
    }
    async function call(p,key,v) {
            if (key !== 'setReadingLight' || !p.spec._methods.includes(key)) f.invalid.push(['call',key]);
            f.writes.push({key,id:p.id,v:clone(v),saved:clone(f.saved)});
            const cone = state.coneStatusList.find(item=>item.position===v.position);
            if (!cone) f.invalid.push(v);
            else if (!f.ignore.has(key)) cone.activeFunction = v.enable ? 'READING_LIGHT' : 'OFF';
    }
    f.create = ()=>create({signals,log:{info(){},warn(){},error(){}}},{store,wait:async ms=>{if(f.wait) f.wait(ms);}});
    f.check = ()=>{assert.deepStrictEqual(f.invalid,[]); assert.strictEqual(f.open.size,0,'leaked proxy');};
    f.for = field => f.writes.filter(w=>w.key===field);
    return f;
}


async function roundTrip() {
    const f = fixture(), before = clone(f.state), night = f.create();
    assert(!night.pending());
    await night.start();
    assert(night.pending());
    assert.deepStrictEqual(f.saved,{hud:3,ambient:true,FondL:true,[bulb]:true});
    assert.deepStrictEqual(night.report(),['HUD','Ambient','Reading lights','Rear display']);
    assert.strictEqual(f.writes.length,4);
    // Each original value must be durable before its corresponding write.
    const hud = f.for('hudSelection')[0];
    assert.strictEqual(hud.saved.hud,3);
    assert.deepStrictEqual(hud.v,{
        brightnessOffsetHUD3:'HELLIGKEITSSTUFE_MINUS_10',
        standscreenHUD:'KEINE_AENDERUNG', heightAdjustmentHUD3:'KEINE_AENDERUNG',
        operationSelectionRadiobuttonHUD:'KEINE_AENDERUNG', rotationAdjustmentHUD:'KEINE_AENDERUNG',
        operationSelectionDisplayHUD3:0x7fffffff, operationSportDisplayHUD:'KEINE_AENDERUNG',
        operationAdditionalDisplayHUD:'KEINE_AENDERUNG'
    });
    const ambient = f.for('ambientLightInteriorColour')[0];
    assert.strictEqual(ambient.saved.ambient,true);
    assert.strictEqual(ambient.v['control'+mode],'AUS');
    assert.strictEqual(ambient.v.controlHueInteriorLighting,4095);
    assert.strictEqual(ambient.v.controlBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting,255);
    const rear = f.for('userMonitorControl')[0];
    assert.strictEqual(rear.saved.FondL,true);
    assert.deepStrictEqual([rear.id,rear.v],['FondL','DISPLAY_OFF']);
    const lamp = f.for('setReadingLight')[0];
    assert.strictEqual(lamp.saved[bulb],true);
    assert.deepStrictEqual(lamp.v,{position:bulb,enable:false});
    // Simulate process interruption. A new activation must not overwrite recovery.
    const restarted = f.create();
    assert(restarted.pending());
    assert.strictEqual(await restarted.start(),false);
    assert.strictEqual(f.writes.length,4);
    assert(await restarted.restore());
    assert.strictEqual(f.for('hudSelection')[1].v.brightnessOffsetHUD3,'HELLIGKEITSSTUFE_PLUS_3');
    assert.deepStrictEqual(f.state,before);
    assert.deepStrictEqual(f.saved,{});
    assert(!restarted.pending());
    assert(await restarted.restore());
    assert.strictEqual(f.writes.length,8);
    f.check();
}

async function manualAndUnconfirmed() {
    const f = fixture(), night = f.create();
    f.ignore.add('userMonitorControl');
    await night.start();
    assert.strictEqual(f.state.FondL,'DISPLAY_ON');
    assert(!night.report().includes('Rear display'),'do not claim a rejected change');
    assert.strictEqual(f.for('displayState').length,0,'a refused request must not use a fallback');
    f.state.statusHUDSelection.statusBrightnessOffsetHUD3 = 'HELLIGKEITSSTUFE_6';
    f.ignore.add('setReadingLight');
    assert.strictEqual(await night.restore(),false);
    assert.strictEqual(f.for('hudSelection').length,1,'must preserve manual brightness');
    assert.strictEqual(f.for('userMonitorControl').length,1,'screen is already on');
    assert.deepStrictEqual(f.saved,{[bulb]:true});
    f.ignore.clear();
    assert(await f.create().restore());
    assert.strictEqual(f.state.coneStatusList[0].activeFunction,'READING_LIGHT');
    assert.deepStrictEqual(f.saved,{});
    f.check();
}

async function alternatives() {
    const f = fixture(), night = f.create();
    f.missing.add('ComfortFunctionIuK');
    f.missing.add('Monitor');
    f.state.statusHUDSelection = {statusBacklightHUD3:2,statusBrightnessOffsetHUD3:4};
    await night.start();
    assert.strictEqual(f.state.ambientLightActive,false);
    assert.strictEqual(f.state.displayState,'OFF');
    assert.strictEqual(f.saved.hud,-7);
    assert(await night.restore());
    assert.strictEqual(f.for('hudSelection')[1].v.brightnessOffsetHUD3,'HELLIGKEITSSTUFE_MINUS_7');
    assert.strictEqual(f.state.ambientLightActive,true);
    assert.strictEqual(f.state.displayState,'ON');
    f.check();
}

function bothClusters() {
    const f = fixture();
    f.state.statusConfigurationKombi5 = {
        statusActivationInstrumentPackContent2:0x7fffffff,
        statusBrightnessOffsetInstrumentPack2:'HELLIGKEITSSTUFE_PLUS_5'
    };
    f.state.statusKombiSelection = {
        statusActivationInstrumentPackBC:0x7fffffff, statusActivationInstrumentPackContent:0xffff,
        statusBrightnessOffsetInstrumentPack:7
    };
    return f;
}

async function clusterBrightness() {
    const f = bothClusters(), night = f.create();
    await night.start();
    assert(!night.clusterSkipped());
    assert(night.report().includes('Cluster'));
    assert(night.report().includes('HUD'));
    assert.strictEqual(f.for('operationConfigKombi')[0].saved.cluster,5);
    assert.deepStrictEqual(f.for('operationConfigKombi')[0].v,{
        operationActivationInstrumentPackContent2:0x7fffffff,
        operationActivationPreselectInstrumentPack2:'KEINE_AENDERUNG',
        operationNavigationDisplayType:'KEINE_AENDERUNG',
        brightnessOffsetInstrumentPack2:'HELLIGKEITSSTUFE_MINUS_10',
        operationEntertainmentSTGDisplay:'KEINE_AENDERUNG',
        operationDZMorPowermeterDisplay:'KEINE_AENDERUNG'
    });
    assert(await f.create().restore());
    assert.strictEqual(f.for('operationConfigKombi')[1].v.brightnessOffsetInstrumentPack2,'HELLIGKEITSSTUFE_PLUS_5');
    assert.strictEqual(f.for('kombiSelection').length,0);
    assert.strictEqual(f.state.statusHUDSelection.statusBrightnessOffsetHUD3,'HELLIGKEITSSTUFE_3');
    f.check();

    const g = bothClusters(), legacy = g.create();
    g.state.statusConfigurationKombi5.statusBrightnessOffsetInstrumentPack2 = 'SIGNAL_UNBEFUELLT';
    g.state.statusHUDSelection.statusBacklightHUD3 = 'OFF';
    await legacy.start();
    assert.strictEqual(g.for('kombiSelection')[0].saved.legacyCluster,-4);
    assert.deepStrictEqual(g.for('kombiSelection')[0].v,{
        operationActivationInstrumentPackBC:0x7fffffff, operationActivationInstrumentPackContent:0xffff,
        operationActivationPreselectInstrumentPack:'KEINE_AENDERUNG',
        brightnessOffsetInstrumentPack:'HELLIGKEITSSTUFE__MINUS_10'
    });
    delete g.state.statusConfigurationKombi5;
    assert(await g.create().restore());
    assert.strictEqual(g.for('kombiSelection')[1].v.brightnessOffsetInstrumentPack,'HELLIGKEITSSTUFE__MINUS_4');
    assert.strictEqual(g.for('operationConfigKombi').length,0);
    assert.strictEqual(g.for('hudSelection').length,0);
    g.check();
}

async function clusterGuards() {
    for (const [service,mask] of [
        ['statusConfigurationKombi5','statusActivationInstrumentPackContent2'],
        ['statusKombiSelection','statusActivationInstrumentPackBC'],
        ['statusKombiSelection','statusActivationInstrumentPackContent']
    ]) {
        const f = bothClusters(), night = f.create();
        if (service==='statusKombiSelection') delete f.state.statusConfigurationKombi5;
        f.state[service][mask] = 0;
        await night.start();
        assert(night.clusterSkipped());
        assert.strictEqual(night.status().cluster,'Layout protected');
        assert(!night.report().includes('Cluster'));
        assert.strictEqual(f.for('operationConfigKombi').length+f.for('kombiSelection').length,0);
        assert(await night.restore());
        f.check();
    }
    const f = bothClusters(), night = f.create();
    f.ignore.add('operationConfigKombi');
    await night.start();
    assert(!night.report().includes('Cluster'));
    assert.strictEqual(f.for('kombiSelection').length,0,'do not retry a refused adjustment via legacy API');
    assert(await night.restore());
    f.ignore.clear();
    await night.start();
    const status = f.state.statusConfigurationKombi5;
    delete status.statusActivationInstrumentPackContent2;
    assert.strictEqual(await night.restore(),false);
    assert(night.clusterSkipped());
    assert.deepStrictEqual(f.saved,{cluster:5});
    status.statusBrightnessOffsetInstrumentPack2 = 'HELLIGKEITSSTUFE_0';
    assert(await night.restore(),'manual brightness takes priority even with a changed content mask');
    assert.strictEqual(f.for('operationConfigKombi').length,2);
    assert.deepStrictEqual(f.saved,{});
    f.check();
}

async function ambientSlots() {
    for (let slot=1;slot<=14;slot++) {
        const f=fixture(),night=f.create();
        const expected=slot===14 ? 'KOPPLUNG_AN_FES' : slot===13 ? 'INDIVIDUALMODUS' : 'FARBAUSWAHL_'+slot;
        const light=f.state[colour]={['status'+menu]:slot%2 ? slot : expected,
            ['status'+mode]:slot%3 ? 'SIGNAL_UNBEFUELLT' : 'EIN'};
        await night.start();
        const off=f.for('ambientLightInteriorColour')[0];
        assert.strictEqual(off.saved.menu,slot);
        assert.strictEqual(off.v['control'+mode],'SIGNAL_UNBEFUELLT');
        assert.strictEqual(light['status'+menu],'AMBIENTEBELEUCHTUNG_AUS');
        assert.strictEqual(night.status().ambient,'Off');
        assert(night.applied().includes('ambient'));
        assert(await f.create().restore());
        assert.strictEqual(light['status'+menu],expected);
        assert.strictEqual(f.for('ambientLightActive').length,0);
        f.check();
    }
    const f=fixture(),night=f.create();
    f.state[colour]={['status'+menu]:4,['status'+mode]:'AUS'};
    await night.start();
    assert.strictEqual(night.status().ambient,'Already off');
    assert(!night.applied().includes('ambient'));
    assert.strictEqual(f.for('ambientLightInteriorColour').length,0);
    assert(await night.restore());
    f.state[colour]={['status'+menu]:'FARBAUSWAHL_6'};
    await night.start();
    f.state[colour]['status'+menu]='FARBAUSWAHL_9';
    assert(await night.restore());
    assert.strictEqual(f.for('ambientLightInteriorColour').length,1,'user choice survives Wake');
    f.saved={menu:15};
    assert(!f.create().valid(),'never send an invalid saved menu');
    f.check();
}

async function delayedStatus() {
    const f=bothClusters(),night=f.create();
    f.offline=true;
    f.wait=ms=>{if(ms===160) f.offline=false;};
    f.notify=true;
    f.state[colour]={['status'+menu]:12};
    let attempts=0;
    f.beforeRead=(name,p)=>{
        if (name!==colour) return;
        if (++attempts>=2) p.listeners[name](clone(f.state[name]));
        throw Error('Getter timeout');
    };
    await night.start();
    assert.strictEqual(attempts,2,'a fresh setter notification confirms without another poll');
    assert.strictEqual(f.for('ambientLightInteriorColour').length,1);
    assert.deepStrictEqual(night.applied(),['hud','cluster','ambient','reading','rear']);
    assert.strictEqual(night.status().cluster,'Minimum');
    assert.strictEqual(night.status().ambient,'Off');
    f.notify=false;
    f.ignore.add('ambientLightInteriorColour');
    assert.strictEqual(await night.restore(),false,'a stale notification cannot confirm restore');
    assert.deepStrictEqual(f.saved,{menu:12});
    f.ignore.clear();
    assert(await f.create().restore());
    assert.strictEqual(f.state[colour]['status'+menu],'FARBAUSWAHL_12');
    f.check();
}

async function cancellation() {
    const f=fixture(),night=f.create();
    let allowed=true;
    f.beforeDispatch=key=>{if(key==='ambientLightInteriorColour') allowed=false;};
    await night.start(()=>allowed);
    assert.strictEqual(f.for('ambientLightInteriorColour').length,0,'Wake cancels native queue');
    assert(!night.applied().includes('ambient'));
    assert(await night.restore());
    f.check();
    const g=fixture(),ignored=g.create();
    g.ignore.add('ambientLightInteriorColour');
    g.state[colour]={['status'+menu]:4};
    await ignored.start();
    assert.strictEqual(ignored.status().ambient,'No readback');
    assert(!ignored.applied().includes('ambient'));
    assert.strictEqual(g.for('ambientLightActive').length,0,'do not override a refused menu write');
    assert(await ignored.restore());
    g.check();
}

async function skip() {
    const f = fixture(), night = f.create();
    assert.strictEqual(await night.start(()=>false),false);
    assert.strictEqual(f.reads.length,0);
    let allowed = true;
    f.beforeRead = ()=>{allowed = false;};
    await night.start(()=>allowed);
    assert(!allowed);
    assert(!night.pending());
    f.beforeRead = null;
    f.readOnly = true;
    await night.start();
    assert(!night.pending(),'must not write without a durable backup');
    f.readOnly = false;
    f.state.statusHUDSelection.statusBacklightHUD3 = 'OFF';
    f.state.statusAmbientLightInteriorColour['status'+mode] = 'AUS';
    f.state.FondL = 'DISPLAY_OFF';
    f.state.coneStatusList[0].activeFunction = 'OFF';
    await night.start();
    assert(!night.pending());
    f.missing = new Set(['KombiIF','Monitor','RSEDisplayControl','ComfortFunctionIuK','AmbientLight','FlexLight']);
    await night.start();
    assert(!night.pending());
    assert.deepStrictEqual(f.writes,[]);
    f.check();
}

(async()=>{
    await roundTrip();
    await manualAndUnconfirmed();
    await alternatives();
    await clusterBrightness();
    await clusterGuards();
    await ambientSlots();
    await delayedStatus();
    await cancellation();
    await skip();
    console.log('Night Panel: controls, restore, fallback and cancellation passed.');
})().catch(err=>{console.error(err); process.exitCode = 1;});
