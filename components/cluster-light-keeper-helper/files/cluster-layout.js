// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

// These functions are inserted into the verified full_map.js. Use the existing
// renderer's layers, cut-outs, fonts and pacing. Nothing runs alongside FullMap.
function keeperMove(rect, owner) {
    if (!owner.keeperX && !owner.keeperY) return rect;
    return Object.assign({}, rect, { x: rect.x + owner.keeperX, y: rect.y + owner.keeperY });
}

function keeperUpdate(owner, w, g) {
    const p = w.keeperLayout || {};
    // Camera feeds always retain their original host. Both the renderer and
    // app-side shade masks read the same width; map cut-outs remain untouched.
    g.feather = !w.cam && [64, 96, 128].indexOf(p.feather) >= 0 ? p.feather : MAP_FEATHER;
    if (g.feather !== MAP_FEATHER) g.key += ' feather=' + g.feather;

    const style = p.speed === 'bold' || p.speed === 'compact' ? p.speed : 'standard';
    if (owner.keeperStyle !== style) {
        owner._dropSpeedText();
        owner._drop('speed');
        owner._drop('speedshade');
        // Drop the text before its font so cluster-render can free the atlas.
        if (owner.speedFont) {
            owner.cr.drop(owner.speedFont.outline);
            owner.cr.drop(owner.speedFont.fill);
            owner.speedFont = null;
        }
        owner.keeperStyle = style;
    }

    const x = !w.alert && (p.x === -24 || p.x === 24) ? p.x : 0;
    const y = !w.alert && (p.y === -16 || p.y === 16) ? p.y : 0;
    if (owner.keeperX !== x || owner.keeperY !== y) {
        // Image and effect rectangles are fixed when created. Move the shade's
        // contents inside its original bounds, never into BMW's gear window.
        ['widget', 'pvals', 'pbar0', 'pbar1', 'timeline', 'tbar'].forEach((n) => owner._drop(n));
        owner.glow = owner.wlast = owner.drawn = null;
        owner.keeperX = x;
        owner.keeperY = y;
    }
}

// Reuse upstream's digit measurement, outline, text and bitmap paths per style.
// The two alternatives fit three advances plus padding inside NUM_RIGHT (152px).
// Heavy's extra ink is confined to the digit, not the unit or the speed line.
function keeperDigits(NUM_SIZE, heavy) {
    function ink(border) {
        return function (cv, ch, x, y, size, color, opt) {
            if (border) outlined(cv, ch, x, y, size, color, opt);
            else cv.text(ch, x, y, size, color, opt);
            if (!heavy) return;
            const faceOpt = border ? face(ch, Object.assign({ literal: true }, opt)) : opt;
            cv.text(ch, x - 1, y, size, color, faceOpt);
            cv.text(ch, x + 1, y, size, color, faceOpt);
        };
    }
    const atlasDigit = ink(false), canvasDigit = ink(true);
    /* upstream digits */
    return { digitW, speedFonts, drawSpeed };
}

