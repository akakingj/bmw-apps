'use strict';
const fs=require('fs'), os=require('os'), path=require('path'), assert=require('assert'), vm=require('vm');
const helper='../components/cluster-light-keeper-helper/files/';
const {collect}=require(helper+'app-logs');
const log=require('../apps/cluster_light_keeper/connection-log');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'seven-journal-')));
const now=Math.floor(Date.now()/1000), hidden='SENSITIVE_VALUE';
const mod={}, calls=[];
let mode='ok';
function line(uid,msg,extra) {
    return JSON.stringify(Object.assign({_UID:uid,MESSAGE:msg,PRIORITY:'6',
        __REALTIME_TIMESTAMP:String((now-2)*1e6)},extra));
}
const subprocess={spawnSync(bin,args,opts) {
    calls.push(args);
    assert(['/usr/bin/journalctl','/bin/journalctl'].includes(bin));
    assert(!args.includes('-f') && !opts.shell && opts.timeout<=650);
    assert(!args.some(a=>a.includes(hidden) || a==='_UID=12201'));
    if (mode!=='ok') return {error:{code:mode}};
    if (args.includes('-F')) return {status:0,stdout:'traffic-handler.service\nother.service\nweather;bad.service\n'};
    assert(args.includes('-b') && args.includes('json') && args.some(a=>a.startsWith('--since=@')));
    const lines=[
        line('12245','weather lookup failed HTTP 503 Bearer '+hidden),
        line('12245','weather lookup failed HTTP 503 Bearer '+hidden),
        line('12245','weather forecast updated'),
        line('12245','weather timeout',{__REALTIME_TIMESTAMP:'1000000'}),
        line('12246','connection reset '+hidden,{PRIORITY:'3'}),
        line('3000','error password '+hidden),
        line('5','RTTI disconnected '+hidden,{PRIORITY:'4',_SYSTEMD_UNIT:'traffic-handler.service'})
    ];
    return {status:0,stdout:lines.join('\n')};
}};
vm.runInNewContext(fs.readFileSync(require.resolve(helper+'system-log'),'utf8'),
    {module:mod,process,Buffer,require:k=>({fs,path,child_process:subprocess,
        './app-logs':require(helper+'app-logs'),'./report-message':require(helper+'report-message')}[k])});
const scan=mod.exports.collect;
try {
    const dir=path.join(root,'traces');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'01_dltd.idlt'),'Tracing OFF: Switched to log mode off state '+hidden);
    fs.writeFileSync(path.join(dir,'a.dlt'),Buffer.from([68,76,84,1,1,2]));
    fs.writeFileSync(path.join(dir,'b.idlt'),Buffer.from([0,5,4,0]));
    fs.writeFileSync(path.join(dir,'c.idlt'),hidden);
    const slots=[{uid:12245,id:'weather',version:'1.0'},{uid:12246,id:'news',version:'1.1'},
        {uid:12201,id:'slot_12201',version:''}];
    const inv={journal:{trafficUnit:true}};
    const sys=scan(slots,inv,now,null,dir);
    assert.strictEqual(sys.rows.length,3);
    assert.strictEqual(sys.rows.find(r=>r[1]==='weather')[4],2);
    assert.strictEqual(sys.rows.find(r=>r[1]==='news')[3],'reset');
    assert(sys.rows.some(r=>r[1]==='traffic-service'));
    assert.strictEqual(sys.traces.formats.daemonState,1);
    assert.strictEqual(sys.traces.formats.storageV1,1);
    assert.strictEqual(sys.traces.formats.text,1);
    assert.strictEqual(sys.traces.formats.binary,1);
    assert.strictEqual(scan(slots,inv,now+40,sys,dir),sys);
    assert.strictEqual(calls.length,4);
    assert.deepStrictEqual(scan(slots,inv,now+100,sys,dir).rows,sys.rows);
    mode='ETIMEDOUT';
    const timed=scan(slots,inv,now+200,sys,dir);
    assert.strictEqual(timed.status.weatherTraffic,'timeout');
    assert.strictEqual(timed.rows.length,3);
    fs.writeFileSync(path.join(root,'system-history.json'),JSON.stringify(timed));
    assert.strictEqual(log.reportStatus(root,root).journalFailed,true);
    assert(!JSON.stringify(sys).includes(hidden));
    sys.traces.formats[hidden]=1;
    sys.rows.push([now,'weather','error','other',1,'token '+hidden,hidden,'uid']);
    sys.rows[0][5]+=' '+hidden;
    fs.writeFileSync(path.join(root,'system-history.json'),JSON.stringify(sys));
    fs.writeFileSync(path.join(root,'app-history.json'),JSON.stringify({schema:1,classifier:3,events:[],
        apps:slots.map(s=>[s.id,s.version,'no-log',0,0,0,0,0])}));
    const body=log.payload(root,root).body;
    assert.strictEqual(log.reportStatus(root,root).journalFailed,false);
    assert(!body.includes(hidden) && !body.includes('traffic-handler.service'));
    assert.strictEqual(JSON.parse(body.split('\n')[1]).system.rows.length,3);
    assert(body.includes('HTTP 503'));
    const app=path.join(root,'oap_12247');
    for (const name of ['data','source']) fs.mkdirSync(path.join(app,name),{recursive:true});
    fs.writeFileSync(path.join(app,'source/package.json'),JSON.stringify({name:'ambient_config2',version:'2.8.33'}));
    fs.writeFileSync(path.join(app,'data/a.log'),new Date(now*1000).toISOString()+
        ' INFO strobe: other ways to the lamps: flm@43 7F 22 31, fle@44 none, flm2@43 42 bytes, bdc 7F 22 31, g05 130 bytes\n');
    const before=collect(root,null,now);
    delete before.lampDetail;
    before.events[0][5]='... bytes';
    const recovered=collect(root,before,now+40);
    assert.deepStrictEqual(recovered.apps,before.apps);
    assert.strictEqual(recovered.events[0][5],'lamp probe: flm NRC 31, fle none, flm2 42 bytes, bdc NRC 31, g05 130 bytes');
    assert.strictEqual(require(helper+'report-message').excerpt(recovered.events[0][5]),recovered.events[0][5]);
    console.log('Private system diagnostics: filtering, dedup, trace format, timeout, redaction and lamp replay passed');
} finally { fs.rmSync(root,{recursive:true,force:true}); }
