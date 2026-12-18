'use strict';

const {LoungeMemory} = require('./lounge-memory');

// G12 controls, adapted from Rear Comfort. Subscriptions belong to the visible page.
const stage = (value) => {
    if (typeof value === 'number') return value >= 0 && value <= 3 ? value : 0;
    const m = /STUFE_(\d)/.exec(String(value || ''));
    return m ? Number(m[1]) : 0;
};
const blowerStage = (value) => {
    if (typeof value === 'number') return value >= 1 && value <= 9 ? value : null;
    const m = /STUFE_(\d)/.exec(String(value || ''));
    return m ? Number(m[1]) : null;
};
const active = (value) => {
    const text = String(value || '').toUpperCase();
    if (/KEINE|SIGNAL|NICHT|INAKTIV|AUS|OFF|FALSE/.test(text)) return false;
    return /(^|_)EIN($|_)|AKTIV|ACTIVE|USER_ON|FULL_ON|TRUE/.test(text);
};
const displayTemperature = (value) => {
    const n = Number(value);
    return n >= 16 && n <= 32 ? n : null;
};
const rearTemperature = (value) => {
    const raw = Number(value);
    if (!Number.isFinite(raw) || raw === 255) return null;
    const celsius = raw / 2;
    return celsius >= 16 && celsius <= 32 ? celsius : null;
};
// A4A uses different position enums for the front SOS blind and the rear fabric.
// SHD is the glass, so never use its position as shade feedback.
function roofPosition(front, position, error) {
    if (['FEHLER', 'ANTRIEB_IST_NICHT_INITIALISIERT', 'TEMPERATURSCHUTZ', 'REVERSIERUNG'].includes(error)) return 'Fault';
    if (error !== 'KEIN_FEHLER') return null;
    if (position === 'ZWISCHENSTELLUNG') return 'Partly open';
    if (position === (front ? 'SOS_OFFEN' : 'OFFEN')) return 'Open';
    if (position === (front ? 'SOS_NICHT_GEOEFFNET' : 'GESCHLOSSEN')) return 'Closed';
    return null;
}
// Smart Interior supplies settings, not measured illumination.
const AMBIENT_STATUS = 'statusAmbientLightInteriorColour';
function ambientMode(v) {
    const m = v && v.statusModeAmbientePanoramicRoofInteriorLighting;
    if (m === 'EIN' || m === 1) return true;
    if (m === 'AUS' || m === 0) return false;
    return null;
}
// BMW Smart Interior uses a signed offset (-127..127) encoded as
// 0..254. 255 and menu 15 mean no signal, not maximum or a colour.
function ambientSettings(v) {
    const raw = v && v.statusBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting;
    const menu = v && v.statusMenuAmbientePanoramicRoofInteriorLighting;
    const match = /^FARBAUSWAHL_([1-9]|1[0-2])$/.exec(menu);
    const colour = match ? Number(match[1]) : menu;
    return {
        brightness: Number.isInteger(raw) && raw >= 0 && raw <= 254 ? raw : null,
        colour: Number.isInteger(colour) && colour >= 1 && colour <= 12 ? colour : null
    };
}
// ComfortFunctionIuK defaults mean no change. Do not copy the other
// eight reported attributes back into a single-setting request.
function ambientRequest() {
    return {
        controlDynamicInteriorLighting: 'SIGNAL_UNBEFUELLT',
        controlDynamicAmbienteInteriorLighting: 'SIGNAL_UNBEFUELLT',
        controlBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting: 255,
        controlHueInteriorLighting: 4095,
        controlHueValueLayer1IndividualGroup: 255,
        controlHueValueLayer2IndividualGroup: 255,
        controlHueValueLayer3IndividualGroup: 255,
        controlMenuAmbientePanoramicRoofInteriorLighting: 'SIGNAL_UNBEFUELLT',
        controlModeAmbientePanoramicRoofInteriorLighting: 'SIGNAL_UNBEFUELLT'
    };
}
const readingSeats = { left: 'DRIVER_2ND_TIER', right: 'PASSENGER_2ND_TIER' };
function readingLight(list, side) {
    const cone = Array.isArray(list) && list.find((c) => c && (c.position === readingSeats[side] || c.position === (side === 'left' ? 3 : 4)));
    if (!cone) return null;
    if (cone.activeFunction === 'READING_LIGHT' || cone.activeFunction === 1) return true;
    return ['OFF', 'INTERIOR_LIGHT', 0, 2].includes(cone.activeFunction) ? false : null;
}

function initialState(loungeSlot) {
    return {
        climate: { left: null, right: null, blower: null, auto: null, on: null, lock: null, sync: null },
        left: { heat: 0, vent: 0, massage: 0, program: 1 },
        right: { heat: 0, vent: 0, massage: 0, program: 1 },
        memory: { side: null, status: 'Waiting for BMW seat memory', requestor: null },
        seatMotion: { active: false, label: 'Ready', step: '' },
        seatModes: { lounge: null, visibility: null },
        loungeSlot: loungeSlot || null,
        shades: { left: null, right: null, rear: null, frontRoof: null, rearRoof: null },
        lighting: { flexLight: 'Checking', ambientLight: 'Checking', comfort: 'Checking',
            direct: null, interior: null, brightness: null, colour: null },
        lights: { left: null, right: null, cabin: null, ambient: null },
        screens: { left: null, right: null, focus: 'NO_RSE_SELECTION', display: null,
            brightness: null, ready: null, remote: null },
        available: {}
    };
}

