'use strict';

// Compiled into the verified GreenLight handler as well as used by Test gong.
// No closures: the background check never loads code from a vehicle app.
module.exports = function pocRequest(handle) {
    return {location:0, identifier:208, handle, duration:'SINGLE', type:'POC', distance:0, angle:0};
};
