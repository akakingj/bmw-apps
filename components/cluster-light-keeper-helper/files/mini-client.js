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
        let timer = setTimeout(() => done(claimed), 1800);
        socket.on('connect', () => socket.write(String(now)+'\n'));
        socket.on('data', chunk => {
            data += chunk.toString('ascii');
            if (data.length > 32) return done(claimed);
            let end;
            while ((end = data.indexOf('\n')) >= 0) {
                const word = data.slice(0,end);
                data = data.slice(end+1);
                if (word === 'OK' || (word === 'HOLD' && claimed)) return done(true);
                if (word === 'NO') return done(false);
                if (word === 'TRY' && !claimed) {
                    claimed = true;
                    clearTimeout(timer);
                    // A request sent to the player can succeed even if its reply is lost.
                    timer = setTimeout(() => done(true), 1450);
                }
            }
        });
        socket.on('error', () => done(claimed));
        socket.on('close', () => done(claimed));
    });
}

function play(fallback) {
    return request().catch(() => false).then(played => played || fallback());
}

module.exports = {play};
