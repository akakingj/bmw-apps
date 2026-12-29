'use strict';
const assert = require('assert');
const {gzipSync} = require('zlib');
const {verify} = require('../components/cluster-light-keeper-helper/files/cluster-verify');
const {hash,candidate} = require('../components/cluster-light-keeper-helper/files/cluster-patch');
const {createHash} = require('crypto');

const version='0.99.7', app='robertn_waze_cluster', tag=app+'@'+version;
function member(name,body,type) {
    const h=Buffer.alloc(512), data=Buffer.from(body);
    h.write(name);
    h.write(data.length.toString(8).padStart(11,'0'),124);
    h.write(type || '0',156);
    return Buffer.concat([h,data,Buffer.alloc((512-data.length%512)%512)]);
}
function packageBytes(extra, v=version) {
    return gzipSync(Buffer.concat([
        member('package.json',JSON.stringify({name:app,version:v,main:'javascript/app.js'})),
        member('javascript/app.js','throw Error("never execute")'),
        member('javascript/full_map.js','map'),
        member('javascript/hud_overlay.js','hud'),
        extra || Buffer.alloc(0),Buffer.alloc(1024)
    ]));
}
function download(data,change) {
    const release={tag_name:tag,draft:false,prerelease:false,assets:[
        {name:tag+'.tgz',size:data.length,digest:'sha256:'+createHash('sha256').update(data).digest('hex')}
    ]};
    if (change) change(release);
    return async (url,lookup,limit,redirect)=>{
        assert.strictEqual(lookup,'private-uplink');
        const id=encodeURIComponent(tag);
        if (!redirect) {
            assert.strictEqual(url,'https://api.github.com/repos/TheoneLT83/Cluster-apps/releases/tags/'+id);
            return Buffer.from(JSON.stringify(release));
        }
        assert.strictEqual(limit,data.length);
        assert.strictEqual(url,'https://github.com/TheoneLT83/Cluster-apps/releases/download/'+id+'/'+id+'.tgz');
        return data;
    };
}
async function run() {
    assert(candidate(version));
    for (const v of ['1.0.0','0.15.6','0.15.0-rc','0.100.1+local','0.99.7/../','0.99.7\n']) assert(!candidate(v));
    const data=packageBytes();
    const test=(bytes,change)=>verify(version,'private-uplink',download(bytes,change));
    assert.deepStrictEqual(await test(data),{'app.js':hash('throw Error("never execute")'),
        'full_map.js':hash('map'),'hud_overlay.js':hash('hud')});
    for (const change of [r=>r.draft=true,r=>r.prerelease=true,r=>r.tag_name='other',
        r=>r.assets[0].digest='sha256:'+hash('other'),r=>r.assets.push(r.assets[0])])
        await assert.rejects(test(data,change));
    for (const m of [member('javascript/app.js','dup'),member('../other','file'),member('other','link','2')])
        await assert.rejects(test(packageBytes(m)));
    await assert.rejects(test(packageBytes(null,'0.99.6')));
    await assert.rejects(test(data.slice(0,100)));
    console.log('Release authenticity: exact tag, identity, checksums, bounds and ambiguous archives passed');
}
run().catch(e=>{ console.error(e); process.exitCode=1; });
