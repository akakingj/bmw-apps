'use strict';

const assert = require('assert');
const { Canvas } = require('../kit/runtime/canvas');
const { drawCluster, drawHud, drawIcon } = require('../components/cluster-light-keeper-helper/files/regen-display');

function render(w, h, draw, state) {
    const cv = new Canvas(w, h);
    cv.clear();
    const text = cv.text.bind(cv);
    cv.strings = [];
    cv.text = (s, x, y, px, colour, opts) => {
        const width = text(s, x, y, px, colour, opts);
        const left = opts.align === 'center' ? x - width / 2 : x;
        assert(left >= 0 && left + width <= w, 'Truncated reading: ' + s);
        cv.strings.push(s);
    };
    draw(cv, state);
    return cv;
}

function orange(cv) {
    let count = 0;
    for (let i = 0; i < cv.d.length; i += 4) {
        const p = cv.d;
        if (p[i] > 225 && p[i + 1] > 105 && p[i + 1] < 160 && p[i + 2] < 95 && p[i + 3] > 128) count++;
    }
    return count;
}

for (const label of ['Requested', 'Active', 'Complete']) {
    const state = { notice: label.toLowerCase(), active: label === 'Active' };
    const bar = render(460, 72, drawCluster, state);
    assert.deepStrictEqual(bar.strings, ['DPF', 'Regeneration ' + state.notice]);
    assert.strictEqual(orange(bar) > 0, state.active);
    const wide = render(278, 46, drawHud, state);
    const narrow = render(150, 46, drawHud, state);
    assert.deepStrictEqual(narrow.strings, ['DPF REGENERATION', label]);
    assert.strictEqual(orange(narrow) > 0, state.active);
    // A shifted navigation map can squeeze the HUD data row. All its pixels
    // should still fit, centred, with no truncation of the symbol or letters.
    for (let y = 0; y < wide.h; y++) {
        for (let x = 0; x < wide.w; x++) {
            const u = x - (wide.w - narrow.w) / 2;
            const alpha = wide.d[(y * wide.w + x) * 4 + 3];
            const actual = u < 0 || u >= narrow.w ? 0 : narrow.d[(y * narrow.w + u) * 4 + 3];
            assert(Math.abs(alpha - actual) <= 1, 'Shifted or clipped HUD glyph'); // allow rounding in the atlas sampler
        }
    }
}
for (const draw of [drawCluster, drawHud]) {
    for (const state of [null, { active: true, notice: null }, { notice: 'unknown' }])
        assert(render(460, 72, draw, state).d.every(v => !v), 'An expired or invalid notice must leave no banner');
}
for (const [w, h] of [[44,40], [30,30]]) {
    const icon = render(w, h, drawIcon);
    assert(orange(icon) > 55, 'Missing active filter glyph');
    assert.strictEqual(icon.strings.length, 0);
    if (w === 30) assert.strictEqual(icon.d[3], 0, 'No backplate on HUD');
}
console.log('DPF banners and persistent icons fit cluster and HUD data rows.');
