'use strict';

// Temporary, foreground-only listeners. Never replay a command on application
// launch or subscribe the Keeper background helper to seat services.
const MMI = 'statusRequestMMIDisplay';
const EMPTY = v => v && v.statusSeatOccupyingPS === 'SITZ_NICHT_BELEGT';
const STILL = v => v && v.speedVehicleCentreOfGravity === 0;
const PASSENGER = ['BFS'];
const REAR = ['BFSH', 'CAPTAINS_CHAIR_GRUPPE'];

function passengerMemory(slot, action) {
    // The front-right field is PSS (BFS), not the right rear seat's PSSR (BFSH).
    const v = {};
    for (const axis of ['LongitudinalPosition', 'Height', 'BackrestAngle', 'Tilt',
        'Footrest', 'Depth', 'BackrestHead', 'Headrest']) {
        v['operationFunctionAdjustment' + axis + 'PSS'] = 'KEINE_AKTION';
    }
    v.operationFunctionSleepingPositionButtonPSS = 'KEINE_AKTION';
    v.operationFunctionResetButtonPSS = 'KEINE_AKTION';
    v.operationFunctionMemoryButtonPSS = action === 'recall' ? 'TASTE_' + slot + '_GEDRUECKT' : 'KEINE_AKTION';
    v.storeEventMemoryPSS = action === 'save' ? 'M' + slot + '_SPEICHERN' : 'KEINE_AKTION';
    v.selectionSittingPositionMemoryPSS = 'BFS';
    v.requesterSittingPositionMemoryPSS = 'HMI';
    return v;
}

class LoungeMemory {
    constructor(rear, slot) {
        this.rear = rear;
        this.slot = slot;
        this.sources = [];
        this.request = rear.request;
        this.reports = [];
        this.pending = null;
        this.armed = false;
    }

    stop(reason) {
        if (this.armed && this.request === this.rear.request) this.rear.cancel(reason);
    }

    async subscribe(iface, field, handler) {
        const {signals, log} = this.rear;
        this.rear.check();
        // watch({}) avoids injecting initial/cached reads as new BMW events.
        const sub = await signals.watch('de.bmw.infotainment.' + iface, '1', {}, log);
        this.sources.push(sub);
        if (!sub.proxy) return null;
        this.rear.check();
        try {
            await signals.on(sub.proxy, field, handler, log);
        } catch (_) { return null; }
        return sub;
    }

    async open() {
        this.speed = await this.subscribe('vehicle.Vehicle2', 'statusCarSpeed2', v => {
            if (!STILL(v)) this.stop('Lounge stopped. Keep the vehicle stationary.');
        });
        this.occupancy = await this.subscribe('vehicle.CDS2', 'statusSeatOccupancy', v => {
            if (!EMPTY(v)) this.stop('Lounge stopped. Check the front passenger seat.');
        });
        for (const service of ['misc.ComfortFunction2', 'misc.SeatFunction']) {
            const report = { last: null };
            report.sub = await this.subscribe(service, MMI, v => this.receive(report, v));
            if (report.sub) this.reports.push(report);
        }
        this.rear.check();
        const ready = () => this.speed && this.speed.available && this.occupancy && this.occupancy.available &&
            this.reports.some(r => r.sub.available);
        for (let i=0; i<10 && !ready(); i++) await this.rear.wait(100);
        if (!ready()) throw new Error('BMW passenger memory or safety readings unavailable. No seat movement requested.');
        this.request.guard = ready;
        this.armed = true;
        await this.checkClear();
    }

    async close() {
        this.armed = false;
        this.pending = null;
        this.request.guard = null;
        for (const sub of this.sources) await sub.shutdown();
    }

    async checkClear() {
        this.rear.check();
        const read = (sub, field) => sub.proxy.getValue(field, 1000).catch(() => null);
        const [speed, seat] = await Promise.all([
            read(this.speed, 'statusCarSpeed2'), read(this.occupancy, 'statusSeatOccupancy')
        ]);
        this.rear.check();
        if (!STILL(speed)) throw new Error('Lounge needs a confirmed standstill.');
        if (!EMPTY(seat)) throw new Error('BMW must confirm the front passenger seat is empty.');
    }

    receive(report, v) {
        const p = this.pending;
        const code = v && v.statusSelectionPopUp;
        const sender = v && v.iDSenderInquiryMMIDisplay;
        const key = sender + ':' + code;
        const changed = report.last !== key;
        report.last = key;
        if (!this.armed || !changed || !p || !report.valid || !report.sub.available ||
            !p.senders.includes(sender) || v.statusDirectionOperationRequest !== 'HMI') return;
        if (/ABGEBROCHEN|KEINE_POSITION_HINTERLEGT|NICHT_ANGEFAHREN|BLOCKED|EINGESCHRAENKT/.test(code)) {
            this.stop('BMW stopped the adjustment. Check seat clearance and memory M' + this.slot + '.');
        } else if (p.expected === code) {
            p.confirmed = true;
        }
    }

    async confirm(senders, expected, issue, timeout, failure) {
        // Read a baseline before the pulse. A retained popup, getter response
        // or notification about another seat/slot is not a new acknowledgement.
        await Promise.all(this.reports.map(async r => {
            r.valid = false;
            if (!r.sub.available) return;
            try {
                const v = await r.sub.proxy.getValue(MMI, 900);
                if (!v || !v.statusSelectionPopUp) return;
                this.receive(r, v);
                r.valid = true;
            } catch (_) { /* A second service can provide the same confirmation. */ }
        }));
        this.rear.check();
        if (!this.reports.some(r => r.valid && r.sub.available)) {
            throw new Error('BMW seat confirmation unavailable. Check passenger memory M' + this.slot + '.');
        }
        await this.checkClear();
        const p = this.pending = {senders, expected, confirmed: false};
        try {
            await issue();
            for (let t=0; t<timeout && !p.confirmed; t+=100) await this.rear.wait(100);
            this.rear.check();
            if (!p.confirmed) throw new Error(failure);
        } finally { this.pending = null; }
    }

    passenger(action) {
        const save = action === 'save', n = this.slot;
        const name = 'Passenger M' + n;
        return this.confirm(PASSENGER, 'MEMORYPOSITION_' + n + (save ? '_GESPEICHERT' : '_ERREICHT'),
            () => this.rear.pulse('comfort', 'seatAdjustmentPS', passengerMemory(n, action), passengerMemory(n, 'release'), 300),
            save ? 4000 : 32000, save ? name + ' save not confirmed. Lounge did not start.' :
                name + ' return not confirmed. Check the seat before retrying.');
    }

    resetRear() {
        return this.confirm(REAR, 'RESETPOSITION_ERREICHT', () => this.rear.pulseRearSeatButton('right', 'reset'),
            32000, 'Rear reset not confirmed. Passenger M' + this.slot + ' was not recalled.');
    }
}

module.exports = { LoungeMemory };
