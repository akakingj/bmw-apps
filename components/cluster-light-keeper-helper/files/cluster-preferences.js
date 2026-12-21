'use strict';

function config(value) {
    const v = value || {};
    const pick = (list, x) => list.includes(x) ? x : list[0];
    return { enabled: v.enabled === true, feather: pick([40, 64, 96, 128], v.feather),
        speed: pick(['standard', 'bold', 'compact'], v.speed), x: pick([0, -24, 24], v.x),
        y: pick([0, -16, 16], v.y), health: v.health === true, dpf: v.dpf === true,
        regen: v.regen !== false };
}
module.exports = { config };