class RearControl {
    constructor(signals, log, changed) {
        this.signals = signals; this.log = log; this.changed = changed || (() => {});
        this.lightChecks = {}; this.p = {}; this.subs = []; this.busy = false; this.request = null;
        this.active = false; this.generation = 0; this.ready = Promise.resolve();
        this.haveACFond2 = false;
        this.state = initialState();
    }
    touch() { if (this.active) this.changed(this.state); }
    init() { return this.setActive(true); }

    setActive(enabled) {
        if (this.active === !!enabled) return this.ready;
        this.active = !!enabled;
        const generation = ++this.generation;
        // Block new commands and wake interrupted waits now. Only tear down the proxies
        // after in-flight starts have returned their request IDs and finally blocks ran.
        if (!enabled) {
            this.subs.forEach((s) => clearInterval(s.timer));
            this.cancel();
            this.state.available = {};
        }
        const transition = async () => {
            if (!enabled) {
                if (this.request) await this.request.done;
                for (const sub of this.subs) {
                    if (sub.shutdown) await sub.shutdown();
                }
                this.lightChecks = {}; this.subs = []; this.p = {}; this.haveACFond2 = false;
                this.state = initialState(this.state.loungeSlot);
            } else if (this.generation === generation) await this.open(generation);
            return this;
        };
        this.ready = this.ready.then(transition, transition);
        return this.ready;
    }

    async watch(generation, name, iface, instance, handlers, pollMs, onDisconnect) {
        const current = () => this.generation === generation && this.active;
        if (!current()) return;
        const lighting = ['flexLight', 'ambientLight', 'comfort'].includes(name);
        const guarded = {};
        Object.keys(handlers).forEach((field) => {
            guarded[field] = (v) => {
                if (!current() || v == null) return;
                if (lighting && this.lightChecks[name]) this.lightChecks[name]();
                if (this.state.available[name] !== false) handlers[field](v);
            };
        });
        // Kit watch's optional polling interval cannot be cleared with shutdown().
        const sub = await this.signals.watch(iface, instance, guarded, this.log);
        this.subs.push(sub);
        if (!current()) return;
        const report = (label) => {
            if (!lighting || this.state.lighting[name] === label) return;
            this.state.lighting[name] = label;
            if (this.log && this.log.info) this.log.info('Lighting ' + name + ': ' + label);
            this.touch();
        };
        if (!sub.proxy) {
            report(/no SOME\/IP config/i.test(sub.error || '') ? 'Not installed' : 'Setup failed');
            return;
        }
        this.p[name] = sub.proxy;
        const update = (yes) => {
            if (!current() || this.state.available[name] === !!yes) return;
            this.state.available[name] = !!yes;
            if (!yes && onDisconnect) onDisconnect();
            if (!yes && this.state.seatMotion.active && (name === 'seat' || name === 'comfort')) this.cancel();
            report(yes ? 'Online' : 'No service');
            this.touch();
        };
        update(sub.available);
        // watch() tracks discovery on the subscription. Some MGU bindings
        // reject a second availability listener, so check the live proxy too.
        if (lighting) this.lightChecks[name] = () => {
            if (!current()) return false;
            try { update(sub.proxy.isAvailable ? sub.proxy.isAvailable() : sub.available); }
            catch (_) { update(false); }
            return this.state.available[name];
        };
        await this.signals.onAvailable(sub.proxy, yes => {
            sub.available = !!yes;
            update(yes);
        }).catch(() => {});
        if (!current() || !Object.keys(guarded).length || !sub.proxy.getValue) return;
        const fields = this.signals.loadConfig(iface).fields || {};
        const getters = Object.keys(guarded).filter((f) => fields[f] && fields[f].getter);
        if (!getters.length) return;
        let reading = false;
        sub.timer = setInterval(async () => {
            if (!current() || reading) return;
            if (lighting) this.lightChecks[name]();
            if (!this.state.available[name]) return;
            reading = true;
            await Promise.all(getters.map(async (f) => {
                try { guarded[f](await sub.proxy.getValue(f, 3000)); } catch (_) { /* Retry next tick. */ }
            }));
            reading = false;
        }, pollMs || 1500);
    }

