'use strict';

const fs = require('fs');
const crypto = require('crypto');

const FILE = '/run/mgu-cluster-light-keeper-mini/BMW_POC.wav';
const SHA = 'eaf1cec72421d84960fe791646ac86d7e208ff83a3d5e9b391d48323072418fa';
const COMMAND = 'org.genivi.am.commandinterface.CommandControl';
const PLAYER = 'de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer';
const VEHICLE = 'de.bmw.infotainment.vehicle.Vehicle2';
const INFO = 'de.bmw.infrastructure.VehicleInformation';
const PRIORITY = /emergency|gong|warning|navigation|telephony|phone|ring|speech|alert|safety/i;
const T = 1150;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const id = n => Number.isInteger(n) && n > 0 && n <= 65535;
const connID = c => c.mainConnectionID === undefined ? c.connectionID : c.mainConnectionID;
const active = c => c.connectionState !== 4 && c.connectionState !== 'CS_DISCONNECTED';
const connected = c => c.connectionState === 2 || c.connectionState === 'CS_CONNECTED';
const available = x => x.availability && [1, 'A_AVAILABLE'].includes(x.availability.availability);
const amOK = r => r && (r.amError === 'E_OK' || r.amError === 0);

function verifyAsset(expected = SHA) {
    try {
        const st = fs.statSync(FILE);
        if (!st.isFile() || st.size !== 65492) return false;
        return crypto.createHash('sha256').update(fs.readFileSync(FILE)).digest('hex') === expected;
    } catch (_) { return false; }
}

function list(reply, key, alternate) {
    if (!amOK(reply)) throw new Error('Audio manager did not answer');
    const rows = reply[key] || (alternate && reply[alternate]);
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object'))
        throw new Error('Audio manager returned an unknown list');
    return rows;
}

