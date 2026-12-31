'use strict';
const fs=require('fs'), os=require('os'), path=require('path'), assert=require('assert'), vm=require('vm');
const EventEmitter=require('events').EventEmitter;
const {collect}=require('../components/cluster-light-keeper-helper/files/app-logs');
const log=require('../apps/cluster_light_keeper/connection-log');
const client=require('../apps/cluster_light_keeper/dns-client');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ct-apps-')));
const app=path.join(root,'oap_12222'), dir=path.join(app,'data');
const fixture='2026-12-10T12:00:00.000Z ';
const file=path.join(dir,'sample.log');
const secret='PRIVATE_LOCATION_AND_VIN';
let clock=1800000000;
function install(uid,id) {
    const home=path.join(root,'oap_'+uid);
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(home,'data'));
    fs.mkdirSync(path.join(home,'source'));
    fs.writeFileSync(path.join(home,'source','package.json'),JSON.stringify({name:id,version:'0.3.2'}));
}
function inventory() {
    install(12222,'sample');
    install(12223,'no_file');
    install(12224,'third_party');
    fs.writeFileSync(file,fixture+'INFO '+secret+'\n'+fixture+'SDK_ERROR INVALID_MODELID: '+secret+'\n'+fixture+'WARN renderd: connection closed\n');
    const other=path.join(root,'oap_12224','data');
    fs.writeFileSync(path.join(other,'different.log'),fixture+'ERROR ETIMEDOUT '+secret+'\n');
    fs.writeFileSync(path.join(other,'settings.json'),fixture+'FATAL hidden\n');
    fs.linkSync(file,path.join(other,'bad.log'));
    let state=collect(root,null,clock);
    assert.strictEqual(state.fatal,0);
    assert.strictEqual(state.apps[2][2],'partial');
    assert.strictEqual(state.apps[0][3],0,'hard link skipped');
    fs.unlinkSync(path.join(other,'bad.log'));
    state=collect(root,state,clock);
    assert.strictEqual(state.apps.length,3);
    assert.strictEqual(state.apps[1][2],'no-log');
    assert.deepStrictEqual(state.apps[0].slice(3,7),[3,1,1,0]);
    assert.deepStrictEqual(state.events.map(e=>e[3]),['timeout','invalid-model','renderer']);
    assert(!JSON.stringify(state).includes(secret));
    assert.deepStrictEqual(collect(root,state,clock+40),state,'no recount on idle pass');
    fs.appendFileSync(file,fixture+'FATAL uncaught: '+secret);
    state=collect(root,state,clock);
    assert.strictEqual(state.fatal,0,'wait for complete lines');
    fs.appendFileSync(file,'\n');
    fs.renameSync(file,file+'.1');
    fs.writeFileSync(file,fixture+'ERROR DNS ECONNRESET\n');
    state=collect(root,state,clock);
    assert.strictEqual(state.fatal,1);
    assert.strictEqual(state.apps[0][3],5,'tail of rotated file included exactly once');
    fs.writeFileSync(file,fixture+'ERROR EACCES '+secret+'\n');
    state=collect(root,state,clock);
    assert.strictEqual(state.events.slice(-1)[0][3],'permission');
    assert.strictEqual(state.apps[0][3],6,'truncate and rewrite');
    fs.appendFileSync(file,(fixture+'ERROR ECONNREFUSED '+secret+'\n').repeat(800));
    state=collect(root,state,clock);
    assert.strictEqual(state.apps[0][2],'partial');
    assert.strictEqual(state.events.slice(-1)[0][3],'refused');
    assert(state.events.slice(-1)[0][4]>1);
    return state;
}
function startupErrors() {
    const home=fs.mkdtempSync(path.join(root,'startup-'));
    const slot=path.join(home,'oap_12223');
    for (const dir of ['source','data']) fs.mkdirSync(path.join(slot,dir),{recursive:true});
    fs.writeFileSync(path.join(slot,'source','package.json'),JSON.stringify({name:'sample',version:'1.0'}));
    const file=path.join(slot,'data','sample.log');
    const units="CurrentVehicleUnits::initVehicleDataProxy failed due to TypeError: Cannot read property 'getValue' of undefined";
    const lines=[
        'SDK_ERROR Error: '+units, 'SDK_ERROR OnlineApp::process#unhandledRejection UNHANDLED REJECTION.',
        'SDK_ERROR { Error: '+units, 'SDK_ERROR Promise {\n  <rejected> '+units,
        'INFO initialized (start reason AUTOSTART)', 'INFO renderd: connected',
        'SDK_ERROR INVALID_MODELID', 'INFO exit code 0'
    ];
    fs.writeFileSync(file,lines.map(s=>fixture+s+'\n').join(''));
    const state=collect(home,null,clock);
    assert.deepStrictEqual(state.apps[0].slice(4,7),[0,5,0]);
    assert.strictEqual(state.fatal,0);
    assert.deepStrictEqual(state.events.map(e=>e[3]),['units-read','rejection','units-read','other','startup','renderer-online','invalid-model','exit']);
    const legacy={schema:1,apps:[],cursors:state.cursors,events:[],fatal:15};
    legacy.apps=[state.apps[0].slice()];
    legacy.apps[0][6]=7;
    const migrated=collect(home,legacy,clock);
    assert.strictEqual(migrated.apps[0][6],0);
    assert.strictEqual(migrated.fatal,15);
    assert.deepStrictEqual(collect(home,migrated,clock+40),migrated);
    fs.appendFileSync(file,fixture+'SDK_ERROR '+units.replace('getValue','subscribe')+'\n'+
        fixture+'FATAL uncaught: TypeError: '+secret+'\n    at fn (file.js:1)\n'+fixture+'FATAL exit code 1 rss=24MB\n');
    const failure=collect(home,legacy,clock);
    assert.strictEqual(failure.fatal,16);
    assert.strictEqual(failure.apps[0][6],1);
    const replay=collect(home,{...legacy,cursors:failure.cursors},clock);
    assert.strictEqual(replay.fatal,15,'previous fatal not sent again');
    assert.strictEqual(replay.apps[0][6],1);
    fs.writeFileSync(path.join(home,'app-history.json'),JSON.stringify(failure));
    const body=log.payload(home,home).body;
    for (const code of ['rejection','units-read','units-subscribe','crash']) assert(body.includes('"'+code+'"'));
    for (const raw of [secret,'getValue','CurrentVehicleUnits','file.js']) assert(!body.includes(raw));
}
async function schedule(state) {
    const mod={}, posts=[], token='github_pat_'+'x'.repeat(60);
    let link=false, lost=false, reqs=0;
    const io=Object.assign({},fs,{
        lstatSync(name){
            if (name.startsWith(root)) {
                const stat=fs.lstatSync(name);
                if (name.endsWith('.lock')) stat.mtime=new Date(clock*1000);
                return stat;
            }
            return {isFile:()=>true,nlink:1,uid:12222,mode:0o600,size:128};
        },
        realpathSync:name=>name,
        readFileSync(name) {
            if (name.endsWith('app-history.json')) return JSON.stringify(state);
            if (name.endsWith('system-history.json')) return JSON.stringify({schema:1,at:clock,
                rows:[[clock,'sample','warn','timeout',1,'weather timeout '+secret,'0.3.2','uid']]});
            if (name.endsWith('log-sources.json')) return JSON.stringify({schema:1,at:clock,
                apps:[{id:'sample',version:'0.3.2',loggingId:'TEST',state:'present',path:secret}]});
            if (name.endsWith('upload.token')) return token;
            if (name.endsWith('lease.json')) return link?'{"dns":["192.0.2.1"]}':'{}';
            return fs.readFileSync(name,'utf8');
        }
    });
    const https={request(options,callback) {
        reqs++;
        const req=new EventEmitter();
        req.end=body=>{
            const post=options.method==='POST', res=new EventEmitter();
            const info={id:1508482005,private:true,visibility:'private',has_issues:true,full_name:'alexp50/bmw-connecteddrive-logs'};
            if (post) {
                const report=JSON.parse(body);
                assert(!body.includes(token) && !body.includes(secret) && !body.includes('cursors'));
                assert(report.body.length<=60000+16);
                const data=JSON.parse(report.body.split('\n')[1]);
                assert(data.apps.length===3 && data.events.length && !data.checks.length);
                assert(data.eventFields[5]==='message' && data.events.some(e=>e[5].includes('EACCES')));
                assert.strictEqual(data.sources.rows[0][2],'TEST');
                assert.strictEqual(data.system.rows[0][5],'weather timeout ...');
                const number=posts.length+1;
                posts.push({number,title:report.title,reason:data.reason,
                    html_url:'https://github.com/alexp50/bmw-connecteddrive-logs/issues/'+number});
                if (lost) {lost=false; req.emit('error',Error('lost')); return;}
            }
            res.statusCode=post?201:200;
            res.setEncoding=res.resume=()=>{};
            callback(res);
            res.emit('data',JSON.stringify(post?posts[posts.length-1]:options.path.includes('?')?posts.slice(-1):info));
            res.emit('end');
        };
        return req;
    }};
    const deps={fs:io,https,path,net:require('net'),dns:require('dns'),'./dns-client':client,'./report-message':require('../apps/cluster_light_keeper/report-message')};
    class Time extends Date { static now(){return clock*1000;} }
    vm.runInNewContext(fs.readFileSync(require.resolve('../apps/cluster_light_keeper/connection-log'),'utf8'),
        {module:mod,process:{getuid:()=>12222,pid:32},require:n=>deps[n],setTimeout,clearTimeout,Buffer,Date:Time});
    const api=mod.exports, send=()=>api.automatic(dir);
    state.fatal=0;
    assert.strictEqual(await send(),null);
    assert(!reqs);
    api.setAutomatic(dir,true);
    assert.strictEqual(await send(),null);
    assert.strictEqual(api.reportStatus(dir).error,'uplink');
    link=true;
    clock+=899;
    await send();
    assert(!reqs,'offline backoff');
    clock++;
    const first=send();
    await assert.rejects(api.upload(dir),/busy/);
    assert.strictEqual(await first,1);
    state.fatal++;
    clock+=3599;
    assert.strictEqual(await send(),null);
    clock++;
    lost=true;
    assert.strictEqual(await send(),null);
    assert.strictEqual(posts.length,2);
    clock+=900;
    assert.strictEqual(await send(),2);
    assert.strictEqual(posts.length,2,'lost confirmation recovered without repeat POST');
    clock+=86399;
    assert.strictEqual(await send(),null);
    clock++;
    assert.strictEqual(await send(),3);
    assert.deepStrictEqual(posts.map(p=>p.reason),['daily','crash','daily']);
    api.setAutomatic(dir,false);
    clock+=90000;
    assert.strictEqual(await send(),null);
    assert.strictEqual(await api.upload(dir),4);
    assert.strictEqual(api.reportStatus(dir).number,4);
    assert(!api.reportStatus(dir).enabled);
}
async function background(version,owner) {
    // Boot the actual service entry point without a car or a root account.
    let uid=0,gid=0,groups=[],sends=0,failures=0;
    const svc={platform:'linux',getuid:()=>uid,getgid:()=>gid,
        setgroups:v=>{groups=v;},setuid:v=>{uid=v;},setgid:v=>{gid=v;}};
    const io={
        existsSync:()=>false,lstatSync:()=>({uid:owner,isFile:()=>true,isDirectory:()=>true,mode:0o600,nlink:1}),
        realpathSync:x=>x,statSync:()=>({gid:5050}),readFileSync:()=> 'mgu_persist:x:5050:\n'
    };
    const deps={
        fs:io,path,'./keeper':{locations:()=>({tool:root}),keeperPackage:()=>({version,home:app,uid:12222})},
        './connection-log':{hasCredential:()=>{
            assert.deepStrictEqual([uid,gid,...groups],[12222,12222,5050]);
            return owner===uid;
        },automatic:async d=>{
            assert.strictEqual(d,dir);
            assert.deepStrictEqual([uid,gid,...groups],[12222,12222,5050]);
            sends++;
        }}
    };
    const source=fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/send-reports'),'utf8');
    await vm.runInNewContext(source,{require:k=>deps[k],process:svc,console:{error:()=>failures++}});
    assert.strictEqual(failures,0);
    return sends;
}
function errors() {
    const home=fs.mkdtempSync(path.join(root,'errors-'));
    function folder(uid,name) {
        const slot=path.join(home,'oap_'+uid);
        for (const dir of ['source','data/logs']) fs.mkdirSync(path.join(slot,dir),{recursive:true});
        fs.writeFileSync(path.join(slot,'source','package.json'),JSON.stringify({name,version:'2.8.33'}));
        return path.join(slot,'data');
    }
    const lamps=folder(12244,'ambient_config2'), other=folder(12246,'unrelated');
    const lampFile=path.join(lamps,'ambient.log.2');
    fs.writeFileSync(lampFile,['high','high','cornL','cornR'].map(s=>fixture+'INFO strobe: '+s+' refused (NRC 22)\n').join('')+
        fixture+'INFO strobe: other ways to the lamps: flm@43 7F 22 31, fle@44 none\n');
    const unsafe='WBA12345678901234 44.23456 26.90456 /private/user/secret.txt https://example.test/abc github_pat_'+secret;
    fs.writeFileSync(path.join(other,'logs','app.jsonl'),JSON.stringify({level:50,msg:'connection failed '+unsafe,time:clock*1000})+'\n');
    fs.writeFileSync(path.join(other,'errors.txt'),'upload failed HTTP 403 Bearer '+secret+'\n');
    fs.writeFileSync(path.join(other,'settings.jsonl'),'FATAL credentials\n');
    const state=collect(home,{schema:1,classifier:2,cursors:[],fatal:6},clock);
    assert.strictEqual(state.fatal,6);
    assert.strictEqual(state.events.length,6);
    assert.strictEqual(state.events[0][4],2);
    assert.deepStrictEqual(state.events[0].slice(5),['strobe: high refused (NRC 22)','2.8.33','log']);
    assert(state.events[3][5].includes('flm NRC 31'));
    assert(state.events.some(e=>e[5].includes('HTTP 403') && e[7]==='scan'));
    assert(state.events.some(e=>e[5].includes('connection failed') && e[7]==='log'));
    const banned=[secret,'WBA123','44.234','26.904','secret.txt','example.test','github_pat_'];
    for (const word of banned) assert(!JSON.stringify(state).includes(word));
    const busy=path.join(other,'busy.log');
    fs.writeFileSync(busy,('ERROR '+'connection reset '.repeat(8)+'\nWARN '+'renderer failed '.repeat(8)+'\n').repeat(105));
    let next=collect(home,state,clock);
    for (let i=0;i<2;i++) {
        fs.appendFileSync(busy,fs.readFileSync(busy));
        next=collect(home,next,clock+80*(i+1));
    }
    assert.strictEqual(next.events.length,300);
    next.events[0][5]+=' '+unsafe;
    const rows=Array.from({length:160},(_,i)=>({at:clock+i,resolver:'local',upstream:'bmw',cache:'present',written:clock}));
    fs.writeFileSync(path.join(home,'network-history.json'),JSON.stringify({rows}));
    fs.writeFileSync(path.join(home,'app-history.json'),JSON.stringify(next));
    fs.writeFileSync(path.join(home,'status.json'),JSON.stringify({
        version:'0.18.3',display:{phase:'ready'},gong:'ready',mini:true,alertsOff:false,
        greenEvent:{at:clock,result:'requested',token:unsafe,extra:unsafe}
    }));
    const body=log.payload(home,home).body;
    assert.deepStrictEqual(JSON.parse(body.split('\n')[1]).greenLight,
        {version:'0.18.3',disk:'ready',route:'direct-poc',alertsOff:false,result:'requested',at:clock});
    fs.writeFileSync(path.join(home,'status.json'),JSON.stringify({
        version:'0.18.4',display:{phase:'ready'},gong:'ready',mini:true,alertsOff:false,
        greenInstance:unsafe,greenEvent:{at:clock,result:'playing',route:'preview-poc',token:unsafe}
    }));
    const playback=log.payload(home,home).body;
    assert.deepStrictEqual(JSON.parse(playback.split('\n')[1]).greenLight,
        {version:'0.18.4',disk:'ready',route:'preview-poc',alertsOff:false,result:'playing',at:clock});
    for (const word of banned) assert(!body.includes(word) && !playback.includes(word));
    const data=JSON.parse(body.split('\n')[1]);
    assert(data.shortened && body.length<60100);
    for (const name of ['high','cornL','cornR']) assert(data.events.some(e=>e[5].includes(name+' refused (NRC 22)')));
    assert(data.events.some(e=>e[1]==='unrelated' && e[5].includes('HTTP 403')));
}
function stress() {
    const apps=[],events=[];
    for (let n=0;n<251;n++) {
        const name='app'+n+'x'.repeat(52);
        apps.push([name,'12345.12345.12345.12345','partial',1000000,1234,1000,123,clock]);
        events.push([clock,name,'error','renderer',100]);
    }
    fs.writeFileSync(path.join(root,'app-history.json'),JSON.stringify({schema:1,apps,events}));
    const flag={remote:'refused',loopback:'timeout',system:'noanswer'};
    for(let n=0;n<48;n++) log.save(dir,'check',{result:'refused',weather:flag,rtti:flag},'BMW mobile data: connected  /  LTE');
    const body=log.payload(dir,root).body;
    const data=JSON.parse(body.split('\n')[1]);
    assert(body.length<65536 && data.apps.length===251 && data.events.length && data.shortened);
}
async function run(){
    try {
        await schedule(inventory());
        assert.strictEqual(await background('0.7.1',12222),1);
        assert.strictEqual(await background('0.7.2',12222),1);
        assert.strictEqual(await background('0.7.3',12222),1);
        assert.strictEqual(await background('0.8.0',12222),1);
        assert.strictEqual(await background('0.8.1',12222),1);
        assert.strictEqual(await background('0.8.2',12222),1);
        assert.strictEqual(await background('0.8.3',12222),1);
        assert.strictEqual(await background('0.8.3',12223),0);
        assert.strictEqual(await background('0.8.4',12222),1);
        assert.strictEqual(await background('0.8.4',12223),0);
        assert.strictEqual(await background('0.8.5',12222),1);
        assert.strictEqual(await background('0.8.5',12223),0);
        assert.strictEqual(await background('0.8.6',12222),1);
        assert.strictEqual(await background('0.8.6',12223),0);
        assert.strictEqual(await background('0.8.7',12222),1);
        assert.strictEqual(await background('0.8.7',12223),0);
        assert.strictEqual(await background('0.8.8',12222),1);
        assert.strictEqual(await background('0.8.8',12223),0);
        assert.strictEqual(await background('0.8.9',12222),1);
        assert.strictEqual(await background('0.8.9',12223),0);
        assert.strictEqual(await background('0.8.10',12222),1);
        assert.strictEqual(await background('0.8.10',12223),0);
        assert.strictEqual(await background('0.8.11',12222),1);
        assert.strictEqual(await background('0.8.11',12223),0);
        assert.strictEqual(await background('0.8.12',12222),1);
        assert.strictEqual(await background('0.8.12',12223),0);
        assert.strictEqual(await background('0.8.13',12222),1);
        assert.strictEqual(await background('0.8.13',12223),0);
        assert.strictEqual(await background('0.8.14',12222),1);
        assert.strictEqual(await background('0.8.14',12223),0);
        assert.strictEqual(await background('0.8.15',12222),1);
        assert.strictEqual(await background('0.8.15',12223),0);
        assert.strictEqual(await background('0.8.16',12222),1);
        assert.strictEqual(await background('0.8.16',12223),0);
        assert.strictEqual(await background('0.8.17',12222),1);
        assert.strictEqual(await background('0.8.17',12223),0);
        assert.strictEqual(await background('0.8.18',12222),1);
        assert.strictEqual(await background('0.8.18',12223),0);
        assert.strictEqual(await background('0.8.19',12222),1);
        assert.strictEqual(await background('0.8.19',12223),0);
        assert.strictEqual(await background('0.8.20',12222),1);
        assert.strictEqual(await background('0.8.20',12223),0);
        assert.strictEqual(await background('0.8.21',12222),1);
        assert.strictEqual(await background('0.8.21',12223),0);
        assert.strictEqual(await background('0.8.22',12222),1);
        assert.strictEqual(await background('0.8.22',12223),0);
        assert.strictEqual(await background('0.8.23',12222),1);
        assert.strictEqual(await background('0.8.23',12223),0);
        assert.strictEqual(await background('0.9.0',12222),1);
        assert.strictEqual(await background('0.9.0',12223),0);
        assert.strictEqual(await background('0.9.1',12222),1);
        assert.strictEqual(await background('0.9.1',12223),0);
        assert.strictEqual(await background('0.9.2',12222),1);
        assert.strictEqual(await background('0.9.2',12223),0);
        assert.strictEqual(await background('0.9.3',12222),1);
        assert.strictEqual(await background('0.9.3',12223),0);
        assert.strictEqual(await background('0.8.24',12222),0);
        startupErrors();
        errors();
        assert.strictEqual(await background('0.7.0',12222),0);
        stress();
        console.log('Private reports: coverage, rotation, redaction, offline retry, crash limit and lost confirmation passed');
    } finally { fs.rmSync(root,{recursive:true,force:true}); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
