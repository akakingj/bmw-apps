'use strict';
const fs=require('fs'), assert=require('assert'), path=require('path'), os=require('os');
const vm=require('vm'), {EventEmitter}=require('events');
const history=require('../components/cluster-light-keeper-helper/files/network-history');
const root='../apps/cluster_light_keeper/';
const logger=require(root+'connection-log');
const client=require(root+'dns-client');
const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'connected-')));
const meta={id:1508482005,private:true,visibility:'private',has_issues:true,full_name:'alexp50/bmw-connecteddrive-logs'};
const token='github_pat_'+'x'.repeat(60);
const lease=JSON.stringify({dns:['192.0.2.1']});

async function mock(options) {
    const requests=[];
    const mod={};
    const phone='/var/opt/mgu-cluster-light-keeper/phone-23';
    const phoneKey=phone+'/upload.token';
    let temp=null,stored=null,flushed=false;
    const io=Object.assign({},fs,{
        lstatSync(file){
            if (file===phone && options.pair) return {isDirectory:()=>true,uid:23,mode:0o700};
            if (file.startsWith(dir)) return fs.lstatSync(file);
            if (file.endsWith('network-history.json')) throw Error('missing');
            return {size:100,isFile:()=>true,uid:23,mode:0o600,nlink:1};
        },
        realpathSync:x=>x,
        openSync(file,flags,mode){
            if(typeof file==='string' && file.startsWith(phone+'/.new-')){
                assert(options.pair && flags==='wx' && mode===0o600);
                temp=file; return 7654;
            }
            return fs.openSync(file,flags,mode);
        },
        fchmodSync(fd,mode){assert(fd===7654 && mode===0o600);},
        writeFileSync(file,body,opts){
            if(file===7654){assert.strictEqual(body,token); return;}
            fs.writeFileSync(file,body,opts);
        },
        fsyncSync(fd){assert.strictEqual(fd,7654);flushed=true;},
        closeSync(fd){assert.strictEqual(fd,7654);},
        renameSync(src,dest){
            if(dest===phoneKey){assert(flushed && src===temp);stored=token;return;}
            fs.renameSync(src,dest);
        },
        unlinkSync(file){if(file!==temp)fs.unlinkSync(file);},
        readFileSync(file){
            if(file===phoneKey)return stored || '';
            if (file.endsWith('upload.token')) return options.noKey?'':token;
            if (file.endsWith('uplink.json') || file.endsWith('lease.json')) return options.noLink?'{}':lease;
            return fs.readFileSync(file,'utf8');
        }
    });
    const https={request(opts,cb){
        assert.strictEqual(opts.hostname,'api.github.com');
        assert.strictEqual(opts.rejectUnauthorized,true);
        assert.strictEqual(opts.headers.Authorization,'Bearer '+token);
        requests.push(opts.method);
        const req=new EventEmitter();
        req.end=body=>{
            const res=new EventEmitter();
            const sending=opts.method==='POST';
            res.statusCode=options.status || (sending?201:200);
            res.resume=res.setEncoding=()=>{};
            const issue={number:36,html_url:'https://github.com/alexp50/bmw-connecteddrive-logs/issues/36'};
            if (sending) {
                assert.strictEqual(opts.path,'/repos/alexp50/bmw-connecteddrive-logs/issues');
                assert(!body.includes(token) && !body.includes('PRIVATE'));
            }
            cb(res);
            res.emit('data',JSON.stringify(sending?issue:options.repo || meta));
            res.emit('end');
        };
        return req;
    }};
    const imports={fs:io,https,path,crypto:require('crypto'),net:require('net'),dns:require('dns'),'./dns-client':client,'./report-message':require('../apps/cluster_light_keeper/report-message')};
    vm.runInNewContext(fs.readFileSync(require.resolve(root+'connection-log'),'utf8'),{
        module:mod,process:{getuid:()=>23},require:n=>imports[n],setTimeout,clearTimeout,Buffer});
    if(options.pair){
        const api=mod.exports;
        const current=()=>!options.cancel || !requests.length;
        const result=await api.installPhoneToken(token,api.pairingLink(dir),current).then(()=>true,e=>e.message);
        assert.strictEqual(api.hasCredential(),result===true);
        assert.strictEqual(!!temp,result===true);
        if(result!==true)return [result,requests];
    }
    const result=await mod.exports.upload(dir).catch(e=>e.message);
    return [result,requests];
}
async function run(){
    let size=8342;
    const fake={realpathSync:x=>x,lstatSync:()=>({size,isFile:()=>true,mtime:new Date(100000)}),
        readFileSync:file=>{
            assert(!file.endsWith('weatherDataCache.json'));
            if(file.endsWith('weather.json')) return '{"userId":"12345"}';
            return file.startsWith('/etc')?'nameserver 127.0.0.1':'nameserver 160.48.199.226';
        }};
    const current=history.snapshot(fake);
    assert.deepStrictEqual(current,{resolver:'local',upstream:'bmw',cache:'present',written:100});
    let rows=history.append([],current,100000);
    assert.strictEqual(history.append(rows,current,101000),null);
    size=2;
    rows=history.append(rows,history.snapshot(fake),103000);
    assert.strictEqual(rows[1].cache,'empty');
    for(let i=1;i<=180;i++) rows=history.append(rows,current,i*1000000);
    assert.strictEqual(rows.length,160);
    rows[0].secret='PRIVATE';
    fs.writeFileSync(path.join(dir,'network-history.json'),JSON.stringify({rows}));
    const sample={remote:'refused',loopback:'ok',system:'ok',ip:'PRIVATE'};
    for(let i=0;i<53;i++) logger.save(dir,'check',{result:'localonly',cache:current,
        weather:sample,rtti:sample},i%2?'PRIVATE':'BMW mobile data: connected  /  LTE');
    const displayStatus=path.join(dir,'status.json');
    fs.writeFileSync(displayStatus, JSON.stringify({version:'0.13.0',display:{phase:'unsupported',
        reason:'version',config:{enabled:true,health:true,dpf:false,regen:'PRIVATE',secret:'PRIVATE'}}}));
    const report=logger.payload(dir,dir);
    assert(!report.body.includes('PRIVATE') && report.body.includes('LTE'));
    const parsed=JSON.parse(report.body.split('\n')[1]);
    assert.deepStrictEqual(parsed.clusterDisplay,{version:'0.13.0',phase:'unsupported',
        reason:'version',enabled:true,health:true,dpf:false});
    fs.writeFileSync(displayStatus, 'incomplete');
    assert(!JSON.parse(logger.payload(dir,dir).body.split('\n')[1]).clusterDisplay);
    fs.unlinkSync(displayStatus);
    assert.strictEqual(parsed.checks.length,48);
    assert.strictEqual(parsed.history.length,160);
    assert.strictEqual(parsed.checks[0].weather.remote,'refused');
    assert(report.body.length<65536);
    assert.deepStrictEqual(await mock({}),[36,['GET','POST']]);
    assert.deepStrictEqual(await mock({noKey:true}),['setup',[]]);
    assert.deepStrictEqual(await mock({pair:true,noKey:true}),[36,['GET','GET','POST']]);
    assert.deepStrictEqual(await mock({pair:true,noKey:true,repo:{...meta,private:false}}),['private',['GET']]);
    assert.deepStrictEqual(await mock({pair:true,noKey:true,cancel:true}),['expired',['GET']]);
    assert.deepStrictEqual(await mock({noLink:true}),['uplink',[]]);
    for (const change of [{private:false},{id:23},{visibility:'public'},{has_issues:false}])
        assert.deepStrictEqual(await mock({repo:Object.assign({},meta,change)}),['private',['GET']]);
    assert.deepStrictEqual(await mock({status:302}),['rejected',['GET']]);
    assert.deepStrictEqual(await mock({status:403}),['auth',['GET']]);
    console.log('Report: bounded history, redaction, private target, permissions and confirmed issue passed');
}
run().catch(e=>{console.error(e);process.exitCode=1;}).then(()=>{
    for(const n of ['network-history.json','connecteddrive.json','report-delivery.json','report-mode.json','report-upload.lock']) {
        const file=path.join(dir,n); if(fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(dir);
});
