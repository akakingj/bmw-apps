'use strict';

// One shared cache and renderer ID range for all Cockpit Tools pages.
const art = require('./kit/artwork');
module.exports = art.open(__dirname, 'g12', 0x435a000);
module.exports.tour = art.open(__dirname, 'tour', 0x435b000);
const map=art.open(__dirname,'map',0x435c000);
require('./vehicle-map').attach(module.exports,map);
