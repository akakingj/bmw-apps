'use strict';

// THE 7 → Cluster → Green light gong. No app, file, PID or executable
// is accepted from a client. MainApp owns the relaunch. Never start a
// second copy manually, terminate the manager, or touch vehicle services.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const keeper = require('./keeper');
const p = keeper.locations('/var/opt');
const dir = '/run/mgu-cluster-light-keeper-restart';
const socket = dir+'/restart.sock';
const cooldown = dir+'/last';
const main = '/usr/lib/oap-mainapp/src/main.js';
const management = '/usr/lib/oap-mainapp/src/AppManagement/AppManagement.js';
const checker = '/var/opt/app-privacy/current/patch_mainapp.js';
// Published Store checks inspected for ID7 recovery and read-only check.
const checks = {
    '1.8.1':'a6b398dc22455aa0953b9f7662101f382bb24c69f3b20eee2bf6ceed7da2d40d',
    '1.8.2':'abc46b658e241844416d3a3e14e30d6fadbd49afafb29d0930e9b3e4e33ac3b4',
    '1.8.3':'1a995d2d0ed77f7263961527cf613796447a1d31f7f3e737ceff54844439c7a4',
    '1.8.4':'7156b8b8ce788c4aac79c0a2177fe52724ab465bc5e4bf2d39cfd85596407d81',
    '1.8.5':'0cf46519e7618d36cbaa6084d6a1547fd19a697c920edb26d2022d678c6d080c'
};
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
function mono() {
    const t = process.hrtime();
    return t[0]*1000+t[1]/1e6;
}
function need(value, reason='GUARD') {
    if (!value) throw Object.assign(Error(reason), {reason});
}
function unpack(file) {
    return JSON.parse(keeper.fileSnapshot(file,128*1024).raw.toString('utf8'));
}
function stamp(file) {
    const s = fs.lstatSync(file);
    need(s.isFile() && s.uid===0 && !(s.mode&0o022) && s.size>0);
    return [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
}
// Process start ticks disambiguate PID reuse. Never record the remainder
// of the app command line, which can include vehicle-specific parameters.
function identity(pid, uid, script) {
    try {
        if (!Number.isSafeInteger(pid) || pid<=1 || pid===process.pid) return null;
        const root = '/proc/'+pid+'/';
        const stat = fs.readFileSync(root+'stat','utf8');
        const fields = stat.slice(stat.lastIndexOf(')')+2).split(' ');
        const ticks = Number(fields[19]);
        if (!Number.isSafeInteger(ticks) || ticks<=0 || !['R','S','D'].includes(fields[0])) return null;
        const ids = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$/m.exec(fs.readFileSync(root+'status','utf8'));
        if (!ids || ids.slice(1).some(n=>+n!==uid)) return null;
        const args = fs.readFileSync(root+'cmdline','utf8').split('\0');
        if (path.basename(args.shift())!=='node') return null;
        while (args.length && args[0][0]==='-') {
            if (['--require','-r'].includes(args.shift())) args.shift();
        }
        const file = args[0];
        if (!file || (file[0]==='/'?file:path.resolve(fs.readlinkSync(root+'cwd'),file))!==script) return null;
        if (stat.split(' ')[0]!==String(pid)) return null;
        return {pid,ticks,uid,script};
    } catch (_) { return null; }
}
function current(proc) {
    const found = identity(proc.pid,proc.uid,proc.script);
    return !!found && found.ticks===proc.ticks;
}
function find(uid,script) {
    const found = [];
    for (const id of fs.readdirSync('/proc')) {
        if (!/^[1-9]\d*$/.test(id)) continue;
        try {
            if (fs.statSync('/proc/'+id).uid!==uid) continue;
        } catch (_) { continue; }
        const proc = identity(+id,uid,script);
        if (proc) found.push(proc);
    }
    return found.length===1 ? found[0] : null;
}
function policy() {
    // Use explicit bundle paths: check only, no record or boot-stamp writes.
    const real = fs.realpathSync(checker);
    need(real.startsWith('/var/opt/app-privacy/'));
    const snapshot = keeper.fileSnapshot(real,1024*1024);
    need(snapshot.st.uid===0 && !(snapshot.st.mode&0o022));
    const digest = hash(snapshot.raw);
    need(Object.keys(checks).some(v=>checks[v]===digest));
    const manager = find(12201,main);
    need(manager);
    const files = [main,management], stamps = files.map(stamp);
    const age = Number(fs.readFileSync('/proc/uptime','utf8').split(' ')[0])-manager.ticks/100;
    need(Number.isFinite(age) && age>=35 && files.every(file=>fs.statSync(file).mtimeMs+1000<Date.now()-age*1000));
    const data = cp.execFileSync('/usr/bin/node',[real,'check','--json','--unit','ID7',
        '--main',main,'--appmanagement',management],
        {timeout:3250,encoding:'utf8',maxBuffer:256*1024,env:{PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','ignore']});
    const result = JSON.parse(data);
    need(result.command==='check' && result.unit==='ID7' && result.state==='patched' &&
        result.changed===false && result.restartNeeded===false && !result.nextStart &&
        result.mainapp==='8.3.2' && /^8\.3\.2(?:-|$)/.test(result.mainappVersion) &&
        checks[result.version]===digest);
    for (const id of ['helper:CorruptAppsHandler','crash-gate','crash-count']) {
        const edits = result.edits.filter(e=>e.id===id);
        need(edits.length===1 && edits[0].file==='main' && edits[0].required===true &&
            edits[0].result==='applied' && edits[0].expected===1 && edits[0].found===1);
    }
    need(files.every(file=>result.files.some(f=>f.path===file && f.state==='patched' && !f.patchedBy)));
    // The deploy manager announces its own PID and start time. Confirm
    // both it and the active bind mount, not just files waiting for boot.
    const started = Date.now()-age*1000;
    return ()=> {
        const hook = unpack(p.oap+'/oap_12201/data/mgu-deploy-inplace.json');
        need(hook.pid===manager.pid && Number.isFinite(hook.start) && Math.abs(hook.start-started)<5000);
        need(['ready','done','failed','refused'].includes(hook.state),'BUSY');
        return current(manager) && stamp('/var/opt/mgu-deploy/main.js')===stamps[0] &&
            files.every((file,i)=>stamp(file)===stamps[i] && stamp('/proc/'+manager.pid+'/root'+file)===stamps[i]);
    };
}
function idle() {
    try { fs.lstatSync(p.deployLock); }
    catch (e) { if (e.code==='ENOENT') return; }
    need(false,'BUSY');
}
function ready() {
    idle();
    const owner = fs.lstatSync(dir), endpoint = fs.lstatSync(socket);
    const client = keeper.keeperPackage(p);
    need(client && client.version==='0.9.3' && owner.isDirectory() && owner.uid===0 && !(owner.mode&0o022) &&
        endpoint.isSocket() && endpoint.uid===client.uid && (endpoint.mode&0o777)===0o600);
    const target = keeper.target(p);
    need(target && target.compatible && target.uid!==client.uid,'PATCH');
    const source = path.dirname(path.dirname(target.gongSource));
    const reg = unpack(p.registry), pkg = unpack(source+'/package.json');
    need((reg.userId===target.uid || reg.userId===String(target.uid)) && pkg.name==='robertn_waze_cluster' && pkg.mguLocalOnly===true &&
        pkg.mguAppStartType==='autostart' && pkg.main==='javascript/app.js' && pkg.version===target.version);
    const status = unpack(p.status);
    const token = status.greenInstance;
    need(status.version===pkg.version && status.gong==='ready' && /^[a-f0-9]{24}$/.test(token || ''),'PATCH');
    const installed = keeper.fileSnapshot(target.gongSource,48*1024).raw;
    const patch = require('./green-patch').build(pkg.version,installed.toString('utf8'),token);
    need(patch && patch.token===token && installed.equals(Buffer.from(patch.next)) &&
        keeper.gongSchemaSupported(unpack(target.gongSchema)),'PATCH');
    const script = source+'/'+pkg.main;
    const st = fs.lstatSync(script);
    need(st.isFile() && st.nlink===1 && [0,12201,target.uid].includes(st.uid) && !(st.mode&0o002));
    return {uid:target.uid,script,token,version:pkg.version,caller:client.uid,
        key:[st.dev,st.ino,st.size,st.mtimeMs].join(':'),receipt:path.dirname(target.settings)+'/the7-green.json'};
}
function cool() {
    const f = keeper.fileSnapshot(cooldown,64,true);
    if (!f) return;
    const last = Number(f.raw.toString('ascii'));
    need(f.st.uid===0 && f.st.nlink===1 && Number.isFinite(last) && last>0 && mono()-last>=600000,'COOLDOWN');
}
function prepare() {
    try {
        const target = ready();
        cool();
        const app = find(target.uid,target.script);
        need(app,'OFF');
        const protectedNow = policy();
        idle();
        need(protectedNow() && current(app));
        return {target,app,protectedNow,at:mono()};
    } catch (e) { return e.reason || 'GUARD'; }
}
async function observe(app,target,active) {
    let candidate = null, stable = 0;
    for (let n=0; n<32 && active(); ++n) {
        await wait(350);
        if (current(app)) continue;
        if (!candidate || !current(candidate)) {
            candidate = find(target.uid,target.script);
            stable = 0;
        }
        if (!candidate || candidate.ticks<=app.ticks || candidate.pid===app.pid || ++stable<3) continue;
        try {
            const receipt = keeper.fileSnapshot(target.receipt,512);
            const event = JSON.parse(receipt.raw.toString('utf8'));
            if (receipt.st.uid===target.uid && event.pid===candidate.pid && event.token===target.token &&
                Number.isSafeInteger(event.at) && Math.abs(Date.now()/1000-event.at)<15 &&
                current(candidate)) return 'LOADED';
        } catch (_) { /* process is up but the new handler has not checked in */ }
    }
    if (current(app)) return 'FAILED';
    return candidate && stable>=3 && current(candidate) ? 'RUNNING' : 'STOPPED';
}
async function restart(ticket,active) {
    try {
        const began = mono(), {app,target} = ticket;
        need(began>=ticket.at && began-ticket.at<5000 && active());
        const confirmed = ready();
        need(JSON.stringify(confirmed)===JSON.stringify(target),'PATCH');
        const shared = /^mgu_persist:[^:]*:(\d+):/m.exec(fs.readFileSync('/etc/group','utf8'));
        need(shared && +shared[1]>0 && +shared[1]===fs.statSync(p.oap).gid);
        cool();
        need(ticket.protectedNow() && current(app) && active());
        idle();
        // One systemd socket instance at a time. Persist the cooldown in
        // root-owned /run before giving up privilege, even if a reply is lost.
        const tmp = cooldown+'.'+process.pid;
        fs.writeFileSync(tmp,String(mono()),{flag:'wx',mode:0o600});
        fs.renameSync(tmp,cooldown);
        need(ticket.protectedNow() && active());
        idle();
        process.setgroups([+shared[1]]);
        process.setgid(target.uid);
        process.setuid(target.uid);
        need(process.getuid()===target.uid && process.geteuid()===target.uid && target.uid>=12203 &&
            target.uid<=12450 && target.uid!==target.caller);
        // Re-read the exact same Node application after dropping privileges.
        // Never signal as root, pass an ID from the wire, or escalate to KILL.
        need(current(app) && active() && mono()-began<300);
        process.kill(app.pid,'SIGTERM');
        return await observe(app,target,active);
    } catch (e) { return e.reason || 'FAILED'; }
}
module.exports={prepare,restart};