    async open(generation) {
        await this.watch(generation, 'climate', 'de.bmw.infotainment.climate.Climate', '1', {
            statusClimateFond: (v) => {
                if (this.haveACFond2) return;
                this.state.climate.left = displayTemperature(v.statusDisplayTemperatureLeftHandAirConditioningRearCompartment);
                this.state.climate.right = displayTemperature(v.statusDisplayTemperatureRightHandAirConditioningRearCompartment);
                this.state.climate.blower = blowerStage(v.statusDisplayBlowerSettingAirConditioningRearCompartment);
                this.state.climate.auto = String(v.statusDisplayModeAirConditioningRearCompartment) === 'AUTOMATIK'; this.touch();
            },
            statusACFond2: (v) => {
                this.haveACFond2 = true;
                const tier3 = active(v.statusOn3Tier) || active(v.statusModeAirConditioning3Tier);
                const left = rearTemperature(v.statusTemperatureTarget2TierDR);
                const right = rearTemperature(v.statusTemperatureTarget2TierPS);
                const shared = rearTemperature(v.statusTemperatureTarget3Tier);
                this.state.climate.left = left === null ? shared : left;
                this.state.climate.right = right === null ? shared : right;
                this.state.climate.on = tier3 || active(v.statusOn2Tier) || active(v.statusModeAirConditioning2Tier);
                this.state.climate.lock = active(tier3 ? v.statusLock3Tier : v.statusLock2Tier);
                this.state.climate.auto = active(tier3 ? v.statusModeAirConditioning3Tier : v.statusModeAirConditioning2Tier);
                this.state.climate.blower = blowerStage(tier3 ? v.statusManualBlowerLevel3RowOfSeats : v.statusManualBlowerLevel2RowOfSeats);
                this.touch();
            },
            statusACFront: (v) => {
                this.state.climate.sync = v.statusSync === 'SYNC_AN' ? true : v.statusSync === 'SYNC_AUS' ? false : null; this.touch();
            },
            statusSeatHeatingDRR: (v) => { this.state.left.heat = stage(v.statusSeatHeaterDRR); this.touch(); },
            statusSeatHeatingPSR: (v) => { this.state.right.heat = stage(v.statusSeatHeaterPSR); this.touch(); },
            statusSeatClimateDRR: (v) => { this.state.left.vent = stage(v.statusSeatClimateDRR); this.touch(); },
            statusSeatClimatePSR: (v) => { this.state.right.vent = stage(v.statusSeatClimatePSR); this.touch(); }
        });
        await this.watch(generation, 'comfort', 'de.bmw.infotainment.misc.ComfortFunctionIuK', '1', {
            [AMBIENT_STATUS]: v => this.updateAmbient('interior', v),
            statusSeatMassageRL: (v) => {
                this.state.left.massage = stage(v.statusIntensityPneumaticSeatRLH);
                const p = Number(String(v.statusProgramPneumaticSeatRLH || '').replace('PROGRAMM_', ''));
                this.state.left.program = p >= 1 && p <= 4 ? p : 1; this.touch();
            },
            statusSeatMassageRR: (v) => {
                this.state.right.massage = stage(v.statusIntensityPneumaticSeatRRH);
                const p = Number(String(v.statusProgramPneumaticSeatRRH || '').replace('PROGRAMM_', ''));
                this.state.right.program = p >= 1 && p <= 4 ? p : 1; this.touch();
            }
        }, 1500, () => this.updateAmbient('interior', null));
        await this.watch(generation, 'shades', 'de.bmw.infotainment.vehicle.A4A', '1', {
            statusSunblind: (v) => {
                this.state.shades.left = v.statusEngineRLHSunBlind;
                this.state.shades.right = v.statusEngineRRHSunBlind;
                this.state.shades.rear = v.statusEngineRearSunBlind; this.touch();
            },
            statusSunroof2: (v) => {
                this.state.shades.frontRoof = roofPosition(true, v.statusPositionSOS, v.statusErrorSOS);
                this.touch();
            },
            statusShadowingRoof: (v) => {
                this.state.shades.rearRoof = roofPosition(false, v.statusShadowingPanoramicRoofRearSide,
                    v.statusErrorShadowingPanoramicRoofRearSide);
                this.touch();
            }
        }, 1500, () => {
            this.state.shades.frontRoof = this.state.shades.rearRoof = null;
        });
        await this.watch(generation, 'seat', 'com.harman.infotainment.systeminfrastructure.seatcommandproxy.seatcommandproxy.SeatCommandProxyCtrl', 'Inst1', {});
        await this.watch(generation, 'lifecycle', 'de.bmw.infotainment.lifecycle.lifecycle.Lifecycle', 'Front', {});
        await this.watch(generation, 'rseLife', 'de.bmw.infotainment.lifecycle.lifecyclerse.LifecycleRSE', 'Rear', {
            focusIndicatorHMI: (v) => { this.state.screens.focus = v; this.touch(); },
            powerStateDetailedLeft: (v) => { this.state.screens.left = v; this.touch(); },
            powerStateDetailedRight: (v) => { this.state.screens.right = v; this.touch(); }
        }, 2500);
        await this.watch(generation, 'rseDisplay', 'de.bmw.infotainment.rsedisplaycontrol.RSEDisplayControl', '3', {
            displayBrightness: (v) => { this.state.screens.brightness = Number(v); this.touch(); },
            displayState: (v) => { this.state.screens.display = v; this.touch(); },
            normalModeReady: (v) => { this.state.screens.ready = v; this.touch(); }
        }, 2500);
        await this.watch(generation, 'rseRemote', 'de.bmw.infotainment.rseremoteinput.RSERemoteInput', '3', {
            remoteControlEnabled: (v) => { this.state.screens.remote = !!v; this.touch(); }
        }, 3000);
        await this.watch(generation, 'flexLight', 'de.bmw.body.interiorillumination.flexlight.FlexLight', '1', {
            coneStatusList: (v) => {
                this.state.lights.left = readingLight(v, 'left');
                this.state.lights.right = readingLight(v, 'right');
                this.touch();
            },
            interiorLightActive: (v) => {
                this.state.lights.cabin = typeof v === 'boolean' ? v : null;
                this.touch();
            }
        }, 2500, () => {
            this.state.lights.cabin = this.state.lights.left = this.state.lights.right = null;
        });
        await this.watch(generation, 'ambientLight', 'de.bmw.body.interiorillumination.AmbientLight', '1', {
            ambientLightActive: v => this.updateAmbient('direct', typeof v === 'boolean' ? v : null)
        }, 2500, () => this.updateAmbient('direct', null));
        if (this.generation === generation) this.touch();
    }

