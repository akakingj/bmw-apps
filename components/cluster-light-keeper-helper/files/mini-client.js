'use strict';
// Embedded verbatim in the verified green-light handler. Only a failure
// before writing any bytes permits the caller to use the local POC player.
function requestPoc(now, active) {
    return new Promise(resolve => {
        let socket, handedOff = false;
        try { socket = require('net').createConnection('/run/mgu-cluster-light-keeper-mini/clip.sock'); }
        catch (_) { return resolve('offline'); }
        let settled = false, claimed = false, data = '';
        const done = played => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            resolve(played ? 'playing' : handedOff ? 'unconfirmed' : 'offline');
        };
        let timer = setTimeout(() => done(false), 1800);
        socket.on('connect', () => {
            if (settled || !active()) return done(false);
            handedOff = true;
            try { socket.write(String(now)+'\n'); } catch (_) { done(false); }
        });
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
    return requestPoc(Date.now(), () => true).then(status => status === 'playing', () => false);
}

module.exports = {play, requestPoc};
