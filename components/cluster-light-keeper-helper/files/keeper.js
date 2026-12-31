'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const vm = require('vm');

const APP = 'robertn_waze_cluster';
const SETTING = 'greenLightCodes';
const PROFILE = 'b';
const TOOL = 'mgu-cluster-light-keeper';
const JSON_LIMIT = 128 * 1024;
const SOURCE_LIMIT = 48 * 1024;
const GONG_SCHEMA = 'de_bmw_infotainment_gp_gongplayer_IGPCommand.json';
const OLD_GONG = 'const GONG_CALL = { location: 0, identifier: 208, duration: 0, type: 16, distance: 0, angle: 0 };';
const TEXT_GONG = OLD_GONG.replace('duration: 0', "duration: '0'");
const SAMPLE_GONG = "const GONG_CALL = { location: 0, identifier: 208, duration: 'SINGLE', type: 'SAMPLE_GONG', distance: 0, angle: 0 };";
const POC_GONG = SAMPLE_GONG.replace("'SAMPLE_GONG'", "'POC'");
const GONG_CALL = "this.signals.call(this.gong, 'requestGong', Object.assign({ handle: this.gongHandle }, GONG_CALL),";
const STOCK_CALL = 'Promise.resolve(' + GONG_CALL + ' 2500))';
const MINI_CALL = 'Promise.resolve((() => { const fallback = () => ' + GONG_CALL +
    " 2500); let clip; try { clip = require('/var/opt/mgu-cluster-light-keeper/current/mini-client.js'); } " +
    'catch (_) { return fallback(); } return clip.play(fallback); })())';
// On the verified 0.17.2/0.18.0 implementation, stop() clears this.timer
// but keeps the camera subscriptions. Ignore late cues and a delayed fallback
// belonging to a stopped alert session. Older hosts keep their own lifecycle.
const TIMER_GREEN = 'f3b523f5410a41956901f7cee0abcf9616733f3268aa79a22300114c616ad24d';
const TIMER_CALL = MINI_CALL.replace('const fallback = () => ',
    'const session = this.timer; if (!session) return; const fallback = () => this.timer === session && ');
// Cluster Functions opens its own gong proxy only once at startup. The
// independent POC helper creates a fresh one, so only the fallback needs it.
const STOCK_GUARD = 'if (!this.gong || !this.signals.call) return;';
const ACTIVE_GUARD = 'if (!this.timer) return;';
const ACTIVE_CALL = TIMER_CALL.replace('this.timer === session && ',
    'this.timer === session && this.gong && this.signals.call && this._slow() && ');
const MINI_SOCKET = '/run/mgu-cluster-light-keeper-mini/clip.sock';

const DNS_SOCKET = '/run/mgu-cluster-light-keeper-dns/fix.sock';

function authorizeSocket(uid, socketPath) {
    if (process.platform !== 'linux') return false;
    try {
        const dir = requireReal(path.dirname(socketPath),'isDirectory');
        const socket = requireReal(socketPath,'isSocket');
        if (dir.uid !== 0 || (dir.mode & 0o022) || (socket.mode & 0o777) !== 0o600) return false;
        if (socket.uid !== uid) fs.chownSync(socketPath,uid,0);
        const after = fs.lstatSync(socketPath);
        return after.isSocket() && after.uid === uid && after.ino === socket.ino && after.dev === socket.dev;
    } catch (_) { return false; }
}