    check() {
        if (this.request && this.request.guard && !this.request.guard()) this.cancel('BMW seat feedback disconnected.');
        if (this.request && this.request.cancelled) throw this.request.cancelled;
        if (!this.active || !this.request) throw new Error('Rear controls are inactive');
    }
    require(name) {
        this.check();
        if (!this.p[name] || !this.state.available[name]) throw new Error(name + ' control is not available right now');
        return this.p[name];
    }
    async operation(label, fn) {
        if (!this.active) throw new Error('Rear controls are inactive');
        if (this.busy) throw new Error('Another rear control is in progress');
        const request = { label, waiters: new Set(), cancelled: null, error: null };
        let finish;
        request.done = new Promise((resolve) => { finish = resolve; });
        this.request = request; this.busy = true;
        try {
            this.touch();
            this.check();
            await fn();
            this.check();
            return label + ' accepted';
        } catch (error) {
            request.error = error;
            throw error;
        } finally {
            this.request = null; this.busy = false; finish(); this.touch();
        }
    }
    cancel(reason) {
        const request = this.request;
        if (!request || request.cancelled) return;
        request.cancelled = new Error(reason || (this.state.seatMotion.active ? 'Seat movement stopped' : 'Rear control interrupted'));
        request.waiters.forEach((wake) => wake());
    }
    async wait(ms) {
        this.check();
        const waiters = this.request.waiters;
        await new Promise((resolve) => {
            const wake = () => { clearTimeout(timer); waiters.delete(wake); resolve(); };
            const timer = setTimeout(wake, ms);
            waiters.add(wake);
        });
        this.check();
    }
    async pulse(name, field, press, release, ms) {
        const p = this.require(name);
        try {
            await this.signals.set(p, field, press);
            await this.wait(ms);
        } finally {
            // A timeout does not prove that the controller missed the button press.
            await this.signals.set(p, field, release);
        }
        this.check();
    }

