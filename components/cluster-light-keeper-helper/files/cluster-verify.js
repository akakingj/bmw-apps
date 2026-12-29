'use strict';

// One installed public release, never "latest". Run as the app, with no
// GitHub credentials. No extraction to disk and no execution of donor code.
const crypto = require('crypto'), https = require('https'), zlib = require('zlib');
const APP = 'robertn_waze_cluster';
const REPO = 'TheoneLT83/Cluster-apps';
const MB = 1024 * 1024;
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
function check(ok) { if (!ok) throw Error('Invalid Cluster Functions release'); }

function get(url, lookup, limit, redirect) {
    return new Promise((resolve, reject) => {
        const target = new (require('url').URL)(url);
        const req = https.get({
            protocol:'https:', hostname:target.hostname, path:target.pathname+target.search,
            lookup, agent:false, rejectUnauthorized:true,
            headers:{'User-Agent':'THE-7-compatibility'}}, res => {
            if (redirect && res.statusCode === 302) {
                res.resume();
                const location = res.headers.location;
                if (!/^https:\/\/release-assets\.githubusercontent\.com\/github-production-release-asset\/[^\s]+$/.test(location))
                    return reject(Error('Unexpected redirect'));
                return resolve(get(location, lookup, limit, false));
            }
            if (res.statusCode !== 200 || Number(res.headers['content-length']) > limit) {
                res.destroy(); return reject(Error('Download unavailable'));
            }
            const chunks = [];
            let size = 0;
            res.on('data', chunk => {
                size += chunk.length;
                if (size > limit) { res.destroy(); reject(Error('Too large')); }
                else chunks.push(chunk);
            });
            res.on('aborted', () => reject(Error('Incomplete')));
            res.on('error', reject);
            res.on('end', () => resolve(Buffer.concat(chunks)));
        });
        req.setTimeout(12000, () => req.destroy(Error('Timed out')));
        req.on('error', reject);
    });
}

// Stock release archives use plain tar regular files. Reject ambiguous paths,
// duplicate entries, links and extended names rather than guessing at them.
function inspectTar(tar, version) {
    const seen = new Set(), hashes = {};
    let pos = 0, identified = false;
    while (pos + 512 <= tar.length) {
        const h = tar.slice(pos, pos + 512);
        if (!h[0]) break;
        const name = h.toString('utf8',0,100).split('\0')[0];
        const size = h.toString('ascii',124,136).replace(/\0.*$/, '').trim();
        check((h[156] === 48 || !h[156]) && !h[345] && /^[0-7]+$/.test(size));
        check(!seen.has(name) && !name.includes('\\') && !name.split('/').some(v=>!v || v==='.' || v==='..'));
        seen.add(name);
        const n = parseInt(size,8);
        pos += 512;
        check(pos + n <= tar.length);
        const data = tar.slice(pos, pos+n);
        if (name === 'package.json') {
            check(n < 128*1024);
            const pkg = JSON.parse(data.toString('utf8'));
            check(pkg.name === APP && pkg.version === version && pkg.main === 'javascript/app.js');
            identified = true;
        }
        if (/^javascript\/(app|full_map|hud_overlay)\.js$/.test(name)) {
            check(n && n <= 160*1024);
            hashes[name.slice(11)] = hash(data);
        }
        pos += Math.ceil(n / 512)*512;
    }
    check(identified && Object.keys(hashes).length === 3 && pos+1024 <= tar.length && !tar.slice(pos).some(Boolean));
    return hashes;
}

function unpack(data) {
    return new Promise((resolve,reject) => {
        const stream = zlib.createGunzip(), parts = [];
        let size = 0;
        stream.on('data', b => {
            size += b.length;
            if (size > 24*MB) { stream.destroy(); reject(Error('Oversize')); }
            else parts.push(b);
        });
        stream.on('error', reject);
        stream.on('end', () => resolve(Buffer.concat(parts)));
        stream.end(data);
    });
}

async function verify(version, lookup, download) {
    check(/^0\.\d{1,5}\.\d{1,5}$/.test(version));
    const fetch = download || get;
    const tag = APP + '@' + version, id = encodeURIComponent(tag);
    const meta = await fetch('https://api.github.com/repos/'+REPO+'/releases/tags/'+id, lookup, MB, false);
    const r = JSON.parse(meta.toString('utf8'));
    check(r.tag_name === tag && r.prerelease === false && r.draft === false);
    const assets = r.assets.filter(a => a.name === tag+'.tgz');
    const a = assets[0];
    check(assets.length === 1 && Number.isSafeInteger(a.size) && a.size > 0 && a.size <= 12*MB);
    const data = await fetch('https://github.com/'+REPO+'/releases/download/'+id+'/'+id+'.tgz',lookup,a.size,true);
    check(data.length === a.size && 'sha256:'+hash(data) === a.digest);
    return inspectTar(await unpack(data), version);
}
module.exports = {verify,inspectTar};

if (require.main === module) {
    const uid = +process.argv[3], group = +process.argv[4];
    check(process.platform === 'linux' && process.getuid() === 0 && uid >= 12203 && uid <= 12450 && group > 0);
    process.setgroups([group]);
    process.setgid(uid);
    process.setuid(uid);
    check(process.getuid() === uid && process.getgid() === uid);
    let lookup;
    try {
        lookup = require('./connection-log').uplink('/var/opt/public/oap/oap_'+uid+'/data');
    } catch (_) { process.exit(2); }
    verify(process.argv[2],lookup).then(hashes=>process.stdout.write(JSON.stringify(hashes)))
        .catch(()=>{process.exitCode=1;});
}
