'use strict';
const net = require('net');
const SOCKET = '/run/mgu-cluster-light-keeper-mini/clip.sock';

function request() {
    return new Promise(resolve => {
        const now = Date.now();
        const socket = net.createConnection(SOCKET);
        let settled = false, claimed = false, data = '';
        const done = played => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            resolve(played);
        };
        let timer = setTimeout(() => done(false), 1800);
        socket.on('connect', () => socket.write(String(now)+'\n'));
        socket.on('data', chunk => {
            data += chunk.toString('ascii');
            if (data.length > 32) return done(false);
            let end;
            while ((end = data.indexOf('\n')) >= 0) {
                const word = data.slice(0,end);
                data = data.slice(end+1);
                if (word === 'OK') return done(claimed && !data);
                if (word !== 'TRY' || claimed) return done(false);
                claimed = true;
                clearTimeout(timer);
                timer = setTimeout(() => done(false), 1450);
            }
        });
        socket.on('error', () => done(false));
        socket.on('close', () => done(false));
    });
}

// Old Cluster Functions patches supply a SAMPLE_GONG callback. Never call it:
// failure does not prove that the BMW player did not already sound the cue.
function play() {
    return request().catch(() => false);
}

module.exports = {play};