    async setClimateTemperature(side, value) {
        const v = Math.max(16, Math.min(28, Math.round(value)));
        const x = {
            controlTemperatureLeftHandAirConditioningRearCompartment: side === 'left' ? v : 255,
            controlTemperatureRightHandAirConditioningRearCompartment: side === 'right' ? v : 255,
            controlOperationPushButtonMaximumAirconRearCompartment: 'SIGNAL_UNBEFUELLT',
            controlOperationPushButtonAirInjectionManifoldAirConditioningRearCompartment: 'SIGNAL_UNBEFUELLT',
            controlBlowerSettingAirConditioningRearCompartment: 'SIGNAL_UNBEFUELLT',
            controlOperationPushButtonModeAirConditioningRearCompartment: 'SIGNAL_UNBEFUELLT'
        };
        return this.operation('Rear ' + side + ' temperature', () => this.signals.set(this.require('climate'), 'climateFond', x));
    }
    async setClimateMode(auto) {
        const x = this.acFondCommand();
        x.operationModeAirConditioning2Tier = auto ? 'EIN' : 'AUS';
        return this.operation('Rear climate mode', async () => {
            await this.signals.set(this.require('climate'), 'acFond', x);
            this.state.climate.auto = !!auto;
            this.touch();
        });
    }
    async setBlower(level) {
        const n = Math.max(1, Math.min(9, Math.round(level)));
        const x = this.acFondCommand();
        x.operationModeAirConditioning2Tier = 'AUS';
        x.operationManualBlowerLevelClimate2SeatRow = 'STUFE_' + n;
        return this.operation('Rear blower', async () => {
            await this.signals.set(this.require('climate'), 'acFond', x);
            this.state.climate.auto = false;
            this.state.climate.blower = n;
            this.touch();
        });
    }
    acFondCommand() {
        return {
            operationAirconRearCompartment: 'SIGNAL_UNGUELTIG',
            operationAirConditioningDefault2Tier: 'KEINE_AUSWAHL', operationAirConditioningDefault3Tier: 'KEINE_AUSWAHL',
            operationOn2Tier: 'KEINE_AUSWAHL', operationOn3Tier: 'KEINE_AUSWAHL',
            operationModeAirConditioning2Tier: 'KEINE_AUSWAHL', operationModeAirConditioning3Tier: 'KEINE_AUSWAHL',
            operationLock2Tier: 'KEINE_AUSWAHL', operationLock3Tier: 'KEINE_AUSWAHL', operationAircon3Tier: 'KEINE_AUSWAHL',
            operationBlowerSettingAirConditionings2Tier: 'SIGNAL_UNBEFUELLT', operationBlowerSettingAirConditionings3Tier: 'SIGNAL_UNBEFUELLT',
            operationTemperatureTarget2TierDR: 255, operationTemperatureTarget2TierPS: 255, operationTemperatureTarget3Tier: 255,
            operationAirDistributionProgramClimate3Seat: 'SIGNAL_UNBEFUELLT', operationAirDistributionProgramClimate2Seat: 'SIGNAL_UNBEFUELLT',
            operationManualBlowerLevelClimate3SeatRow: 'SIGNAL_UNBEFUELLT', operationManualBlowerLevelClimate2SeatRow: 'SIGNAL_UNBEFUELLT'
        };
    }
    async climatePower(on) {
        const x = this.acFondCommand();
        x.operationAirconRearCompartment = on ? 'EINSCHALTEN__S__EIN' : 'AUSSCHALTEN__S_AUS';
        x.operationOn2Tier = x.operationModeAirConditioning2Tier = on ? 'EIN' : 'AUS';
        return this.operation('Rear climate ' + (on ? 'on' : 'off'),
            () => this.signals.set(this.require('climate'), 'acFond', x));
    }
    async setClimateSync(enabled) {
        // BMW owns front-to-rear sync. Set only its switch; no front climate values.
        if (typeof enabled !== 'boolean') throw new Error('Choose a sync setting');
        const x = {
            operationScentSelectionSmell: 'KEINE_AUSWAHL',
            controlScentIntensity: 'KEINE_AKTION',
            operationAUCFront: 'SIGNAL_UNBEFUELLT',
            operationScent: 'SIGNAL_UNBEFUELLT',
            operationSync: enabled ? 'SYNCH_AN' : 'SYNCH_AUS'
        };
        return this.operation('Front-to-rear climate sync ' + (enabled ? 'on' : 'off'),
            () => this.signals.set(this.require('climate'), 'acSpecialFunction', x));
    }
    seatClimateValue(side, kind, level) {
        // Climate.seatHeatingLamination uses 8 as "unchanged" for seat heat
        // distribution. Climate2's similarly named command uses different values.
        const x = {
            operationStratificationSeatHeaterDR: 8, operationStratificationSeatHeaterPS: 8,
            operationStratificationSeatHeaterDRR: 8, operationStratificationSeatHeaterPSR: 8,
            operationFunctionStageSeatHeaterDR: 'SIGNAL_UNBEFUELLT', operationFunctionStageSeatClimateDR: 'SIGNAL_UNBEFUELLT',
            operationFunctionStageSeatHeaterPS: 'SIGNAL_UNBEFUELLT', operationFunctionStageSeatClimatePS: 'SIGNAL_UNBEFUELLT',
            operationFunctionStageSeatHeaterDRR: 'SIGNAL_UNBEFUELLT', operationFunctionStageSeatClimateDRR: 'SIGNAL_UNBEFUELLT',
            operationFunctionStageSeatHeaterPSR: 'SIGNAL_UNBEFUELLT', operationFunctionStageSeatClimatePSR: 'SIGNAL_UNBEFUELLT',
            operationSeatHeater3Tier: 'SIGNAL_UNBEFUELLT'
        };
        const member = 'operationFunctionStageSeat' + (kind === 'heat' ? 'Heater' : 'Climate') + (side === 'left' ? 'DRR' : 'PSR');
        x[member] = 'STUFE_' + Math.max(0, Math.min(3, level)); return x;
    }
    setSeatClimate(side, kind, level) {
        return this.operation('Rear ' + side + ' ' + kind,
            () => this.signals.set(this.require('climate'), 'seatHeatingLamination', this.seatClimateValue(side, kind, level)));
    }
    massageValue(side, level, program) {
        const s = side === 'left' ? 'RLH' : 'RRH';
        const x = {};
        x['operationPneumaticSeat' + s + 'Intensity'] = level ? 'STUFE_' + level : 'RESERVIERT';
        x['operationPneumaticSeat' + s + 'Program'] = program ? 'PROGRAMM_' + program : (side === 'left' ? 'SIGNAL_UNBEFUELLT' : 'NOCHANGE');
        x['operationPopUp' + s] = 'SIGNAL_UNGUELTIG';
        x['operationSPNMVelocity' + s] = 'SIGNAL_UNBEFUELLT';
        x['operationMassage' + s] = 'SIGNAL_UNBEFUELLT'; return x;
    }
    setMassage(side, level, program) {
        const field = side === 'left' ? 'seatMassageRL' : 'seatMassageRR';
        return this.operation('Rear ' + side + ' massage',
            () => this.signals.set(this.require('comfort'), field, this.massageValue(side, level, program)));
    }
    async lumbar(side, action) {
        const field = side === 'left' ? 'adjustmentLumbarRL' : 'adjustmentLumbarRR';
        const member = side === 'left' ? 'operationAdjustmentLumbarRLH' : 'operationAdjustmentLumbarRRH';
        return this.operation('Rear ' + side + ' lumbar', () =>
            this.pulse('comfort', field, { [member]: action }, { [member]: 'KEINE_AKTION' }, 300));
    }
    seatPosition(side) { return side === 'left' ? 'REAR_LEFT' : 'REAR_RIGHT'; }
    async moveSeatRaw(position, action, holdMs) {
        const p = this.require('seat');
        const result = await this.signals.call(p, 'startSeatOperation', { seatPosition: position, seatAction: action });
        const id = result && result.requestorID;
        if (id === undefined || id === null) throw new Error('Seat controller did not grant movement');
        // One owner releases each ID, including a start that returned after STOP.
        try {
            const until = Date.now() + holdMs;
            while (Date.now() < until) {
                await this.wait(Math.min(400, Math.max(1, until - Date.now())));
                this.check();
                if (Date.now() < until) await this.signals.call(p, 'aliveSeatOperation', { requestorID: id });
            }
        } finally {
            await this.signals.call(p, 'stopSeatOperation', { requestorID: id });
        }
        this.check();
    }
    async movement(label, step, fn) {
        return this.operation(label, async () => {
            this.state.seatMotion = { active: true, label, step };
            this.touch();
            try { await fn(); }
            finally {
                this.state.seatMotion = { active: false, label: this.request.cancelled ? 'Stopped' : 'Ready', step: '' };
                this.touch();
            }
        });
    }
    async moveSeat(side, action, holdMs, position) {
        const target = position || this.seatPosition(side);
        if (!['left', 'right'].includes(side) ||
            (target !== this.seatPosition(side) && !(side === 'right' && target === 'FRONT_RIGHT'))) {
            throw new Error('Invalid seat position');
        }
        const duration = Number.isFinite(holdMs) ? Math.min(30000, Math.max(250, holdMs)) : 850;
        return this.movement('Manual adjustment', action, () => this.moveSeatRaw(target, action, duration));
    }
    async stopSeatMovement() {
        const request = this.request;
        if (request) {
            this.cancel();
            await request.done;
            if (request.error && request.error !== request.cancelled) throw request.error;
        }
        return 'Seat sequence stopped';
    }
    async bothSeats(fn) {
        const pair = ['left', 'right'].map(fn);
        try { await Promise.all(pair); }
        catch (error) {
            // If one side failed, drain the other side's release before clearing busy.
            this.cancel();
            await Promise.all(pair.map((p) => p.catch(() => {})));
            throw error;
        }
    }
    rearSeatNativeValue(side, command) {
        const right = side === 'right';
        const suffix = right ? 'PSSR' : 'DRSR';
        const value = {};
        [
            'operationFunctionAdjustmentLongitudinalPosition',
            'operationFunctionAdjustmentBackrestAngle',
            'operationFunctionAdjustmentTilt',
            'operationFunctionAdjustmentBackrestHead',
            'operationFunctionAdjustmentHeadrest'
        ].forEach((name) => { value[name + suffix] = 'KEINE_AKTION'; });
        if (right) value.operationFunctionSleepingPositionButtonPSSR = command === 'sleep' ? 'TASTE_BETAETIGT' : 'KEINE_AKTION';
        value['operationFunctionResetButton' + suffix] = command === 'reset' ? 'TASTE_BETAETIGT' : 'KEINE_AKTION';
        value['operationFunctionMemoryButton' + suffix] = 'KEINE_AKTION';
        value['storeEventMemory' + suffix] = 'SIGNAL_UNBEFUELLT';
        value['selectionSittingPositionMemory' + suffix] = 'SIGNAL_UNBEFUELLT';
        value['requesterSittingPositionMemory' + suffix] = 'HMI';
        return value;
    }
    async pulseRearSeatButton(side, command) {
        const field = side === 'right' ? 'seatAdjustmentPSR' : 'seatAdjustmentDRR';
        await this.pulse('comfort', field, this.rearSeatNativeValue(side, command), this.rearSeatNativeValue(side, 'none'), 300);
    }
    forgetLounge() {
        if (this.busy) throw new Error('Stop the current adjustment first.');
        this.state.loungeSlot = null; // Only discard the association, never erase a car preset.
        this.touch();
    }
    async loungeMode(enabled, slot) {
        const saved = this.state.loungeSlot;
        if (enabled && saved) throw new Error('Passenger M' + saved + ' already saved. Use Lounge off or forget it first.');
        if (typeof enabled !== 'boolean' || (slot != null && (!enabled || ![1,2,3].includes(slot)))) {
            throw new Error('Choose a front passenger memory slot.');
        }
        const n = enabled ? slot : saved;
        const title = enabled ? 'Executive Lounge on' : 'Executive Lounge off';
        const first = enabled ? 'Moving front passenger seat fully forward' : 'Retracting the Executive Lounge footrest';
        await this.movement(title, n ? 'Checking passenger seat' : first, async () => {
            this.require('comfort');
            this.require('seat');
            const step = text => { this.state.seatMotion.step = text; this.touch(); };
            const memory = n ? new LoungeMemory(this, n) : null;
            try {
                if (memory) await memory.open();
                if (enabled) {
                    if (memory) {
                        step('Saving front passenger M' + n);
                        await memory.passenger('save');
                        this.state.loungeSlot = n; // Preserve on partial movement and page changes.
                        await memory.checkClear();
                    }
                    step(first);
                    await this.moveSeatRaw('FRONT_RIGHT', 'SEAT_ADJUSTMENT_HORIZONTAL_FRONT', 20000);
                    step('Lowering the Executive Lounge footrest');
                    await this.moveSeatRaw('REAR_RIGHT', 'SEAT_ADJUSTMENT_FOOTREST_SWING_OUT', 14000);
                    step('Reclining the right rear seat');
                    await this.pulseRearSeatButton('right', 'sleep');
                } else {
                    step(first);
                    await this.moveSeatRaw('REAR_RIGHT', 'SEAT_ADJUSTMENT_FOOTREST_RETRACT', 14000);
                    step('Returning the right rear seat');
                    if (memory) {
                        await memory.resetRear();
                        step('Restoring front passenger M' + n);
                        await memory.passenger('recall');
                        this.state.loungeSlot = null;
                    } else await this.pulseRearSeatButton('right', 'reset');
                }
                this.check();
                this.state.seatModes = { lounge: enabled, visibility: false };
            } finally { if (memory) await memory.close(); }
        });
        if (!n) return title + ' requested. No passenger preset used.';
        return 'Front passenger M' + n + (enabled ? ' saved. Lounge requested.' : ' restored.');
    }
    async resetRearSeats() {
        return this.movement('Reset both rear seats', 'Requesting native reset', async () => {
            await this.bothSeats((side) => this.pulseRearSeatButton(side, 'reset'));
            this.check();
            this.state.seatModes = { lounge: false, visibility: false };
        });
    }
    async visibilityMode() {
        return this.movement('Rear visibility position', 'Tucking both rear seats', async () => {
            for (const action of ['HORIZONTAL_BACK', 'VERTICAL_DOWN', 'BACKREST_ANGLE_BACK', 'HEADREST_DOWN']) {
                await this.bothSeats((side) => this.moveSeatRaw(this.seatPosition(side),
                    'SEAT_ADJUSTMENT_' + action, action === 'HEADREST_DOWN' ? 12000 : 15000));
            }
            this.check();
            this.state.seatModes = { lounge: false, visibility: true };
        });
    }
    seatTarget(side) { return side === 'left' ? 'FASH' : 'BFSH'; }
    seatMemoryValue(side, slot, mode) {
        const right = side === 'right';
        const suffix = right ? 'PSSR' : 'DRSR';
        const value = this.rearSeatNativeValue(side, 'none');
        value['operationFunctionMemoryButton' + suffix] = mode === 'recall' ? 'TASTE_' + slot + '_GEDRUECKT' : 'KEINE_AKTION';
        value['storeEventMemory' + suffix] = mode === 'store' ? 'M' + slot + '_SPEICHERN' : 'KEINE_AKTION';
        value['selectionSittingPositionMemory' + suffix] = this.seatTarget(side);
        value['requesterSittingPositionMemory' + suffix] = 'HMI';
        return value;
    }
    storeSeatMemory(side, slot) { return this.memory(side, slot, 'store'); }
    recallSeatMemory(side, slot) { return this.memory(side, slot, 'recall'); }
    async memory(side, slot, mode) {
        const n = Math.max(1, Math.min(3, Math.round(slot)));
        const field = side === 'right' ? 'seatAdjustmentPSR' : 'seatAdjustmentDRR';
        const status = 'Memory ' + n + (mode === 'store' ? ' store requested' : ' recall requested');
        return this.operation('Rear ' + side + ' ' + status, async () => {
            await this.pulse('comfort', field, this.seatMemoryValue(side, n, mode), this.seatMemoryValue(side, n, 'none'), 300);
            this.state.memory = { side, status, requestor: 'HMI' };
            this.touch();
        });
    }
    async roofShade(which) {
        if (which !== 'front' && which !== 'rear') throw new Error('Choose a roof shade');
        const release = {
            operationSwitchShadowingFrontSidePanoramicRoof: 'KEINE_ANGABE',
            operationSwitchShadowingRearSidePanoramicRoof: 'KEINE_ANGABE'
        };
        const press = Object.assign({}, release);
        const side = which === 'front' ? 'Front' : 'Rear';
        press['operationSwitchShadowing' + side + 'SidePanoramicRoof'] = 'TASTER_BETAETIGT';
        await this.operation('Roof shade', () => this.pulse('shades', 'shadowingRoof', press, release, 170));
        return side + ' roof shade toggle requested';
    }
    updateAmbient(source, value) {
        const { lights, lighting } = this.state;
        if (source === 'interior') {
            Object.assign(lighting, ambientSettings(value));
            value = ambientMode(value);
        }
        lighting[source] = value;
        lights.ambient = lighting.direct == null ? lighting.interior : lighting.direct;
        this.touch();
    }
    cancelLighting() {
        if (this.request && this.request.label === 'Lighting') this.cancel('Lighting request cancelled.');
    }
    async lightingProxy(names) {
        // Wait only for this tap, never queue a command across page changes.
        for (let n = 0; n <= 10; n++) {
            this.check();
            for (const name of names) {
                if (this.lightChecks[name] && this.lightChecks[name]()) return name;
            }
            if (n === 10 || names.every(k => !this.lightChecks[k] && this.state.lighting[k] !== 'Checking')) break;
            await this.wait(100);
        }
        throw new Error(names.includes('comfort') ? 'Ambient lighting is not available.' :
            'Reading and interior lights are not available. No request sent.');
    }
    async changeAmbient(setting, step) {
        if (!['brightness','colour'].includes(setting) || (step !== -1 && step !== 1))
            throw new Error('Choose a lighting adjustment.');
        let result;
        await this.operation('Lighting', async () => {
            const route = await this.lightingProxy(['comfort']);
            result = await this.writeAmbient(route, setting, step);
        });
        return result;
    }
    async readLight(route, which) {
        const proxy=this.require(route);
        const field=route==='comfort' ? AMBIENT_STATUS : which==='ambient' ? 'ambientLightActive' :
            which==='cabin' ? 'interiorLightActive' : 'coneStatusList';
        const raw=await proxy.getValue(field,700).catch(()=>null);
        this.check();
        if (!this.lightChecks[route]()) throw new Error('Lighting disconnected. Setting not confirmed.');
        if (route==='comfort') {
            if (ambientMode(raw)==null) return null;
            this.updateAmbient('interior',raw);
            return which==='ambient' ? ambientMode(raw) : ambientSettings(raw)[which];
        }
        const value=which==='left' || which==='right' ? readingLight(raw,which) :
            typeof raw==='boolean' ? raw : null;
        if (value!=null) {
            if (which==='ambient') this.updateAmbient('direct',value);
            else { this.state.lights[which]=value; this.touch(); }
        }
        return value;
    }
    async confirmLight(route, which, target) {
        const display=n=>typeof n==='boolean' ? (n?'On':'Off') :
            which==='brightness' ? Math.round(n*100/254)+'%' : 'preset '+n;
        let actual=null;
        for (const delay of [120,350]) {
            await this.wait(delay);
            actual=await this.readLight(route,which);
            if (actual===target) break;
        }
        const detail=route+' '+which+' requested '+display(target)+'; read '+(actual==null?'unknown':display(actual));
        if (this.log && this.log.info) this.log.info('Lighting: '+detail);
        if (actual==null) throw new Error('No lighting feedback from BMW. Change not confirmed.');
        if (actual!==target) throw new Error('BMW still reports '+display(actual)+' after requesting '+display(target)+'.');
        return 'BMW reports '+display(actual)+'.';
    }
    async writeAmbient(route, setting, value) {
        const current = await this.require(route).getValue(AMBIENT_STATUS, 1200).catch(() => null);
        this.check();
        const on = ambientMode(current);
        if (on == null) throw new Error('Ambient settings unavailable. No changes made.');
        const data = ambientRequest();
        let target=value;
        if (setting==='mode') {
            data.controlModeAmbientePanoramicRoofInteriorLighting=value?'EIN':'AUS';
        } else {
            if (!on) throw new Error('Turn on ambient lighting first.');
            const n = ambientSettings(current)[setting];
            if (n == null) throw new Error('Setting unavailable. No changes made.');
            if (setting === 'brightness') {
                target = Math.max(0, Math.min(254, n + value * 25));
                if (target === n) throw new Error(value > 0 ? 'Maximum brightness' : 'Minimum brightness');
                data.controlBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting = target;
            } else {
                target=1+(n-1+value+12)%12;
                data.controlMenuAmbientePanoramicRoofInteriorLighting = 'FARBAUSWAHL_' + target;
            }
        }
        if (!this.lightChecks[route]()) throw new Error('Lighting disconnected. No changes made.');
        await this.signals.set(this.require(route), 'ambientLightInteriorColour', data, 1500);
        return this.confirmLight(route, setting==='mode'?'ambient':setting, target);
    }
    async setLight(which, enable) {
        if (!['left', 'right', 'cabin', 'ambient'].includes(which) || typeof enable !== 'boolean') {
            throw new Error('Choose a light and on or off');
        }
        let result;
        await this.operation('Lighting', async () => {
            const { direct, interior } = this.state.lighting;
            const routes = direct == null && interior != null ? ['comfort', 'ambientLight'] : ['ambientLight', 'comfort'];
            const route = await this.lightingProxy(which === 'ambient' ? routes : ['flexLight']);
            if (route === 'comfort') {
                result=await this.writeAmbient(route,'mode',enable);
                return;
            }
            const proxy = this.require(route);
            if (route === 'ambientLight') await this.signals.set(proxy, 'ambientLightActive', enable);
            else if (which === 'cabin') await this.signals.set(proxy, 'interiorLightActive', enable);
            else await this.signals.call(proxy, 'setReadingLight', { position: readingSeats[which], enable });
            result=await this.confirmLight(route,which,enable);
        });
        return result;
    }
    async shade(which, direction) {
        const release = { operationSwitchRLHSunBlind: 'KEINE_ANGABE', operationSwitchRearWindowBlindSunBlind: 'KEINE_ANGABE',
            operationSwitchRRHSunBlind: 'KEINE_ANGABE', operationSwitchAllShadowing: 'KEINE_ANGABE' };
        const key = { left: 'operationSwitchRLHSunBlind', right: 'operationSwitchRRHSunBlind',
            rear: 'operationSwitchRearWindowBlindSunBlind', all: 'operationSwitchAllShadowing' }[which];
        const press = Object.assign({}, release);
        press[key] = which === 'all' ? (direction === 'open' ? 'FAEHRT_AUF' : 'FAEHRT_ZU') : 'TASTER_BETAETIGT';
        return this.operation(which === 'all' ? 'All shades' : which + ' shade',
            () => this.pulse('shades', 'sunblind', press, release, 170));
    }
    async focus(side) {
        if (side !== 'left' && side !== 'right') throw new Error('Choose a rear screen');
        this.require('rseLife');
        await this.signals.call(this.require('lifecycle'), 'requestRSE', {});
        await this.signals.set(this.require('lifecycle'), 'rseLock', 'FULL_ACCESS');
        await this.signals.set(this.require('lifecycle'), 'rseHmiMenu', true);
        await this.signals.set(this.require('rseLife'), 'focusIndicatorHMI', side === 'left' ? 'RSE_SELECTION_LEFT' : 'RSE_SELECTION_RIGHT');
    }
    screenFocus(side) { return this.operation('Rear screen selection', () => this.focus(side)); }
    async screenPower(side, on) {
        return this.operation('Rear ' + side + ' screen', async () => {
            if (on) {
                await this.signals.call(this.require('lifecycle'), 'requestRSE', {});
                await this.signals.call(this.require('lifecycle'), 'requestRSEEntertainmentMode', {
                    rseEntertainmentMode: side === 'left' ? 'ENTERTAINMENT_MODE_LEFT' : 'ENTERTAINMENT_MODE_RIGHT'
                });
            } else await this.signals.call(this.require('rseLife'), side === 'left' ? 'leaveEntertainmentModeLeft' : 'leaveEntertainmentModeRight', {});
        });
    }
    async screenDisplay(on) { return this.operation('Rear display', () => this.signals.set(this.require('rseDisplay'), 'displayState', on ? 'ON' : 'OFF')); }
    async screenBrightness(value) { return this.operation('Rear display brightness', () => this.signals.set(this.require('rseDisplay'), 'displayBrightness', Math.max(0, Math.min(100, value)))); }
    async remote(kind, key, side) {
        return this.operation('Rear remote', async () => {
            if (side === undefined) side = String(this.state.screens.focus).indexOf('RIGHT') >= 0 ? 'right' : 'left';
            await this.focus(side);
            for (let i = 0; i < 10 && !this.state.available.rseRemote; i++) await this.wait(200);
            return this.signals.call(this.require('rseRemote'), kind === 'direction' ? 'sendDirectionKey' : 'sendCommandKey', { keyValue: key });
        });
    }
}

module.exports = { RearControl, stage, blowerStage, active, rearTemperature };
