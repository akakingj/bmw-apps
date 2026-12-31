'use strict';

// Only load helper-owned code. Drop root before opening any app data,
// credentials or network connection. No access to vehicle signal groups.
const fs=require('fs'), path=require('path');
async function run() {
    if (process.platform!=='linux' || process.getuid()!==0) throw Error('service');
    const keeper=require('./keeper');
    const p=keeper.locations('/var/opt');
    if (fs.existsSync(p.deployLock)) return;
    const pkg=keeper.keeperPackage(p);
    if (!pkg || !['0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22','0.8.23','0.9.0','0.9.1','0.9.2','0.9.3'].includes(pkg.version)) return;
    const shared=/^mgu_persist:[^:]*:(\d+):/m.exec(fs.readFileSync('/etc/group','utf8'));
    if (!shared || +shared[1]===0 || fs.statSync(p.oap).gid!==+shared[1]) return;
    if (fs.existsSync(p.status)) {
        try { keeper.verifyPending(p,pkg,+shared[1]); }
        catch (_) { console.error('THE 7: cluster verification deferred'); }
    }
    process.setgroups([+shared[1]]);
    process.setgid(pkg.uid);
    process.setuid(pkg.uid);
    if (process.getuid()!==pkg.uid || process.getgid()!==pkg.uid) throw Error('owner');
    const reports=require('./connection-log');
    if (!reports.hasCredential()) return;
    const dir=path.join(pkg.home,'data');
    if (fs.realpathSync(dir)!==dir || !fs.lstatSync(dir).isDirectory()) return;
    await reports.automatic(dir);
}
run().catch(()=>{console.error('THE 7: private report deferred');process.exitCode=1;});
