'use strict';

// Draw only in the info bar / HUD data row provided by Cluster Functions.
// No driver warning class, display claims, timers or diagnostic traffic here.
const WHITE = '#f2f5f8', ORANGE = '#ff843d';
const NOTICES = {
    requested: { label: 'Requested', colour: '#92ccff', badge: '#163047' },
    active: { label: 'Active', colour: ORANGE, badge: '#432616' },
    complete: { label: 'Complete', colour: '#76e5a5', badge: '#16372b' },
};
const CENTRE = { font: 'bold', literal: true, align: 'center' };

// Sporting the same filter symbol as the DPF overview. Keep the ports open
// and the dots separated even at the 26 pixel size of the HUD.
function filter(cv, x, y, width) {
    const k = width / 48, stroke = Math.max(1.6, 3 * k);
    for (const sign of [-1, 1]) {
        const a = y + sign * 4 * k, b = y + sign * 12 * k;
        cv.polyline([[x - 23*k, a], [x - 17*k, a], [x - 12*k, b], [x + 12*k, b],
            [x + 17*k, a], [x + 23*k, a]], stroke, ORANGE);
        const edge = x + sign * 12 * k;
        cv.line(edge, y - 12*k, edge, y + 12*k, stroke, ORANGE);
    }
    for (const col of [-7, 0, 7]) {
        for (const row of [-6, 0, 6]) cv.circle(x + col*k, y + (row + (col === 0 ? 1 : 0))*k, 1.8*k, ORANGE);
    }
}

function drawIcon(cv) {
    // Backplate for map contrast, transparent on the smaller HUD layer.
    if (cv.w >= 40) cv.roundRect(0, 0, cv.w, cv.h, 8, [9, 12, 17, 222]);
    filter(cv, cv.w / 2, cv.h / 2, Math.min(38, cv.w - 4, cv.h * 0.9));
}

function notice(state) {
    return state && Object.prototype.hasOwnProperty.call(NOTICES, state.notice) ? NOTICES[state.notice] : null;
}

function drawCluster(cv, state) {
    const item = notice(state);
    if (!item) return;
    cv.roundRect(0, 0, cv.w, cv.h, 12, [9, 12, 17, 242]);
    cv.strokeRoundRect(1, 1, cv.w - 2, cv.h - 2, 11, 1, [198, 211, 228, 100]);
    cv.roundRect(16, 12, 84, cv.h - 24, 6, item.badge);
    cv.text('DPF', 58, 46, 29, item.colour, CENTRE);
    cv.text('Regeneration ' + item.label.toLowerCase(), 119, 47, 32, WHITE, { font: 'label', literal: true });
    if (state.notice === 'active') filter(cv, cv.w - 42, cv.h / 2, 38);
}

function drawHud(cv, state) {
    const item = notice(state);
    if (!item) return;
    const cx = cv.w / 2, active = state.notice === 'active';
    // Match the native two-line reading. Centre the glyph and value together
    // under the title so an offset HUD map can leave just 150 px available.
    cv.text('DPF REGENERATION', cx, 14, 14, '#8d98a3', CENTRE);
    if (active) filter(cv, cx - cv.textWidth(item.label, 28, CENTRE) / 2 - 4, 30, 26);
    cv.text(item.label, cx + (active ? 17 : 0), 40, 28, WHITE, CENTRE);
}

module.exports = { drawCluster, drawHud, drawIcon };
