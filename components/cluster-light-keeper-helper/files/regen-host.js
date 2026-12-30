'use strict';

// Loaded inside Cluster Functions, with its own renderer, display preferences
// and diagnostic queue. No separate claims, process, audio or polling timer.
const draw = require('./regen-display');
const { create } = require('./regen-watch');
const CL = 'keeper-dpf-cluster', HU = 'keeper-dpf-hud', ROW = 'keeper-dpf-readings';
// The cluster retains hot/low cells after the timed warning banner ends.
const warning = item => item && (item.warn || item.hot || item.kind === 'tyrewarn' ||
    (item.kind === 'tyres' && item.low && item.low.length));

function attach({hud, diag, api, env, log, clock, layout, running}) {
    const original = hud._draw;
    if ([original, hud._layer, hud._drop, api.dataRect, api.drawData].some(f => typeof f !== 'function'))
        throw Error('Unsupported display interface');
    const watch = create({clock});
    let failed = false;
    function enabled() {
        const p = !failed && layout();
        if (!p || !p.regen) return false;
        const e = env();
        return !!(e.live && (e.cluster || e.hud));
    }
    const eligible = () => running() && enabled();
    function clear() {
        for (const id of [CL, HU, ROW]) hud._drop(id);
    }
    function disable() {
        failed = true;
        try { watch.stop(); clear(); } catch (_) {}
        if (log) log.warn('Keeper DPF alerts stopped; retaining normal readings');
    }
    function tick() {
        if (failed) return;
        try {
            watch.tick(diag, eligible);
        } catch (_) { disable(); }
    }

    function paint(items, want) {
        const state = watch.current(false);
        if (!state || !(state.notice || state.active)) return clear();
        const e = env(), go = hud.goWant || {}, data = (want && want.data) || [];
        if (e.priority || hud.panelPopup || hud.cr.quarantine || go.hud || go.cluster ||
            (items && items.some(warning)) || data.some(warning)) {
            watch.current(true);  // discard a preempted notice, don't replay it later
            return clear();
        }
        // Same renderer connection as HudOverlay.update when the owner has
        // enabled a surface but left that surface's ordinary readings empty.
        if (!hud.connected) { hud.connected = true; hud.cr.connect(); }
        const key = state.notice || 'icon';
        if (e.cluster && (!hud.panelAlone || items)) {
            const bar = hud.panelOnPanel ? (api.PANEL_BAR || {mid:962, bottom:590}) : {mid:544, bottom:454};
            const rect = state.notice ? {x:bar.mid - 230, y:bar.bottom - 72, w:460, h:72} :
                {x:bar.mid - 22, y:bar.bottom - (items ? 142 : 40), w:44, h:40};
            hud._layer(CL, rect, state.notice ? cv => draw.drawCluster(cv, state) : draw.drawIcon, key,
                {target:hud.panelOnPanel ? 'panel' : 'map', klass:'overlay', z:12, contend:!!hud.panelAlone});
            if (state.notice) hud.panelItems = null;
        } else hud._drop(CL);

        const r = e.hud && want && api.dataRect(want.map, want.arrowSize);
        if (r && r.w >= 150 && state.notice) {
            hud._drop(ROW);
            hud._layer(HU, r, cv => draw.drawHud(cv, state), key);
        } else if (r && state.active) {
            hud._layer(HU, {x:r.x, y:r.y + Math.round((r.h-30)/2), w:30, h:30}, draw.drawIcon, 'icon');
            // Return the regular data immediately beside the active icon. Keep
            // the speed, gear, turn arrows and map at their original positions.
            if (data.length && r.w >= 76) {
                const right = {x:r.x+36, y:r.y, w:r.w-36, h:r.h};
                hud._layer(ROW, right, cv => api.drawData(cv, 0, 0, right.w, data), JSON.stringify(data));
            } else hud._drop(ROW);
        } else {
            hud._drop(HU); hud._drop(ROW);
            return;
        }
        if (data.length) hud.want = Object.assign({}, want, {data:[]});
    }

    // Render in the host's normal draw pass, including calls between timer
    // ticks (e.g. traffic lights). Only substitute ordinary readings for that
    // pass; keep the latest real values for the next update.
    hud._draw = function () {
        const items = this.panelItems, want = this.want;
        try {
            if (!failed) {
                try { paint(items, want); }
                catch (_) { this.panelItems = items; this.want = want; disable(); }
            }
            return original.call(this);
        } finally { this.panelItems = items; this.want = want; }
    };
    return {enabled, tick, flags: () => !failed && watch.current(false)};
}

module.exports = { attach };
