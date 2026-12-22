'use strict';

// Fixed ID7 ConnectedDrive checks. The client supplies neither paths nor
// DNS addresses; the request runs once, never on a timer or at startup.
const fs = require('fs');
const os = require('os');
const cp = require('child_process');
const dns = require('dns');
const HOST = 'cdp.prod.cd-emea.bmw';
const LOCAL = '127.0.0.1';
const BMW = '160.48.199.226';
const CONF = '/etc/resolv.conf';
const UPSTREAM = '/var/volatile/resolv.conf';
const DIR = '/run/mgu-cluster-light-keeper-dns';
const SOCKET = DIR + '/fix.sock';
const LOCK = '/var/opt/mgu-deploy/lock';
const localConfig = 'nameserver ' + LOCAL + '\n';
const upstreamConfig = 'nameserver ' + BMW + '\n';
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));

function query(server) {
    return new Promise(resolve => {
        const resolver = new dns.Resolver();
        resolver.setServers([server]);
        const timer = setTimeout(() => {
            resolve('timeout');
            if (resolver.cancel) resolver.cancel();
        }, 1400);
        resolver.resolve4(HOST, (err, ips) => {
            clearTimeout(timer);
            if (!err) return resolve(ips && ips.length ? 'ok' : 'noanswer');
            switch (err.code) {
            case 'EREFUSED': case 'ECONNREFUSED': return resolve('refused');
            case 'ETIMEOUT': case 'ETIMEDOUT': return resolve('timeout');
            case 'ENETUNREACH': case 'EHOSTUNREACH': return resolve('unreachable');
            default: return resolve('noanswer');
            }
        });
    });
}

// A new process must see the repair via the default resolver, not merely
// through an explicit query to BMW or the current process's resolver cache.
function systemLookup() {
    return new Promise(resolve => cp.execFile(process.execPath, ['-e',
        "require('dns').lookup(process.argv[1],4,(e,a)=>process.exit(e||!a?1:0))",HOST],
        {timeout:1800,killSignal:'SIGKILL'}, err => resolve(!err)));
}

function config(raw) {
    return raw.split(/\r?\n/).map(s=>s.replace(/#.*/,'').trim().replace(/\s+/g,' '))
        .filter(Boolean).join('\n');
}

async function repair(io, command = 'check') {
    if (io.busy()) return 'busy';
    const original = io.read(CONF);
    const setting = config(original);
    const local = setting === localConfig.trim();
    const knownOverride = setting === 'nameserver 94.140.14.14\nnameserver 94.140.15.15';
    if (!local && !knownOverride) return 'unknown';
    // The local resolver may work even when a direct DNS request is refused.
    // Retry once, including link discovery, before deciding whether to repair.
    let remote, loopback;
    for (let attempt=0; attempt<2; attempt++) {
        if (attempt) await io.wait(300);
        const link = io.link();
        [remote, loopback] = await Promise.all([
            link === 'ok' ? io.query(BMW) : link, io.query(LOCAL)
        ]);
        if (io.log) io.log('link='+link+' direct='+remote+' local='+loopback);
        if (remote === 'ok' && loopback === 'ok') break;
    }
    if (local && loopback === 'ok') {
        if (!await io.lookup()) return 'system';
        return remote === 'ok' ? 'healthy' : 'localonly';
    }
    if (remote !== 'ok') return remote;

    // Both actions probe the current state. Only apply the specific repair
    // the user reviewed, even if a different fault is now repairable.
    const missing = loopback !== 'ok';
    const upstream = missing ? io.read(UPSTREAM) : null;
    // Never replace a live lease or take over another modem's DNS.
    if (missing && upstream.trim()) return 'local';
    const issue = missing ? (knownOverride ? 'both' : 'missing') : 'override';
    if (command === 'check') return issue;
    if (command !== 'fix' && command !== 'fix ' + issue) return 'changed';

    const undo = [];
    let result = 'failed';
    try {
        if (missing) {
            undo.push(io.fill(upstream));
            let ready = false;
            for (const ms of [350, 1100, 1700]) {
                await io.wait(ms);
                if (await io.query(LOCAL) === 'ok') { ready = true; break; }
            }
            if (!ready) throw Error('Local DNS still offline');
        }
        if (knownOverride) undo.push(io.overlay(original));
        if (config(io.read(CONF)) !== localConfig.trim() || !await io.lookup())
            throw Error('System lookup failed');
        return 'fixed';
    } catch (e) {
        if (e.uncertain) result = 'uncertain';
        else if (undo.length) result = 'reverted';
        for (const restore of undo.reverse()) {
            try { restore(); } catch (_) { result = 'uncertain'; }
        }
        return result;
    }
}

function trusted(file) {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022) || st.size > 4096 ||
        fs.realpathSync(file) !== file || st.nlink !== 1) throw Error('Unexpected DNS file');
    return st;
}
function read(file) {
    trusted(file);
    return fs.readFileSync(file,'utf8');
}
function link() {
    const addresses = (os.networkInterfaces().vlan77 || []).filter(i=>i.family===4 || i.family==='IPv4');
    if (!addresses.length) return 'nolink';
    return addresses.some(i=>i.address==='160.48.199.225') ? 'ok' : 'address';
}
function available() {
    if (fs.existsSync(LOCK) || link() !== 'ok') throw Error('Vehicle network changed');
}
function replaceUpstream(from, to) {
    const st = trusted(UPSTREAM);
    const fd = fs.openSync(UPSTREAM,fs.constants.O_RDWR | fs.constants.O_NOFOLLOW);
    try {
        const current = fs.fstatSync(fd);
        if (st.ino !== current.ino || st.dev !== current.dev || fs.readFileSync(fd,'utf8') !== from)
            throw Error('DNS lease changed');
        const buf = Buffer.from(to);
        try {
            if (buf.length && fs.writeSync(fd,buf,0,buf.length,0)!==buf.length) throw Error('Short write');
            fs.ftruncateSync(fd,buf.length);
        } catch (e) { e.uncertain = true; throw e; }
    } finally { fs.closeSync(fd); }
}
function fill(original) {
    available();
    replaceUpstream(original,upstreamConfig);
    return () => replaceUpstream(upstreamConfig,original);
}

