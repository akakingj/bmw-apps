'use strict';
const net = require('net');
const SOCKET = '/run/mgu-cluster-light-keeper-dns/fix.sock';

const results = {
    override: 'AdGuard overrides BMW DNS.',
    missing: 'BMW DNS server is missing.',
    both: 'AdGuard active. BMW DNS server missing.',
    changed: 'DNS settings changed. Check again.',
    healthy: 'BMW DNS works. Nothing changed.',
    fixed: 'BMW DNS restored for this session.',
    offline: 'Update the background check.',
    nolink: 'No network link to the BMW modem.',
    address: 'Unexpected BMW network address.',
    refused: 'BMW DNS refused the lookup.',
    timeout: 'BMW DNS timed out.',
    unreachable: 'BMW DNS server unreachable.',
    noanswer: 'No address from BMW DNS.',
    localonly: 'Local DNS works. BMW path unverified.',
    system: 'iDrive system lookup failed.',
    local: 'BMW local DNS is not responding.',
    unknown: 'Unrecognized DNS settings. No change.',
    busy: 'Store update in progress. Try later.',
    failed: 'DNS check failed. Try again.',
    reverted: 'DNS test failed. Changes undone.',
    uncertain: 'DNS not verified. Restart iDrive.',
    helper: 'Check the helper update and restart iDrive.'
};

function repairable(code) {
    return ['override', 'missing', 'both'].includes(code);
}

const labels = {
    ok:'OK', refused:'DNS refused', connrefused:'Connection refused', timeout:'Timed out',
    unreachable:'Unreachable', nolink:'No modem link', address:'Unexpected modem IP',
    noanswer:'No address', servfail:'DNS server failure', notfound:'Name not found',
    temporary:'Temporary failure', error:'Check failed', skipped:'Not tested',
    invalid:'Invalid destination', blocked:'Access denied', reset:'Connection reset', closed:'Closed'
};
const known = (obj,k) => typeof k==='string' && Object.prototype.hasOwnProperty.call(obj,k);
function parseReport(text) {
    try {
        const r = JSON.parse(text);
        if (!r || !known(results,r.result)) return null;
        for (const s of [r.weather,r.rtti]) {
            if (!s || !['remote','loopback','system','tcp'].every(key=>known(labels,s[key]))) return null;
        }
        return r;
    } catch (_) { return null; }
}
function summary(report) {
    const {result, weather:w, rtti:r} = report;
    if (repairable(result) || ['unknown','changed','failed','busy'].includes(result)) return results[result];
    if (w.system !== 'ok' || r.system !== 'ok') return 'iDrive lookup failed. See results.';
    if (w.tcp !== 'ok' && r.tcp !== 'ok') return 'Both server checks failed.';
    if (w.tcp !== 'ok') return 'Weather: '+labels[w.tcp]+'. RTTI reachable.';
    if (r.tcp !== 'ok') return 'RTTI: '+labels[r.tcp]+'. Weather reachable.';
    if ([w,r].some(s=>s.remote!=='ok' || s.loopback!=='ok')) return 'Servers reachable. DNS issue detected.';
    return 'Both servers reachable.';
}

function request(action = 'check', issue) {
    if (action !== 'check' && !(action === 'fix' && repairable(issue))) return Promise.resolve('failed');
    const command = action === 'fix' ? 'fix ' + issue : 'services';
    const incomplete = action === 'fix' ? 'uncertain' : 'failed';
    return new Promise(resolve => {
        const socket = net.createConnection(SOCKET);
        let done = false, data = '', sent = false;
        const timer = setTimeout(()=>finish(sent ? incomplete : 'helper'), 16500);
        function finish(code) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            socket.destroy();
            if (action === 'check' && code[0] === '{') return resolve(parseReport(code) || incomplete);
            resolve(known(results,code) ? code : incomplete);
        }
        socket.on('connect', () => {
            sent = true;
            socket.write(command + ' ' + Date.now() + '\n');
        });
        socket.on('data', chunk => {
            data += chunk.toString('ascii');
            if (data.length > 512) return finish(incomplete);
            if (data.includes('\n')) finish(data.trim());
        });
        socket.on('error', () => finish(sent ? incomplete : 'helper'));
        socket.on('close', () => finish(sent ? incomplete : 'helper'));
    });
}
// Ask once per tap. Only the BMW device is evidence about ConnectedDrive.
const ACM = 'de.bmw.infotainment.telematic.acm.ACM';
const statusNames = ['UNKNOWN','NO_DEVICE','DISCONNECTED','CONNECTED','ECALL'];
const networks = ['UNKNOWN','GSM','GSM_COMPACT','UMTS','GSM_EDGE','UMTS_HSDPA','UMTS_HSUPA','UMTS_HSPA','LTE','FIVE_G'];
function label(names, v) {
    const n = v && typeof v === 'object' ? (v.value === undefined ? v._value : v.value) : v;
    return Number.isInteger(n) ? names[n] : n;
}
function modemLabel(s) {
    if (!s || label(['BMW','CUSTOMER'],s.device) !== 'BMW') return 'BMW mobile data: unknown';
    const status = label(statusNames,s.status);
    const network = label(networks,s.technology);
    const name = {NO_DEVICE:'no device',DISCONNECTED:'disconnected',CONNECTED:'connected',ECALL:'emergency call'}[status];
    if (!name) return 'BMW mobile data: unknown';
    const tech = networks.includes(network) && network !== 'UNKNOWN' ?
        '  /  '+(network==='FIVE_G'?'5G':network.replace('_',' ')) : '';
    return 'BMW mobile data: '+name+tech;
}

async function mobile(signals) {
    let timer;
    async function read() {
        const proxy = await signals.proxy(ACM,'1');
        try { return modemLabel(await proxy.getValue('dataConnectionStatus',1100)); }
        finally { if (proxy.shutdown) await proxy.shutdown(); }
    }
    try {
        return await Promise.race([read(),new Promise(resolve=>{
            timer=setTimeout(()=>resolve(modemLabel(null)),1900);
        })]);
    } catch (_) { return modemLabel(null); }
    finally { clearTimeout(timer); }
}
module.exports = {labels, summary, request, repairable, results, mobile, modemLabel};