function locations(varOpt) {
    const oap = path.join(varOpt, 'public', 'oap');
    const tool = path.join(varOpt, TOOL);
    return {
        oap, tool,
        registry: path.join(oap, 'oap_12201', 'data', 'apps', APP + '.json'),
        deployLock: path.join(varOpt, 'mgu-deploy', 'lock'),
        pin: path.join(tool, 'profile.json'),
        status: path.join(tool, 'status.json'),
        gongBackup: path.join(tool, 'gong-original.json'),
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
function fileSnapshot(file, limit, optional) {
    const before = inspect(file);
    if (!before && optional) return null;
    if (!before || !before.isFile() || before.size > limit || fs.realpathSync(file) !== file)
        throw new Error('Expected a small regular file');
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
    const fd = fs.openSync(file, flags);
    let st, raw;
    try {
        st = fs.fstatSync(fd);
        if (!st.isFile() || st.size > limit || st.ino !== before.ino || st.dev !== before.dev)
            throw new Error('File changed during open');
        const buffer = Buffer.alloc(limit + 1);
        let size = 0;
        while (size <= limit) {
            const n = fs.readSync(fd, buffer, size, buffer.length - size, null);
            if (!n) break;
            size += n;
        }
        if (size > limit) throw new Error('Oversized file');
        raw = buffer.slice(0, size);
    } finally { fs.closeSync(fd); }
    return { raw, st };
}
function json(file, optional) {
    const snapshot = fileSnapshot(file, JSON_LIMIT, optional);
    if (!snapshot) return null;
    const value = JSON.parse(snapshot.raw.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object');
    return Object.assign({ value }, snapshot);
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
        gongSource: path.join(source, 'javascript', 'green_light.js'),
        gongSchema: path.join(home, 'someipInterfaces', GONG_SCHEMA),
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
function record(p, fname, value, mode, reader) {
    const bytes=Buffer.from(JSON.stringify(value)+'\n');
    const old = json(fname,true);
    if (old && old.raw.equals(bytes) && (!reader || old.st.gid===reader && (old.st.mode&0o777)===mode)) return;
    if (old && process.platform !== 'win32' && old.st.uid !== 0) throw new Error('Invalid keeper file owner');
    const tmp = path.join(p.tool,'.keeper-'+process.pid+'-'+crypto.randomBytes(6).toString('hex'));
    try {
        const fd = fs.openSync(tmp,'wx',mode);
        try {
            fs.writeFileSync(fd,bytes);
            if (reader) fs.fchownSync(fd,0,reader);
            fs.fchmodSync(fd,mode);
            fs.fsyncSync(fd);
        }
        finally { fs.closeSync(fd); }
        if (!same(old,json(fname,true))) throw new Error('Keeper state changed during write');
        if(old)fs.renameSync(tmp,fname);
        else fs.linkSync(tmp,fname);
    } finally { if(inspect(tmp))fs.unlinkSync(tmp); }
}
function replacementStage(p, dest) {
    const targetDev = requireReal(path.dirname(dest), 'isDirectory').dev;
    if (fs.statSync(p.tool).dev === targetDev) {
        return { file:path.join(p.tool,'.cluster-file-'+process.pid+'-'+crypto.randomBytes(6).toString('hex')),
            close:()=>{} };
    }

    // MGU mounts public app data separately. Stage on that volume without
    // putting root's temporary file in a directory writable by the target app.
    const volume = path.dirname(p.oap);
    if (process.platform !== 'linux' || process.getuid() !== 0 ||
        requireReal(volume, 'isDirectory').dev !== targetDev) {
        throw new Error('No safe staging directory on the target volume');
    }
    const dir = fs.mkdtempSync(path.join(volume, '.cluster-light-keeper-'));
    const created = fs.lstatSync(dir);
    const isStage = st => st && st.isDirectory() && st.dev === targetDev &&
        st.ino === created.ino && st.uid === 0 && (st.mode & 0o7777) === 0o700;
    const removeStage = () => {
        if (isStage(inspect(dir))) fs.rmdirSync(dir);
    };
    let fd;
    try {
        if (!isStage(created)) throw new Error('Unsafe staging directory');
        fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        if (!isStage(fs.fstatSync(fd))) throw new Error('Staging directory changed');
        // Pin the private directory through the write and the ACL subprocesses.
        return {
            file: '/proc/' + process.pid + '/fd/' + fd + '/replacement',
            close: () => { try { fs.closeSync(fd); } finally { removeStage(); } }
        };
    } catch (e) {
        try { if (fd !== undefined) fs.closeSync(fd); } finally { removeStage(); }
        throw e;
    }
}

/* Preserve the target's ownership, mode and ACL, then check for concurrent
 * changes before publishing an atomic replacement on the same volume. */
function replaceFile(p, uid, dest, current, bytes, stable, readCurrent) {
    const stage = replacementStage(p, dest);
    const tmp = stage.file;
    try {
        const fd=fs.openSync(tmp,'wx',0o600);
        try {
            fs.writeFileSync(fd,bytes);
            fs.fchownSync(fd,current?current.st.uid:uid,current?current.st.gid:uid);
            fs.fchmodSync(fd,current?current.st.mode&0o777:0o660);
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        if(current) {
            if (!same(current,readCurrent())) return false;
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
        if (!stable() || !same(current,readCurrent())) return false;
        if(current)fs.renameSync(tmp,dest);
        else {
            try { fs.linkSync(tmp,dest); }
            catch(e){if(e.code==='EEXIST')return false;throw e;}
        }
        return true;
    } finally {
        try { if (inspect(tmp)) fs.unlinkSync(tmp); }
        finally { stage.close(); }
    }
}
function replaceSetting(p,t,current,value,stable) {
    return replaceFile(p,t.uid,t.settings,current,Buffer.from(JSON.stringify(value,null,1)+'\n'),
        stable,()=>json(t.settings,true));
}
function gongSchemaSupported(spec) {
    const method = spec && spec.methods && spec.methods.requestGong;
    const fields = method && method.schema && method.schema.e;
    return Array.isArray(fields) &&
        fields.some(f => f && f.n==='duration' && f.t==='Enum' && f.e && f.e.SINGLE===0) &&
        fields.some(f => f && f.n==='type' && f.t==='Enum' && f.e && f.e.SAMPLE_GONG===16 && f.e.POC===12);
}
function replaceGong(p,t,current,next,stable) {
    return replaceFile(p,t.uid,t.gongSource,current,Buffer.from(next,'utf8'),
        stable,()=>fileSnapshot(t.gongSource,SOURCE_LIMIT,true));
}
function maintainGong(p,t,stable,apply,mini) {
    try {
        const current = fileSnapshot(t.gongSource,SOURCE_LIMIT,true);
        const schema = json(t.gongSchema,true);
        if (!current || !schema || !gongSchemaSupported(schema.value)) return { phase:'unsupported' };
        if (process.platform!=='win32' && ((current.st.mode&0o7002) ||
            [0,12201,t.uid].indexOf(current.st.uid)<0)) return { phase:'unsupported' };

        const text=current.raw.toString('utf8');
        if (!current.raw.equals(Buffer.from(text,'utf8')) || text.split(GONG_CALL).length!==2)
            return { phase:'unsupported' };
        const definitions=text.split(/\r?\n/).filter(line=>/^(?:const|let|var)\s+GONG_CALL\b/.test(line));
        if (definitions.length!==1) return { phase:'unsupported' };
        const def=definitions[0];
        if (![OLD_GONG,TEXT_GONG,SAMPLE_GONG,POC_GONG].includes(def) || text.split(def).length!==2)
            return { phase:'unsupported' };
        // Match the exact upstream file even after the 0.8.18–21 timer
        // wrapper has been installed. Never use the sample as a fallback.
        const normalized=text.replace(def,SAMPLE_GONG);
        const stock=normalized.includes(ACTIVE_CALL)
            ? normalized.replace(ACTIVE_CALL,STOCK_CALL).replace(ACTIVE_GUARD,STOCK_GUARD)
            : normalized.replace(TIMER_CALL,STOCK_CALL).replace(MINI_CALL,STOCK_CALL);
        const known=crypto.createHash('sha256').update(stock).digest('hex')===TIMER_GREEN;
        let next=normalized;
        if (mini && known) {
            next=stock.replace(STOCK_GUARD,ACTIVE_GUARD).replace(STOCK_CALL,ACTIVE_CALL);
        } else if (mini && normalized.split(STOCK_CALL).length===2) {
            next=normalized.replace(STOCK_CALL,MINI_CALL);
        }
        // Keep the correct cue when the socket is still starting, the helper
        // cannot submit the request, or Cluster Functions runs standalone.
        next=next.replace(SAMPLE_GONG,POC_GONG);
        const original=known && (normalized!==stock || def===POC_GONG) ? stock : text;
        const automatic=!!mini && [MINI_CALL,TIMER_CALL,ACTIVE_CALL].some(call=>next.split(call).length===2);
        if (next===text) return { phase:'ready',mini:automatic };
        // Parse only. The timer never runs app code or plays the gong.
        new vm.Script(next,{filename:'green_light.js'});
        const canPatch=()=>stable() && same(schema,json(t.gongSchema,true));
        if (!canPatch() || !same(current,fileSnapshot(t.gongSource,SOURCE_LIMIT,true))) return { phase:'retry' };

        // Keep the most recent original in root-owned storage before editing.
        const backup={schema:1,app:APP,version:t.version,uid:t.uid,original};
        if (Buffer.byteLength(JSON.stringify(backup)+'\n')>JSON_LIMIT) return { phase:'unsupported' };
        record(p,p.gongBackup,backup,0o600);
        if (!apply(p,t,current,next,canPatch)) return { phase:'retry' };
        return { phase:'ready', patched:true,mini:automatic };
    } catch (e) {
        console.error('Cluster Light Keeper: gong check failed: '+(e.code||e.message));
        return { phase:'error' };
    }
}
// Only a real Keeper installation may opt in. Never take a path, identifier,
// code fragment or diagnostic command from the app's settings.
function keeperPackage(p) {
    const reg = json(path.join(path.dirname(p.registry), 'cluster_light_keeper.json'), true);
    if (!reg) return null;
    const uid = Number(reg.value.userId);
    if (!Number.isInteger(uid) || uid < 12203 || uid > 12450) throw new Error('Bad Keeper owner');
    const home = path.join(p.oap, 'oap_' + uid);
    const pkg = json(path.join(home, 'source', 'package.json'));
    if (pkg.value.name !== 'cluster_light_keeper') throw new Error('Unexpected Keeper package');
    return { home, uid, version: pkg.value.version };
}
// Only create a new, empty app-owned directory under the protected helper.
// Never adopt existing paths or open files inside the directory as root.
function ensurePhoneDirectory(p, pkg) {
    if (!pkg || !['0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22'].includes(pkg.version) || !Number.isInteger(pkg.uid) ||
        pkg.uid < 12203 || pkg.uid > 12450 || inspect(p.deployLock)) return false;
    const root = requireReal(p.tool, 'isDirectory');
    if (root.uid !== 0 || (root.mode & 0o022)) return false;
    const dir = path.join(p.tool, 'phone-' + pkg.uid);
    const existing = inspect(dir);
    if (existing) return existing.isDirectory() && existing.uid === pkg.uid &&
        (existing.mode & 0o7777) === 0o700 && fs.realpathSync(dir) === dir;

    // Re-check the installed app and its registry entry immediately before grant.
    const reg = json(path.join(path.dirname(p.registry), 'cluster_light_keeper.json'), true);
    const source = json(path.join(p.oap, 'oap_' + pkg.uid, 'source', 'package.json'), true);
    if (!reg || reg.st.nlink !== 1 || ![0,12201].includes(reg.st.uid) || Number(reg.value.userId) !== pkg.uid ||
        !source || source.st.nlink !== 1 || ![0,12201,pkg.uid].includes(source.st.uid) ||
        source.value.name !== 'cluster_light_keeper' || source.value.version !== pkg.version || inspect(p.deployLock))
        return false;
    fs.mkdirSync(dir, 0o700);
    const created = fs.lstatSync(dir);
    const sameDir = s => s && s.isDirectory() && s.dev === created.dev && s.ino === created.ino && s.uid === 0;
    let fd;
    try {
        if (!sameDir(created)) return false;
        fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        if (!sameDir(fs.fstatSync(fd)) || inspect(p.deployLock)) return false;
        fs.fchmodSync(fd, 0o700);
        fs.fchownSync(fd, pkg.uid, pkg.uid);
        return true;
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
        if (sameDir(inspect(dir))) fs.rmdirSync(dir);
    }
}
function displaySettings(p) {
    const pkg = keeperPackage(p);
    if (!pkg) return null;
    const { home, uid } = pkg;
    const file = json(path.join(home, 'data', 'settings.json'), true);
    if (!file) return null;
    if (process.platform !== 'win32' && ![uid, 12201].includes(file.st.uid)) throw new Error('Bad Keeper settings owner');
    return file;
}

// Offer a one-time import to THE 7 through a root-owned, app-readable file.
// The standalone app keeps its settings. Never import demo mode, the policy
// for unverified engines, readings, history or arbitrary settings/paths.
function stageDpfPreferences(p, pkg) {
    if (inspect(p.deployLock)) return;
    const file = path.join(p.tool, 'dpf-preferences.json');
    const existing = inspect(file);
    if (existing && (!existing.isFile() || existing.nlink !== 1 || fs.realpathSync(file) !== file ||
        existing.uid !== 0)) throw new Error('Invalid DPF preference handoff');
    function retire() {
        if (existing && !inspect(p.deployLock)) fs.unlinkSync(file);
    }
    // The helper normally updates first, so prepare the handoff while
    // 0.7.3 is still installed. The app acknowledges it in its own settings.
    if (!pkg || !['0.7.3', '0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22'].includes(pkg.version)) return retire();
    const local = displaySettings(p);
    if (local && local.value.dpfPreferences && local.value.dpfPreferences.imported === true) return retire();
    const registry = path.join(path.dirname(p.registry), 'dpf_monitor.json');
    const reg = json(registry, true);
    if (!reg || reg.st.nlink !== 1 || ![0, 12201].includes(reg.st.uid)) return retire();
    const uid = Number(reg.value.userId);
    if (!Number.isInteger(uid) || uid < 12203 || uid > 12450 || uid === pkg.uid) return retire();
    const home = path.join(p.oap, 'oap_' + uid);
    const source = json(path.join(home, 'source', 'package.json'), true);
    if (!source || source.st.nlink !== 1 || ![0, 12201, uid].includes(source.st.uid) ||
        source.value.name !== 'dpf_monitor' ||
        !['0.3.2', '0.4.0', '0.4.1', '0.4.2', '0.5.0', '0.5.1'].includes(source.value.version)) return retire();
    const prefs = json(path.join(home, 'data', 'settings.json'), true);
    if (!prefs || prefs.st.nlink !== 1 || ![uid, 12201].includes(prefs.st.uid)) return retire();
    const allowed = {
        liveInterval: [1, 2, 3, 5, 10], regenTarget: [4, 5, 6, 7, 8, 10],
        tempUnit: ['C', 'F'], theme: ['m_tricolour', 'ice', 'amber', 'm_red']
    };
    const settings = {};
    for (const key of Object.keys(allowed))
        if (allowed[key].includes(prefs.value[key])) settings[key] = prefs.value[key];
    if (!Object.keys(settings).length) return retire();
    const current = keeperPackage(p);
    if (!current || current.uid !== pkg.uid || current.version !== pkg.version ||
        !same(reg, json(registry, true)) || inspect(p.deployLock)) return;
    record(p, file, {schema: 1, uid: pkg.uid, settings}, 0o440, pkg.uid);
}


// PrivateNetwork stays enabled on the display service. Only the existing
// online service can fulfill a pending request, once per installed version.
// Its worker drops privileges before any networking; only three digests cross
// back. No private report credentials, car identifier or installed files sent.
const receipt = p => path.join(p.tool,'cluster-release.json');
function validHashes(h) {
    return h && Object.keys(h).length === 3 && ['app.js','full_map.js','hud_overlay.js'].every(k =>
        typeof h[k] === 'string' && /^[a-f0-9]{64}$/.test(h[k]));
}
function verifiedRelease(p,version) {
    const saved = json(receipt(p),true);
    if (!saved) return null;
    if (saved.st.nlink !== 1 || (process.platform !== 'win32' && (saved.st.uid !== 0 || (saved.st.mode & 0o077))))
        throw Error('Invalid release receipt');
    const v = saved.value;
    if (v.version !== version) return null;
    if (!v.failed && !validHashes(v.hashes)) throw Error('Invalid release fingerprints');
    return v;
}
function verifyPending(p, pkg, group, worker) {
    const tool = requireReal(p.tool,'isDirectory');
    if ((process.platform !== 'win32' && (tool.uid !== 0 || tool.mode & 0o022)) || inspect(p.deployLock)) return;
    const pending = json(p.status,true);
    if (!pending || (process.platform !== 'win32' && pending.st.uid !== 0)) return;
    const {version,display} = pending.value;
    if (!display || display.reason !== 'verify' || !require('./cluster-patch').candidate(version) ||
        verifiedRelease(p,version)) return;
    const applicable = () => {
        if (inspect(p.deployLock)) return false;
        const t = target(p), settings = displaySettings(p), k = keeperPackage(p);
        return t && t.version === version && k && k.uid === pkg.uid && k.version === pkg.version &&
            settings && settings.value.keeperExtras && settings.value.keeperExtras.enabled === true;
    };
    if (!applicable()) return;
    let entry = {version,failed:true};
    try {
        const runWorker = worker || cp.execFileSync;
        const answer = runWorker(process.execPath,[path.join(__dirname,'cluster-verify.js'),version,String(pkg.uid),String(group)],
            {maxBuffer:2048,timeout:30000,killSignal:'SIGKILL',encoding:'utf8',stdio:['ignore','pipe','ignore'],env:{}});
        const hashes = JSON.parse(answer);
        if (validHashes(hashes)) entry = {version,hashes};
    } catch (e) {
        if (e.status === 2) return; // no Internet lease; no request was made
    }
    if (applicable() && !verifiedRelease(p,version)) record(p,receipt(p),entry,0o600);
}

function displayCheck(p, t, stable) {
    try {
        const settings = displaySettings(p);
        const choice = settings && settings.value.keeperExtras;
        const night = !!settings && settings.value.nightCluster === true;
        if (!night && (!choice || typeof choice.enabled !== 'boolean') &&
            (!settings || settings.value.nightCluster !== false)) return { phase: 'off' };
        const config = require('./cluster-preferences').config(choice);
        const wanted = config.enabled || night;
        const report = phase => ({ phase, config, night });
        const unsupported = reason => ({ phase: 'unsupported', reason, config });
        const patch = require('./cluster-patch');
        const future = patch.candidate(t.version);
        const receiptData = future && verifiedRelease(p,t.version);
        if (!wanted && receiptData && receiptData.failed && stable()) {
            fs.unlinkSync(receipt(p));
            return report('off');
        }
        const dynamic = receiptData && receiptData.hashes;
        const pinned = patch.hashesFor(t.version) || dynamic;
        function unmatched() {
            if (future && !wanted) return report('off');
            if (!future || !config.enabled) return unsupported('version');
            return unsupported(receiptData && receiptData.failed ? 'offline' : 'verify');
        }
        const folder = path.dirname(t.gongSource);
        const readHud = () => fileSnapshot(path.join(folder, 'hud_overlay.js'), 160 * 1024, true);
        const hud = readHud();
        if (!hud) return unsupported('missing');
        if (future && process.platform !== 'win32' &&
            (hud.st.nlink !== 1 || (hud.st.mode & 0o7002) || ![0,12201,t.uid].includes(hud.st.uid)))
            return unsupported('permissions');
        const fingerprints = {'hud_overlay.js': patch.hash(hud.raw)};
        const zip = require('zlib');
        const sources = [];
        const plan = [];
        for (const name of patch.displayFiles) {
            const file = path.join(folder, name);
            const read = () => fileSnapshot(file, 160 * 1024, true);
            const current = read();
            if (!current) return unsupported('missing');
            if (process.platform !== 'win32' &&
                ((current.st.mode & 0o7002) || ![0, 12201, t.uid].includes(current.st.uid))) return unsupported('permissions');
            const digest = patch.hash(current.raw);
            const stock = patch.knownOriginal(name, digest) || !!(dynamic && digest === dynamic[name]);
            if (pinned && stock && digest !== pinned[name]) return unsupported('files');
            const backup = path.join(p.tool, 'original-' + name + '.json');
            const saved = stock ? null : json(backup, true);
            if (saved && process.platform !== 'win32' && saved.st.uid !== 0) return report('error');
            if (!stock && !saved) return pinned ? unsupported('files') : unmatched();
            const original = stock ? current.raw : zip.gunzipSync(Buffer.from(saved.value.gzip, 'base64'));
            fingerprints[name] = stock ? digest : patch.hash(original);
            if (!stock && pinned && fingerprints[name] !== pinned[name]) return unsupported('backup');
            sources.push({name, file, read, current, backup, original, stock});
        }
        const verified = patch.resolveVersion(t.version, fingerprints);
        let adapted;
        if (dynamic) {
            if (!Object.keys(dynamic).every(k=>dynamic[k] === fingerprints[k])) return unsupported('files');
            const files = {'hud_overlay.js':hud.raw};
            sources.forEach(s=>{files[s.name]=s.original;});
            try { adapted = patch.adapt(files,dynamic); }
            catch (_) { return unsupported('interface'); }
        } else if (!verified) return pinned ? unsupported('files') : unmatched();
        for (const {name, file, read, current, backup, original, stock} of sources) {
            if (stock && !wanted) continue;
            const patched = adapted ? adapted[name] : patch.build(name, original, verified);
            const upgrade = !stock && !current.raw.equals(patched);
            if (upgrade && (adapted || !patch.isPrevious(name, original, current.raw))) return unsupported('files');
            if (upgrade || stock === wanted) plan.push({file, read, current, backup, original,
                next: wanted ? patched : original});
        }
        // Both originals validated before any edits. Map first, app last;
        // shutdown reverses that order. A half-applied pair is inert and retryable.
        const safe = () => stable() && same(settings, displaySettings(p)) && same(hud, readHud());
        if (!wanted) plan.reverse();
        if (plan.length && !safe()) return report('retry');
        if (wanted) plan.forEach(item => record(p, item.backup,
            {gzip:zip.gzipSync(item.original).toString('base64')}, 0o600));
        for (const item of plan) {
            if (!replaceFile(p, t.uid, item.file, item.current, item.next, safe, item.read)) return report('retry');
        }
        const result = report(wanted ? 'ready' : 'off');
        if (adapted && wanted) {
            result.adapted = true;
            result.layout = adapted.layout;
            result.alerts = adapted.alerts;
        }
        return result;
    } catch (e) {
        console.error('Cluster Light Keeper: display check failed: ' + (e.code || e.message));
        return { phase:'error' };
    }
}

function status(p,phase,version,pinned,details) {
    const s = { phase, version:version||null, pinned:!!pinned, profile:pinned?'Green 2, red 0':null };
    if (details) Object.assign(s,details);
    record(p,p.status,s,0o644);
    return s;
}
// /run is root-owned. Only the installed app may write its display slots.
// The privileged helper never consumes their contents.
function displaySlot(pkg, file, versions) {
    if (!pkg || !versions.includes(pkg.version)) {
        if (inspect(file)) fs.unlinkSync(file);
        return;
    }
    const c = fs.constants;
    const fd = fs.openSync(file, c.O_CREAT | c.O_RDWR | c.O_NOFOLLOW | c.O_NONBLOCK, 0o600);
    try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1) return;
        if (st.uid !== pkg.uid) {
            fs.ftruncateSync(fd, 0);
            fs.fchownSync(fd, pkg.uid, 0);
        }
        if ((st.mode & 0o7777) !== 0o644) fs.fchmodSync(fd, 0o644);
    } finally { fs.closeSync(fd); }
}
// Opt-in Night support for the exact Ambient Config build. No donor code
// runs in this service. Verify its scene engine too, not just the edited file.
function ambientCheck(p) {
    const patch = require('./ambient-patch');
    const share = require('./night-share');
    const name = 'control.js', id = 'ambient_config2';
    const slot = pkg => {
        if (p.tool === '/var/opt/mgu-cluster-light-keeper')
            displaySlot(pkg, share.replies.ambient, pkg ? [pkg.version] : []);
    };
    try {
        const settings = displaySettings(p);
        if (!settings || typeof settings.value.nightCluster !== 'boolean') return {phase:'off'};
        const enabled = settings.value.nightCluster;
        const registry = path.join(path.dirname(p.registry), id+'.json');
        const reg = json(registry, true);
        if (!reg) { slot(null); return {phase:'not_installed'}; }
        const uid = Number(reg.value.userId);
        if (!Number.isInteger(uid) || uid < 12203 || uid > 12450) throw Error('Bad Ambient Config owner');
        const source = path.join(p.oap, 'oap_'+uid, 'source');
        const pkg = json(path.join(source, 'package.json'));
        const version = pkg.value.version;
        if (pkg.value.name !== id || !patch.hashesFor(version)) return {phase:'unsupported',reason:'version'};
        const read = file => {
            const snap = fileSnapshot(path.join(source,'javascript',file), 128*1024);
            if (process.platform !== 'win32' && ((snap.st.mode & 0o7002) ||
                ![0,12201,uid].includes(snap.st.uid))) throw Error('Invalid Ambient Config file');
            return snap;
        };
        const deps = patch.dependencyHashesFor(version);
        const intact = () => Object.keys(deps).every(f=>patch.hash(read(f).raw)===deps[f]);
        if (!intact()) return {phase:'unsupported',reason:'files'};
        const current = read(name);
        const stock = patch.hash(current.raw) === patch.hashesFor(version)[name];
        let original;
        try { original = stock ? current.raw : patch.restore(name,current.raw,version); }
        catch (_) { return {phase:'unsupported',reason:'files'}; }
        const stable = () => !inspect(p.deployLock) && same(reg,json(registry,true)) &&
            same(pkg,json(path.join(source,'package.json'),true)) && same(settings,displaySettings(p)) && intact();
        if (stock === enabled) {
            if (!stable()) return {phase:'retry'};
            if (enabled) record(p,path.join(p.tool,'original-ambient.json'),
                {version,original:original.toString('base64')},0o600);
            const next = enabled ? patch.build(name,original,version) : original;
            if (!replaceFile(p,uid,path.join(source,'javascript',name),current,next,stable,()=>read(name)))
                return {phase:'retry'};
        }
        slot(enabled ? {uid,version} : null);
        return {phase:enabled ? 'ready' : 'off',version};
    } catch (e) {
        console.error('Ambient Config Night check failed: '+(e.code||e.message));
        return {phase:'error'};
    }
}
function run(p, ops) {
    const apply=ops&&ops.replace || replaceSetting;
    const tool=requireReal(p.tool,'isDirectory');
    if(process.platform!=='win32'&&(tool.uid!==0||(tool.mode&0o022)))throw new Error('Keeper data directory must be protected');
    // Do not touch the target while Store is installing or restoring it.
    if(inspect(p.deployLock))return {phase:'deploying'};
    // The DNS helper belongs to THE 7, even without Cluster Functions.
    if (p.tool === '/var/opt/mgu-cluster-light-keeper') {
        try {
            const pkg = keeperPackage(p);
            try { ensurePhoneDirectory(p, pkg); }
            catch (_) { console.error('THE 7: phone pairing directory unavailable'); }
            try { stageDpfPreferences(p, pkg); }
            catch (_) { console.error('THE 7: DPF preference import unavailable'); }
            if (pkg && ['0.6.26','0.7.0','0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22'].includes(pkg.version)) {
                try {
                    const history = require('./network-history');
                    const file = path.join(p.tool,'network-history.json');
                    const old = json(file,true);
                    const next = history.append(old && old.value.rows,history.snapshot(),Date.now());
                    if (next) record(p,file,{rows:next},0o644);
                } catch (_) { console.error('ConnectedDrive history unavailable'); }
            }
            if (pkg && ['0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22'].includes(pkg.version)) {
                try {
                    const file=path.join(p.tool,'app-history.json');
                    const old=json(file,true);
                    const slots=[], now=Math.floor(Date.now()/1000);
                    const next=require('./app-logs').collect(p.oap,old && old.value,now,slots);
                    if (!inspect(p.deployLock)) record(p,file,next,0o440,pkg.uid);
                    if (['0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22'].includes(pkg.version) && !inspect(p.deployLock)) {
                        let inventory;
                        try {
                            const sourceFile=path.join(p.tool,'log-sources.json');
                            const saved=json(sourceFile,true);
                            inventory=require('./source-inventory').discover(p.oap,slots,now,saved && saved.value);
                            if (!inspect(p.deployLock)) record(p,sourceFile,inventory,0o440,pkg.uid);
                        } catch (_) { console.error('Log source discovery unavailable'); }
                        if (['0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22'].includes(pkg.version) && !inspect(p.deployLock)) {
                            try {
                                const file=path.join(p.tool,'system-history.json');
                                const saved=json(file,true);
                                const system=require('./system-log').collect(slots,inventory,now,saved && saved.value);
                                if (!inspect(p.deployLock)) record(p,file,system,0o440,pkg.uid);
                            } catch (_) { console.error('System log collection unavailable'); }
                        }
                    }
                } catch (_) { console.error('Application log collection unavailable'); }
            }
            try { displaySlot(pkg, require('./battery-share').SLOT, ['0.6.19', '0.6.20', '0.6.21', '0.6.22', '0.6.23', '0.6.24', '0.6.25', '0.6.26','0.7.0','0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22']); }
            catch (e) { console.error('Battery sharing unavailable: '+e.code); }
            try { displaySlot(pkg, require('./night-share').SLOT, ['0.6.23', '0.6.24', '0.6.25', '0.6.26','0.7.0','0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22']); }
            catch (e) { console.error('Night Panel sharing unavailable: '+e.code); }
            authorizeSocket(pkg && ['0.6.16', '0.6.17', '0.6.18', '0.6.19', '0.6.20', '0.6.21', '0.6.22', '0.6.23', '0.6.24', '0.6.25', '0.6.26','0.7.0','0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.8.10','0.8.11','0.8.12','0.8.13','0.8.14','0.8.15','0.8.16','0.8.17','0.8.18','0.8.19','0.8.20','0.8.21','0.8.22'].includes(pkg.version) ? pkg.uid : 0, DNS_SOCKET);
        } catch (_) { /* A missing app must not interrupt the existing checks. */ }
    }
    const ambient=ambientCheck(p);
    let t;
    try { t=target(p); }
    catch (_) { return status(p,'waiting_install',null,false,{ambient}); }
    if(!t)return status(p,'not_installed',null,false,{ambient});
    const pinFile=json(p.pin,true), pin=pinFile&&pinFile.value;
    if(pinFile && (pin.schema!==1 || pin.profile!==PROFILE || pin.app!==APP ||
        (process.platform!=='win32'&&pinFile.st.uid!==0)))throw new Error('Invalid saved profile');
    const stableInstall=(forProfile)=>{
        if(inspect(p.deployLock))return false;
        try{
            const again=target(p);
            return !!again&&again.uid===t.uid&&again.version===t.version&&(!forProfile||again.compatible);
        }catch(_){return false;}
    };
    const mini=stableInstall(false) && (
        ops&&ops.authorizeMini ? ops.authorizeMini(t.uid) :
        p.tool==='/var/opt/mgu-cluster-light-keeper' && authorizeSocket(t.uid, MINI_SOCKET));
    const gong=maintainGong(p,t,()=>stableInstall(false),ops&&ops.replaceGong||replaceGong,mini);
    const display=displayCheck(p,t,()=>stableInstall(false));
    if (p.tool === '/var/opt/mgu-cluster-light-keeper') {
        try {
            const live = display.phase==='ready' && stableInstall(false);
            displaySlot(live ? t : null,require('./night-share').replies.cluster,[t.version]);
        } catch (_) { display.feedback = false; }
    }
    let clips;
    if (p.tool === '/var/opt/mgu-cluster-light-keeper' && stableInstall(false)) {
        try {
            // Only older Store builds have a recorded preview selector.
            const pkg = keeperPackage(p);
            if (pkg && /^0\.(?:[2-5]\.\d+|6\.(?:\d|1[0-2]))$/.test(pkg.version))
                clips = require('./poc-asset').preparePreviews();
        }
        catch (_) { /* A missing sound bank must not block native playback or profile protection. */ }
    }
    let alertsOff=false;
    const report=(phase,pinned,details)=>{
        const s=status(p,phase,t.version,pinned,Object.assign({gong:gong.phase,mini:!!gong.mini,alertsOff,display,ambient,clips},details));
        return gong.patched?Object.assign({gongPatched:true},s):s;
    };
    if(!t.compatible)return report('unsupported',pin);
    let settings;
    try{settings=json(t.settings,true);}catch(_){return report('settings_unreadable',pin);}
    if(settings&&process.platform!=='win32'&&settings.st.uid!==t.uid&&settings.st.uid!==12201)
        return report('settings_unreadable',pin);
    const v=settings?settings.value:{};
    alertsOff=v.greenLightCluster===false && v.greenLightHud===false;
    const learned=learn(v.greenLightLearned);
    const stable=()=>stableInstall(true);
    if(!pin){
        if(v[SETTING]!==PROFILE||learned!=='confirmed')return report('waiting_confirmation',false);
        if(!stable()||!same(settings,json(t.settings,true)))return {phase:'retry'};
        record(p,p.pin,{schema:1,app:APP,profile:PROFILE,restored:0,lastRestored:null},0o600);
        return report('watching',true,{restored:0,lastRestored:null});
    }
    const count=Number.isInteger(pin.restored)&&pin.restored>=0?pin.restored:0;
    const last=typeof pin.lastRestored==='string'?pin.lastRestored:null;
    if(learned==='conflict')return report('different_mapping',true,{restored:count,lastRestored:last});
    if(v[SETTING]===PROFILE)return report('watching',true,{restored:count,lastRestored:last});
    const next=Object.assign(Object.create(null),v,{[SETTING]:PROFILE});
    try {
        if(!stable()||!apply(p,t,settings,next,stable))return {phase:'retry'};
    } catch (e) {
        console.error('Cluster Light Keeper: settings write failed: '+(e.code||e.message));
        return report('error',true,{restored:count,lastRestored:last});
    }
    record(p,p.pin,{schema:1,app:APP,profile:PROFILE,restored:count+1,lastRestored:t.version},0o600);
    const s=report('watching',true,{restored:count+1,lastRestored:t.version});
    return Object.assign({corrected:true},s);
}
if(require.main===module){
    if(process.platform!=='linux'||process.getuid()!==0)throw new Error('This helper is run by the MGU service');
    const p=locations('/var/opt');
    try{
        const s=run(p);
        if(s.corrected)console.log('Restored Cluster Functions camera profile B for '+s.version);
        if(s.gongPatched)console.log('Patched the Cluster Functions gong request for '+s.version);
    }catch(e){console.error('Cluster Light Keeper: '+e.message);process.exitCode=1;}
}
module.exports={locations,verifyPending,keeperPackage,run,learn,profileSupported,replaceSetting,replaceGong,stageDpfPreferences,ensurePhoneDirectory};