function mountTool(name,args) {
    const tool = ['/bin/','/usr/bin/'].map(d=>d+name).find(f=>fs.existsSync(f));
    if (!tool) throw Error('Mount tool unavailable');
    cp.execFileSync(tool,args,{timeout:1000,killSignal:'SIGKILL',stdio:'ignore'});
}

function overlay(original) {
    // Bind one fixed file until reboot. Never remount the system partition
    // writable, change the persistent file or stack on another file mount.
    const source = DIR + '/bmw.conf';
    const mounted = () => fs.readFileSync('/proc/self/mountinfo','utf8').split('\n')
        .some(line=>line.split(' ')[4]===CONF);
    if (!fs.existsSync(source)) fs.writeFileSync(source,localConfig,{flag:'wx',mode:0o444});
    if (read(source)!==localConfig || read(CONF)!==original || mounted()) throw Error('Resolver changed');
    available();
    const ours = () => {
        const a = fs.statSync(source), b = fs.statSync(CONF);
        return a.dev===b.dev && a.ino===b.ino;
    };
    const restore = () => {
        if (!ours()) throw Error('Resolver changed');
        mountTool('umount',[CONF]);
        if (read(CONF)!==original) throw Error('Original resolver not verified');
    };
    try {
        mountTool('mount',['-o','bind',source,CONF]);
        if (!ours()) throw Error('Bind failed');
    } catch (e) {
        try { if (ours()) restore(); } catch (_) { e.uncertain = true; }
        throw e;
    }
    return restore;
}

const io = { busy:()=>fs.existsSync(LOCK), link, read, query, lookup:systemLookup,
    fill, overlay, wait:delay, log:s=>console.error('ConnectedDrive DNS: '+s) };

function validRequest(line,now,version='0.6.24') {
    // A helper upgrade can precede the app upgrade. A bare fix must stop
    // working as soon as the client supports the two-step protocol.
    const legacy = ['0.6.16', '0.6.17', '0.6.18', '0.6.19'].includes(version);
    if (!legacy && !['0.6.20','0.6.21','0.6.22','0.6.23','0.6.24'].includes(version)) return false;
    const pattern = legacy ? /^fix (\d{13})\n$/ : /^(?:check|fix (?:override|missing|both)) (\d{13})\n$/;
    const match = pattern.exec(line);
    return !!match && Math.abs(now-Number(match[1])) < 3000;
}
function authorizedVersion() {
    const keeper = require('./keeper');
    const pkg = keeper.keeperPackage(keeper.locations('/var/opt'));
    const dir = fs.lstatSync(DIR), s = fs.lstatSync(SOCKET);
    const trustedSocket = pkg && dir.isDirectory() && dir.uid === 0 && !(dir.mode&0o022) &&
        fs.realpathSync(DIR)===DIR && s.isSocket() && (s.mode & 0o777)===0o600 && s.uid===pkg.uid;
    return trustedSocket && pkg.version || null;
}

if (require.main === module) {
    if (process.platform !== 'linux' || process.getuid() !== 0) throw Error('MGU helper only');
    let buf = '', started = false, closed = false;
    const timeout = setTimeout(()=>process.exit(1),2000);
    function finish(code) {
        console.error('ConnectedDrive DNS: ' + code);
        if (!closed) process.stdout.write(code+'\n',()=>process.exit(0));
        else process.exit(0);
    }
    process.stdin.on('end',()=>{closed=true;});
    process.stdin.on('error',()=>{closed=true;});
    process.stdout.on('error',()=>process.exit(1));
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
        if (started) return;
        buf += chunk;
        if (buf.length < 'fix override 0000000000000\n'.length && !buf.includes('\n')) return;
        clearTimeout(timeout);
        started = true;
        Promise.resolve().then(() => {
            if (!validRequest(buf, Date.now(), authorizedVersion())) return 'helper';
            return repair(io, buf.slice(0, buf.lastIndexOf(' ')));
        }).then(finish,()=>finish('failed'));
    });
}
module.exports = {repair, validRequest};
