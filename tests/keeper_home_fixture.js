'use strict';
// Supply the packaged artwork loader to UI simulations using the source tree.
const root = require('path').resolve(__dirname, '../apps/cluster_light_keeper');
const art = require('../kit/runtime/artwork');
const g12 = art.open(root,'g12',0x435a000);
g12.tour = art.open(root,'tour',0x435b000);
require(root+'/vehicle-map').attach(g12,art.open(root,'map',0x435c000));
module.exports = {'./wheel-motion':require(root+'/wheel-motion'), './home':require(root+'/home'), './g12':g12};
