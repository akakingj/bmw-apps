'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');

const APP = 'robertn_waze_cluster';
const SETTING = 'greenLightCodes';
const PROFILE = 'b';
const TOOL = 'mgu-cluster-light-keeper';
const JSON_LIMIT = 128 * 1024;

function locations(varOpt) {
    const oap = path.join(varOpt, 'public', 'oap');
    const tool = path.join(varOpt, TOOL);
    return {
        oap, tool,
        registry: path.join(oap, 'oap_12201', 'data', 'apps', APP + '.json'),
        deployLock: path.join(varOpt, 'mgu-deploy', 'lock'),
        pin: path.join(tool, 'profile.json'),
        status: path.join(tool, 'status.json'),
    };
}
function inspect(file) {
    try { return fs.lstatSync(file); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function requireReal(p, type) {
    const st = fs.lstatSync(p);
    if (!st[type]() || fs.realpathSync(p) !== p) throw new Error('Unexpected path type or link');
    return st;
}
function json(file, optional) {
    const before = inspect(file);
    if (!before && optional) return null;
    if (!before || !before.isFile() || before.size > JSON_LIMIT || fs.realpathSync(file) !== file)
        throw new Error('Expected a small regular JSON file');
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
    const fd = fs.openSync(file, flags);
    let st, raw;
    try {
        st = fs.fstatSync(fd);
        if (!st.isFile() || st.size > JSON_LIMIT || st.ino !== before.ino || st.dev !== before.dev)
            throw new Error('JSON file changed during open');
        const buffer = Buffer.alloc(JSON_LIMIT + 1);
        let size = 0;
        while (size <= JSON_LIMIT) {
            const n = fs.readSync(fd, buffer, size, buffer.length - size, null);
            if (!n) break;
            size += n;
        }
        if (size > JSON_LIMIT) throw new Error('Oversized JSON file');
        raw = buffer.slice(0, size);
    } finally { fs.closeSync(fd); }
    const value = JSON.parse(raw.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object');
    return { value, raw, st };
}
function same(a, b) {
    return !a || !b ? a === b : a.st.ino === b.st.ino && a.st.dev === b.st.dev &&
        a.st.uid === b.st.uid && a.st.gid === b.st.gid && a.st.mode === b.st.mode && a.raw.equals(b.raw);
}
function profileSupported(spec) {
    return Array.isArray(spec.settings) && spec.settings.some(item => item && item.key === SETTING && item.type === 'choice' &&
        Array.isArray(item.options) && item.options.some(row => Array.isArray(row) && row[0] === PROFILE &&
        typeof row[1] === 'string' && /^camera codes:\s*green\s+2\s*,\s*red\s+0\s*$/i.test(row[1])));
}
function target(p) {
    if (!inspect(p.registry)) return null;
    const reg = json(p.registry).value;
    const uid = Number(reg.userId);
    if (!Number.isInteger(uid) || uid < 12203 || uid > 12450) throw new Error('Unexpected Cluster Functions UID');
    const home = path.join(p.oap, 'oap_' + uid);
    requireReal(home, 'isDirectory');
    const source = path.join(home, 'source');
    const data = path.join(home, 'data');
    requireReal(source, 'isDirectory');
    requireReal(data, 'isDirectory');
    const pkg = json(path.join(source, 'package.json')).value;
    if (pkg.name !== APP || typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+([+-][A-Za-z0-9.-]+)?$/.test(pkg.version))
        throw new Error('Unexpected Cluster Functions package');
    const kit = path.join(source, 'javascript', 'kit');
    requireReal(kit, 'isDirectory');
    const spec = ['spec.json', 'app-spec.json'].map(n=>path.join(kit,n)).find(f=>inspect(f));
    return { uid, version: pkg.version, settings: path.join(data,'settings.json'),
        compatible: !!spec && profileSupported(json(spec).value) };
}
function learn(value) {
    let v = value;
    if (typeof value === 'string') {
        try { v = JSON.parse(value); } catch (_) { return 'unknown'; }
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return 'unknown';
    const red = Array.isArray(v.red) ? v.red : [];
    const yellow = Array.isArray(v.yellow) ? v.yellow : [];
    if ((typeof v.green === 'number' && v.green !== 2) || red.includes(2) || yellow.includes(0) || yellow.includes(2))
        return 'conflict';
    return v.green === 2 && red.includes(0) ? 'confirmed' : 'unknown';
}
function record(p, fname, value, mode) {
    const bytes=Buffer.from(JSON.stringify(value)+'\n');
    const old = json(fname,true);
    if (old && old.raw.equals(bytes)) return;
    if (old && process.platform !== 'win32' && old.st.uid !== 0) throw new Error('Invalid keeper file owner');
    const tmp = path.join(p.tool,'.keeper-'+process.pid+'-'+crypto.randomBytes(6).toString('hex'));
    try {
        const fd = fs.openSync(tmp,'wx',mode);
        try { fs.writeFileSync(fd,bytes);fs.fchmodSync(fd,mode);fs.fsyncSync(fd); }
        finally { fs.closeSync(fd); }
        if (!same(old,json(fname,true))) throw new Error('Keeper state changed during write');
        if(old)fs.renameSync(tmp,fname);
        else fs.linkSync(tmp,fname);
    } finally { if(inspect(tmp))fs.unlinkSync(tmp); }
}
/* The temporary file is in the root-owned tool directory on the same data
 * filesystem as the OAP settings. No application can replace it before ACL
 * and owner handling. The existing settings ACL and file mode are preserved. */
function replaceSetting(p,t,current,value,stable) {
    const dest=t.settings, bytes=Buffer.from(JSON.stringify(value,null,1)+'\n');
    if(fs.statSync(p.tool).dev!==fs.statSync(path.dirname(dest)).dev)throw new Error('Settings and keeper are on separate volumes');
    const tmp = path.join(p.tool,'.cluster-setting-'+process.pid+'-'+crypto.randomBytes(6).toString('hex'));
    try {
        const fd=fs.openSync(tmp,'wx',0o600);
        try {
            fs.writeFileSync(fd,bytes);
            fs.fchownSync(fd,current?current.st.uid:t.uid,current?current.st.gid:t.uid);
            fs.fchmodSync(fd,current?current.st.mode&0o777:0o660);
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        if(current) {
            if (!same(current,json(dest,true))) return false;
            const acl=cp.execFileSync('/usr/bin/getfacl',['-c','-p','-n',dest],{encoding:'utf8',timeout:1500});
            cp.execFileSync('/usr/bin/setfacl',['-n','--set-file=-',tmp],{input:acl,timeout:1500});
            const st=fs.statSync(tmp);
            const copied=cp.execFileSync('/usr/bin/getfacl',['-c','-p','-n',tmp],{encoding:'utf8',timeout:1500});
            if ((st.mode&0o777)!==(current.st.mode&0o777) || st.uid!==current.st.uid || st.gid!==current.st.gid || copied!==acl)
                throw new Error('Failed to preserve settings permissions');
        } else {
            // Inherit any named default entries from the app data directory.
            const acl=cp.execFileSync('/usr/bin/getfacl',['-c','-p','-n','-d',path.dirname(dest)],{encoding:'utf8',timeout:1500})
                .split('\n').filter(s=>s.indexOf('default:')===0).map(s=>s.slice(8)).join('\n');
            if(acl) {
                cp.execFileSync('/usr/bin/setfacl',['--set-file=-',tmp],{input:acl+'\n',timeout:1500});
                fs.chmodSync(tmp,0o660);
            }
        }
        if (!stable() || !same(current,json(dest,true))) return false;
        if(current)fs.renameSync(tmp,dest);
        else {
            try { fs.linkSync(tmp,dest); }
            catch(e){if(e.code==='EEXIST')return false;throw e;}
        }
        return true;
    } finally {if(inspect(tmp))fs.unlinkSync(tmp);}
}
function status(p,phase,version,pinned,details) {
    const s = { phase, version:version||null, pinned:!!pinned, profile:pinned?'Green 2, red 0':null };
    if (details) Object.assign(s,details);
    record(p,p.status,s,0o644);
    return s;
}
function run(p, ops) {
    const apply=ops&&ops.replace || replaceSetting;
    const tool=requireReal(p.tool,'isDirectory');
    if(process.platform!=='win32'&&(tool.uid!==0||(tool.mode&0o022)))throw new Error('Keeper data directory must be protected');
    // Do not touch the target while Store is installing or restoring it.
    if(inspect(p.deployLock))return {phase:'deploying'};
    let t;
    try { t=target(p); }
    catch (_) { return status(p,'waiting_install',null,false); }
    if(!t)return status(p,'not_installed',null,false);
    const pinFile=json(p.pin,true), pin=pinFile&&pinFile.value;
    if(pinFile && (pin.schema!==1 || pin.profile!==PROFILE || pin.app!==APP ||
        (process.platform!=='win32'&&pinFile.st.uid!==0)))throw new Error('Invalid saved profile');
    if(!t.compatible)return status(p,'unsupported',t.version,pin);
    let settings;
    try{settings=json(t.settings,true);}catch(_){return status(p,'settings_unreadable',t.version,pin);}
    if(settings&&process.platform!=='win32'&&settings.st.uid!==t.uid&&settings.st.uid!==12201)
        return status(p,'settings_unreadable',t.version,pin);
    const v=settings?settings.value:{};
    const learned=learn(v.greenLightLearned);
    const stable=()=>{
        if(inspect(p.deployLock))return false;
        try{
            const again=target(p);
            return !!again&&again.uid===t.uid&&again.version===t.version&&again.compatible;
        }catch(_){return false;}
    };
    if(!pin){
        if(v[SETTING]!==PROFILE||learned!=='confirmed')return status(p,'waiting_confirmation',t.version,false);
        if(!stable()||!same(settings,json(t.settings,true)))return {phase:'retry'};
        record(p,p.pin,{schema:1,app:APP,profile:PROFILE,restored:0,lastRestored:null},0o600);
        return status(p,'watching',t.version,true,{restored:0,lastRestored:null});
    }
    const count=Number.isInteger(pin.restored)&&pin.restored>=0?pin.restored:0;
    const last=typeof pin.lastRestored==='string'?pin.lastRestored:null;
    if(learned==='conflict')return status(p,'different_mapping',t.version,true,{restored:count,lastRestored:last});
    if(v[SETTING]===PROFILE)return status(p,'watching',t.version,true,{restored:count,lastRestored:last});
    const next=Object.assign(Object.create(null),v,{[SETTING]:PROFILE});
    try {
        if(!stable()||!apply(p,t,settings,next,stable))return {phase:'retry'};
    } catch (e) {
        console.error('Cluster Light Keeper: settings write failed: '+(e.code||e.message));
        return status(p,'error',t.version,true,{restored:count,lastRestored:last});
    }
    record(p,p.pin,{schema:1,app:APP,profile:PROFILE,restored:count+1,lastRestored:t.version},0o600);
    const s=status(p,'watching',t.version,true,{restored:count+1,lastRestored:t.version});
    return Object.assign({corrected:true},s);
}
if(require.main===module){
    if(process.platform!=='linux'||process.getuid()!==0)throw new Error('This helper is run by the MGU service');
    const p=locations('/var/opt');
    try{
        const s=run(p);
        if(s.corrected)console.log('Restored Cluster Functions camera profile B for '+s.version);
    }catch(e){console.error('Cluster Light Keeper: '+e.message);process.exitCode=1;}
}
module.exports={locations,run,learn,profileSupported,replaceSetting};
