'use strict';
const net = require('net');
const SOCKET = '/run/mgu-cluster-light-keeper-dns/fix.sock';

const results = {
    healthy: 'BMW DNS works. Nothing changed.',
    fixed: 'BMW DNS restored for this session.',
    offline: 'BMW data path unavailable. Try later.',
    local: 'BMW local DNS is not responding.',
    unknown: 'Unrecognized DNS settings. No change.',
    busy: 'Store update in progress. Try later.',
    failed: 'DNS check failed. Try again.',
    reverted: 'DNS test failed. Changes undone.',
    uncertain: 'DNS not verified. Restart iDrive.',
    helper: 'Check the helper update and restart iDrive.'
};

function request() {
    return new Promise(resolve => {
        const socket = net.createConnection(SOCKET);
        let done = false, data = '', sent = false;
        const timer = setTimeout(()=>finish(sent ? 'uncertain' : 'helper'), 16500);
        function finish(code) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            socket.destroy();
            resolve(Object.prototype.hasOwnProperty.call(results,code) ? code : 'uncertain');
        }
        socket.on('connect', () => {
            sent = true;
            socket.write('fix ' + Date.now() + '\n');
        });
        socket.on('data', chunk => {
            data += chunk.toString('ascii');
            if (data.length > 32) return finish('uncertain');
            if (data.includes('\n')) finish(data.trim());
        });
        socket.on('error', () => finish(sent ? 'uncertain' : 'helper'));
        socket.on('close', () => finish(sent ? 'uncertain' : 'helper'));
    });
}
module.exports = {request, results};