function transform(sourceText) {
    let source = sourceText;
    function once(anchor, replacement) {
        const at = source.indexOf(anchor);
        if (at < 0 || source.lastIndexOf(anchor) !== at) throw new Error('Unrecognised full_map.js: ' + anchor);
        source = source.slice(0, at) + replacement + source.slice(at + anchor.length);
    }

    const begin = source.indexOf('let digitWidth = null;');
    const cached = source.includes('const g = this.geomOf;');
    // 0.15.1 kept the geometry cache and M fonts but removed widget scaling.
    const scaled = source.includes('smaller(WIDGET_RECT, small)');
    const end = source.indexOf(cached ? "/* The assistance's symbols" : '/* The steering wheel symbol', begin);
    if (begin < 0 || end <= begin || source.includes('function keeperUpdate(')) {
        throw new Error('Unrecognised or patched full_map.js');
    }
    const digits = source.slice(begin, end);
    once(digits, keeperDigits.toString().replace('/* upstream digits */', () => digits) + '\n' +
        'const keeperStyles = { standard: keeperDigits(NUM_SIZE, false), bold: keeperDigits(80, true), compact: keeperDigits(74, false) };\n' +
        'const { speedFonts, drawSpeed } = keeperStyles.standard;\n');
    once('cv.text(c.ch, x + SPEED_PAD', 'atlasDigit(cv, c.ch, x + SPEED_PAD');
    once('outlined(cv, ch, NUM_RIGHT', 'canvasDigit(cv, ch, NUM_RIGHT');
    once('function speedDark(n)', "function speedDark(n, style = 'standard')");
    if (cached) {
        once('MLOOK.NUM_RIGHT - n * digitW(new Canvas(1, 1))',
            'MLOOK.NUM_RIGHT - n * keeperStyles[this.keeperStyle].digitW(new Canvas(1, 1))');
        once('outlined(cv, ch, MLOOK.NUM_RIGHT', 'canvasDigit(cv, ch, MLOOK.NUM_RIGHT');
        once("'speed' + [n, !!setup", "'speed' + [this.keeperStyle, n, !!setup");
    }
    once('n * digitW(new Canvas(1, 1))', 'n * keeperStyles[style].digitW(new Canvas(1, 1))');
    once('[speedDark(n)]', '[speedDark(n, this.keeperStyle)]');
    once('const f = speedFonts();', 'const f = keeperStyles[this.keeperStyle].speedFonts();');
    once('(cv) => drawSpeed(cv, w)', '(cv) => keeperStyles[this.keeperStyle].drawSpeed(cv, w)');

    once('class FullMap {', keeperMove.toString() + '\n' + keeperUpdate.toString() + '\nclass FullMap {');
    // 0.13 caches geometry. Do not append the blend width to the same key
    // each frame or mutate the previous host before its key is compared.
    const geom = cached ? 'const g = this.geomOf;' : 'const g = mapGeom(w.signs, w.edge, w.bites);';
    once(geom, (cached ? 'const g = Object.assign({}, this.geomOf);' : geom) + '\n        keeperUpdate(this, w, g);');
    once('smooth(MAP_FEATHER, -roundBox', 'smooth(g.feather || MAP_FEATHER, -roundBox');
    once('S.bite_feather || MAP_FEATHER', 'S.bite_feather || g.feather || MAP_FEATHER');
    once("target: 'map', feather: MAP_FEATHER", "target: 'map', feather: this.geom.feather");

    // Widget artwork uses local coordinates. Translate only panel placements,
    // including the two GPU power bars and the separately paced song layers.
    for (const [prefix, rect] of [
        ["_paced('widget', WIDGET_HZ, ", scaled ? 'smaller(WIDGET_RECT, small)' : 'WIDGET_RECT'],
        ["_paced('pvals', POWER_HZ, ", scaled ? 'smaller(POWER_VALUES, small)' : 'POWER_VALUES'],
        ["_layer('timeline', ", 'TIME_NUM'],
        ["_layer('tbar', ", 'TIME_BAR']
    ]) once(prefix + rect, prefix + 'keeperMove(' + rect + ', this)');
    if (scaled) {
        // Offsets are panel pixels: move each layer after the host scales it.
        const band = 'smaller({ x: WIDGET_RECT.x + box.x, y: WIDGET_RECT.y + box.y, w: box.w, h: box.h }, o)';
        once(band, 'keeperMove(' + band + ', this)');
        once('function glowCells(cv, rects, o)', 'function glowCells(cv, rects, o, owner = {})');
        once('to = smaller(WIDGET_RECT, o)', 'to = keeperMove(smaller(WIDGET_RECT, o), owner)');
        once('glowCells(from, extra, small)', 'glowCells(from, extra.map((r) => keeperMove(r, this)), small, this)');
        return source;
    }
    once('x: WIDGET_RECT.x + box.x, y: WIDGET_RECT.y + box.y',
        'x: WIDGET_RECT.x + this.keeperX + box.x, y: WIDGET_RECT.y + this.keeperY + box.y');
    once('function glowCells(cv, rects)', 'function glowCells(cv, rects, widget = WIDGET_RECT)');
    once('ox = WIDGET_RECT.x - R.x, oy = WIDGET_RECT.y - R.y', 'ox = widget.x - R.x, oy = widget.y - R.y');
    once('glowCells(from, extra)', 'glowCells(from, extra.map((r) => keeperMove(r, this)), keeperMove(WIDGET_RECT, this))');
    return source;
}

module.exports = { transform };