async function preview(ctx, cancelled, verify = verifyAsset, sleep = delay, options = {}) {
    if (!verify(options.assetSha)) return 'Verified BMW POC audio is unavailable.';
    const sig = ctx.signals;
    const subscriptions = [];
    let parkAt = -Infinity, speedAt = -Infinity, park = false, stopped = false;
    let am, player, lease, submitted = false;
    const automatic = options.automatic === true;
    const motionOK = () => stopped && Date.now() - speedAt < 2500 &&
        (automatic || (park && Date.now() - parkAt < 2500));
    const safe = () => !cancelled() && motionOK();
    const links = async () => list(await sig.call(am,'getListMainConnections',{},T),
        'listMainConnections','listConnections');
    const ours = row => lease && connID(row) === lease.id &&
        row.sourceID === lease.src && row.sinkID === lease.sink;
    const button = action => sig.call(player,'sendButtonEvent',{button:'STOP',action},T);
    const close = async sub => {
        if (sub && sub.shutdown) {
            try { await sub.shutdown(); } catch (_) { /* cleanup */ }
        }
    };
    let result = 'POC requested. Did you hear the clip?';
    try {
        subscriptions.push(await sig.watch(VEHICLE,'1',{
            statusCarSpeed2(v) {
                const raw = v && v.speedVehicleCentreOfGravity;
                stopped = automatic ? Number.isFinite(raw) && raw >= 0 && raw <= 640 : raw === 0;
                speedAt = Date.now();
            }
        },ctx.log));
        if (!automatic) subscriptions.push(await sig.watch(INFO,'1',{
            DataPowerTrain2(v) {
                let raw = v && v.statusGearSelectionDrive;
                if (raw && typeof raw === 'object') raw = raw.value === undefined ? raw._value : raw.value;
                park = raw === 3 || raw === '3' || raw === 'P';
                parkAt = Date.now();
            }
        },ctx.log));
        for (let i=0; i<10 && !safe() && !cancelled(); i++) await sleep(120);
        if (!safe()) throw new Error(automatic ? 'Fresh low-speed reading required' : 'Put the car in Park with iDrive awake');
        am = await sig.proxy(COMMAND,'1');
        player = await sig.proxy(PLAYER,'OapGenericOverlay');
        // SOME/IP proxy init does not wait for service discovery. Both
        // providers must be available before opening or changing a route.
        const servicesReady = () => am.isAvailable() && player.isAvailable();
        for (let i=0; i<5 && safe() && !servicesReady(); i++) await sleep(80);
        if (!safe() || !servicesReady()) throw new Error('BMW overlay services did not become available in time');
        const sources = list(await sig.call(am,'getListMainSources',{},T),'listMainSources');
        const sinks = list(await sig.call(am,'getListMainSinks',{},T),'listMainSinks');
        const src = sources.filter(x => x.name === 'OAPGenericOverlay');
        const sink = sinks.filter(x => x.name === 'MediaSink_Front');
        if (src.length !== 1 || sink.length !== 1 || !available(src[0]) || !available(sink[0]) ||
            !id(src[0].sourceID) || !id(sink[0].sinkID)) throw new Error('BMW overlay audio is unavailable');
        const source = src[0].sourceID, front = sink[0].sinkID;
        const names = new Map(sources.map(x => [x.sourceID,x.name]));
        const competing = rows => rows.some(row => active(row) && !ours(row) &&
            (row.sourceID === source || (row.sinkID === front && PRIORITY.test(names.get(row.sourceID) || ''))));
        const before = await links();
        if (!safe() || competing(before)) throw new Error('Parked test paused: audio is busy or the car is not in Park');
        const grant = await sig.call(am,'connect',{sourceID:source,sinkID:front},T);
        if (!amOK(grant) || !id(connID(grant)) || before.some(c => active(c) && connID(c) === connID(grant)))
            throw new Error('BMW did not grant a new overlay connection');
        lease = {id:connID(grant),src:source,sink:front};
        let ready = false;
        for (let i=0; i<8 && safe(); i++) {
            const rows = await links();
            if (competing(rows)) break;
            if (rows.some(row => ours(row) && connected(row))) { ready = true; break; }
            await sleep(100);
        }
        if (!ready || !safe()) throw new Error('Overlay connection did not become ready');
        if (options.beforeRequest) options.beforeRequest();
        submitted = true;
        const reply = await sig.call(player,'playFile',{path:FILE,languageCode:0},T);
        if (!reply || (reply.EntError !== 'OK' && reply.EntError !== 0)) {
            if (reply && reply.EntError !== undefined && options.rejected) options.rejected();
            throw new Error('BMW’s overlay player declined the file');
        }
        if (options.accepted) options.accepted();
        const keepPlaying = automatic ? motionOK : safe;
        // The 662 ms BMW cue can start just after the player acknowledges it.
        for (let i=0; i<7; i++) {
            await sleep(120);
            if (!keepPlaying()) throw new Error('Playback stopped');
            if (i % 2 === 0) {
                const rows = await links();
                if (!keepPlaying() || competing(rows) || !rows.some(row => ours(row) && connected(row)))
                    throw new Error('Playback stopped when the audio route changed');
            }
        }
    } catch (e) {
        result = e && typeof e.message === 'string' ? e.message : 'POC preview unavailable.';
    } finally {
        if (lease) {
            try {
                if ((await links()).some(row => ours(row) && active(row))) {
                    if (submitted) {
                        try { await button('PRESS'); } catch (_) { /* still release the route */ }
                        try { await button('RELEASE'); } catch (_) { /* still release the route */ }
                    }
                    if ((await links()).some(row => ours(row) && active(row))) {
                        const reply = await sig.call(am,'disconnect',{mainConnectionID:lease.id},T);
                        if (!amOK(reply)) throw new Error('Overlay release was not confirmed');
                        for (let i=0; i<3 && (await links()).some(row => ours(row) && active(row)); i++)
                            await sleep(100);
                        if ((await links()).some(row => ours(row) && active(row)))
                            throw new Error('Overlay connection remains active');
                    }
                }
            } catch (_) { result = 'Overlay release could not be verified. Do not retry until iDrive restarts.'; }
        }
        for (const sub of subscriptions) await close(sub);
        await close(player);
        await close(am);
    }
    return result;
}

module.exports = {preview};
