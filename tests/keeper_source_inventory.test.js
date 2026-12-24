'use strict';
const fs=require('fs'), os=require('os'), path=require('path'), assert=require('assert'), vm=require('vm');
const helper='../components/cluster-light-keeper-helper/files/';
const {collect}=require(helper+'app-logs');
const log=require('../apps/cluster_light_keeper/connection-log');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'seven-sources-')));
const oap=path.join(root,'oap'), now=Math.floor(Date.now()/1000);
const hidden='NEVER_FORWARD';
const mod={}, calls=[];
let mode='ok';
const subprocess={spawnSync(bin,args,opts) {
    calls.push(args);
    assert(['/usr/bin/journalctl','/bin/journalctl'].includes(bin));
    assert.deepStrictEqual(Array.from(args.slice(0,3)),['--no-pager','-q','-F']);
    assert(['_UID','_SYSTEMD_UNIT'].includes(args[3]));
    assert(opts.timeout<1000 && opts.maxBuffer<=65536 && !opts.shell);
    if (mode!=='ok') return {error:{code:mode}};
    return {status:0,stdout:args[3]==='_UID'?'12240\n3000\n':'my-weather.service\nrtti.service\n'+hidden};
}};
const io=Object.assign({},fs);
for (const key of ['readFileSync','openSync','writeFileSync','readSync','connect'])
    io[key]=()=>assert.fail('metadata discovery must not open data files');
vm.runInNewContext(fs.readFileSync(require.resolve(helper+'source-inventory'),'utf8'),
    {module:mod,process,require:k=>({fs:io,path,child_process:subprocess}[k])});
const discover=mod.exports.discover;
function install(uid,name,loggingId) {
    const home=path.join(oap,'oap_'+uid);
    fs.mkdirSync(path.join(home,'source'),{recursive:true});
    fs.mkdirSync(path.join(home,'data'));
    fs.writeFileSync(path.join(home,'source','package.json'),JSON.stringify({
        name,version:'1.2.3',oapAppSettings:{loggingId}}));
    return path.join(home,'data');
}
try {
    const a=install(12240,'weather','WEAT'), b=install(12242,'other',hidden);
    fs.mkdirSync(path.join(a,'diagnostics','old'),{recursive:true});
    fs.writeFileSync(path.join(a,'diagnostics','old',hidden+'.log'),hidden);
    fs.writeFileSync(path.join(a,hidden+'.db'),hidden);
    fs.writeFileSync(path.join(a,hidden+'.log.gz'),hidden);
    fs.writeFileSync(path.join(b,'active.log'),'ERROR upload failed\n');
    fs.mkdirSync(path.join(root,'run/logntrace'),{recursive:true});
    fs.writeFileSync(path.join(root,'run/logntrace/44_WEAT.idlt'),hidden);
    fs.symlinkSync(a,path.join(b,'redirect'),process.platform==='win32'?'junction':'dir');
    const slots=[], history=collect(oap,null,now,slots);
    assert.strictEqual(history.apps[0][2],'no-log');
    const inv=discover(oap,slots,now,null,root);
    assert.strictEqual(calls.length,2);
    assert.strictEqual(inv.apps[1].skipped,1);
    assert(!JSON.stringify(inv).includes(hidden));
    assert.strictEqual(discover(oap,slots,now+599,inv,root),inv);
    assert.strictEqual(calls.length,2);
    inv.apps[0].path=hidden;
    inv.apps[1].loggingId=hidden;
    inv.journal.extra=hidden;
    inv.dlt.socket=hidden;
    history.apps.reverse();
    fs.writeFileSync(path.join(root,'app-history.json'),JSON.stringify(history));
    const file=path.join(root,'log-sources.json');
    fs.writeFileSync(file,JSON.stringify(inv));
    const body=log.payload(root,root).body;
    assert(!body.includes(hidden) && !body.includes('"12240"') && !body.includes('my-weather.service'));
    const data=JSON.parse(body.split('\n')[1]), src=data.sources;
    assert.strictEqual(data.apps[src.rows[0][0]][0],'weather');
    assert.deepStrictEqual(src.rows[0].slice(1),['present','WEAT',true,true,0,1,1,0,1,0,0]);
    assert.deepStrictEqual(src.rows[1].slice(2,6),['',null,false,1]);
    assert(src.journal.weatherUnit && src.journal.trafficUnit && src.dlt.files===1);
    assert.strictEqual(log.reportStatus(root,root).scanned,2);
    mode='ETIMEDOUT';
    const timed=discover(oap,slots,now+601,inv,root);
    assert.strictEqual(timed.journal.uidIndex,'timeout');
    assert.strictEqual(timed.apps[0].uidSeen,undefined);
    mode='ENOENT';
    slots[0].version='1.2.4';
    assert.strictEqual(discover(oap,slots,now+2,inv,root).journal.uidIndex,'missing');
    fs.writeFileSync(file,'{');
    assert(!JSON.parse(log.payload(root,root).body.split('\n')[1]).sources);
    console.log('Log inventory: metadata only, DLT, journal index, privacy, links, cache, failure isolation passed');
} finally { fs.rmSync(root,{recursive:true,force:true}); }
