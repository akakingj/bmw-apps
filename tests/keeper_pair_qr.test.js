'use strict';

const assert = require('assert');
const crypto = require('crypto');
const {Recorder, play} = require('../kit/runtime/record');
const {Canvas} = require('../kit/runtime/canvas');
const qr = require('../apps/cluster_light_keeper/pair-qr');

// Independently decoded with ZXing-C++ at native size and scaled to 1280 px.
// The 190-byte HTTPS fixture encodes as version 10-M (57 modules + two quiet zones).
const url = ('https://example.invalid/link#'+'W305hqD7EnKFPIjsZ-J4tzx_Ok'.repeat(12)).slice(0,190);
const expected = '1c567891cd97c400ab0ba28fdfa9c13f0f7497ec2b7828463fe80185862a5e92';
function sample(code, side) {
    const cv = new Recorder(1600,520);
    assert(qr.draw(cv,code,1240,260,side));
    assert(cv.words().byteLength < 24576, 'QR should leave room for the rest of the page');
    const canvas = new Canvas(1600,520).clear('#0c0d0e');
    play(cv.words(),canvas);
    const step = Math.floor(side/65), first = Math.round(-65*step/2)+Math.floor(step/2);
    const modules = [];
    for (let y=0;y<65;y++) for (let x=0;x<65;x++) {
        const pixel = (260+first+y*step)*canvas.w + 1240+first+x*step;
        const value = canvas.d[4*pixel];
        if (x<4 || y<4 || x>=61 || y>=61) assert.strictEqual(value,255,'quiet zone');
        modules.push(value);
    }
    return crypto.createHash('sha256').update(Buffer.from(modules)).digest('hex');
}
assert.strictEqual(sample(url,390),expected);
assert.strictEqual(sample(url,365),expected,'resize the cached code');
assert.notStrictEqual(sample(url.slice(0,-1)+'!',390),expected,'new session must replace the old code');
qr.clear();
const empty = new Recorder(1600,520);
for (const value of [null,'','http://example.invalid/',url.repeat(2)]) {
    assert.strictEqual(qr.draw(empty,value,1240,260,390),false);
}
assert.strictEqual(empty.n,0);
console.log('THE 7 pairing QR: offline matrix, scaling, quiet zone, redraw and recorder budget passed.');
