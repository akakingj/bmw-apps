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
    if (!pkg || !['0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3'].includes(pkg.version)) return;
    const key=fs.lstatSync(path.join(p.tool,'upload.token'));
    if (!key.isFile() || key.uid!==pkg.uid || key.nlink!==1 || (key.mode&0o777)!==0o600) return;
    const shared=/^mgu_persist:[^:]*:(\d+):/m.exec(fs.readFileSync('/etc/group','utf8'));
    if (!shared || +shared[1]===0 || fs.statSync(p.oap).gid!==+shared[1]) return;
    process.setgroups([+shared[1]]);
    process.setgid(pkg.uid);
    process.setuid(pkg.uid);
    if (process.getuid()!==pkg.uid || process.getgid()!==pkg.uid) throw Error('owner');
    const dir=path.join(pkg.home,'data');
    if (fs.realpathSync(dir)!==dir || !fs.lstatSync(dir).isDirectory()) return;
    await require('./connection-log').automatic(dir);
}
run().catch(()=>{console.error('THE 7: private report deferred');process.exitCode=1;});
