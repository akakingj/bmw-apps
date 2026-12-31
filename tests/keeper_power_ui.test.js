'use strict';

// Exercise the combined app, its actual controller and the kit transport with a
// simulated vehicle. No bindings to the MGU, vehicle secrets or live traffic.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const { Recorder, play } = require('../kit/runtime/record');
const { Canvas } = require('../kit/runtime/canvas');
const { bench, verifier } = require('./vehicle_power_down.test');
const root = '../apps/cluster_light_keeper/';
const spec = require(root + 'app.json');
const read = file => fs.readFileSync(require.resolve(root + file), 'utf8');
const imports = {
    './connection-log':{save(){},async upload(){return 42;},auto:false,
        paired:true,
        reportStatus(){return {total:19,readable:12,scanned:19,journal:3,paired:this.paired,enabled:this.auto,number:this.paired?41:null,last:1797857000,
            entries:Array.from({length:19},(_,i)=>({id:['cluster_light_keeper','cluster_functions','ambient_config','rear_comfort'][i]||'log_'+i,
                version:'1.0',coverage:i===1?'partial':i<12?'read':'no-log',journal:i===2,trace:i===3}))};},
        setAutomatic(dir,on){this.auto=on;}},
    ...require('./keeper_home_fixture'),
    './kit/diag': require('../kit/runtime/diag'),
    './interface': require(root + 'interface'),
    './sedan': require(root + 'sedan'),
    './power-controller': require(root + 'power-controller'),
    './power-monitor': require(root + 'power-monitor'),
    './power-view': require(root + 'power-view'),
    './power-cabin': require(root + 'power-cabin'),
    './power-aux': require(root + 'power-aux'),
    './battery-share': {publish(){return true;}},
    './pair-qr':require(root+'pair-qr'),
    './pair-phone':{starts:0,stops:0,start(dir,current,notify){
        this.starts++;
        this.notify=notify;
        this.current=current;
        return {stop:()=>{this.stops++;}};
    }},
    './batteries': require('../components/cluster-light-keeper-helper/files/batteries'),
};
function loadPower(requests,reports=imports['./connection-log']) {
    const page={exports:{}};
    const deps=Object.assign({},imports,{'./connection-log':reports,'./dns-client':Object.assign({},require(root+'dns-client'),{
        mobile:async()=>'BMW mobile data: connected  /  LTE',
        request:(action,issue)=>new Promise(resolve=>requests.push({action,issue,resolve}))
    })});
    vm.runInNewContext(read('power-page.js'), {require:key=>deps[key],module:page,setTimeout,clearTimeout});
    return page.exports;
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function simulate(own) {
    const b = await bench();
    const requests=[];
    const reports=Object.assign({},imports['./connection-log']);
    let directCheck;
    const shown = {}, warnings = [];
    const enabled = {}, buttons = {}, events = {};
    let vehicleSpeed = 0, binds = 0, tick, frame;
    let renderer = own, parkReads = 0, finishPark;
    const ctx = {
        spec: {config: {vehicleVerifier: verifier}},
        app: {on(name, fn) { events[name] = fn; }},
        log: {info() {}, warn(msg) { warnings.push(msg); }},
        settings: {get() {}, set() { assert.fail('power must not edit settings'); }},
        onLayout(fn) { events.layout = fn; }, hideButton() {}, onTouch() {},
        signals: Object.assign({}, b.signals, {
            async proxy(iface) {
                ++binds;
                if (iface.endsWith('Vehicle2')) return {
                    getValue: async name => {
                        if (name!=='statusControlParkConsumer') return {speedVehicleCentreOfGravity:vehicleSpeed};
                        if (++parkReads===1) return new Promise(resolve=>{finishPark=resolve;});
                        return {controlParkConsumer:1};
                    }
                };
                return {};
            }
        }),
        ui: {
            isVisible: () => true, hasFocus: () => true, text() {},
            visible(id, value) { shown[id] = value; },
            enabled(id, value) { enabled[id] = value; },
            onClick(id, fn) { buttons[id] = fn; },
            onVisible(fn) { events.visible = fn; }, onFocus(fn) { events.focus = fn; },
            image(id, cv) { frame = cv; }
        },
        loop(id, fps, fn) { tick = fn; },
        canvas(w, h) { const cv = new Recorder(w, h);
            cv.own = renderer;
            cv.labels=[];
            cv.text=(...args)=>{cv.labels.push(args[0]);return Recorder.prototype.text.apply(cv,args);};
            return cv; }
    };
    const mocks = Object.assign({}, imports, {
        fs: {statSync() { throw Error('Cluster Functions not installed'); }},
        './kit/mgu': {run: app => app.start(ctx)},
        './power-page': loadPower(requests,reports), './mini-preview': {}
    });
    vm.runInNewContext(read('main.js'), {require: name => mocks[name]});
    tick();
    const powerKeys = ['DNS', 'UPLOAD', 'AUTO_REPORT', 'PAIR', 'DNS_FIX', 'CHECK', 'CANCEL', 'POWER_DOWN'];
    function checkTargets() {
        const keys = frame.targets.filter(t => powerKeys.includes(t.key)).map(t => t.key);
        assert.deepStrictEqual(keys.sort(), own ? powerKeys.filter(k => enabled['BTN_' + k]).sort() : [],
            'only enabled actions can receive a touch');
        for (const a of frame.targets.filter(t => powerKeys.includes(t.key))) {
            assert(a.x >= 0 && a.y >= 0 && a.x + a.w <= frame.w && a.y + a.h <= frame.h, a.key);
            for (const b of frame.targets) if (a !== b) {
                assert(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y,
                    a.key + ' overlaps ' + b.key);
            }
        }
    }
    const click = async id => {
        const target=own&&frame.targets.find(t=>t.key===id);
        if(own) assert(target,id+' missing from '+frame.targets.map(t=>t.key).join(', '));
        const cb=own?target.run:buttons['BTN_'+id];
        const job = cb();
        tick();
        await job;
        tick();
    };
    const preview = name => {
        checkTargets();
        if (!process.argv[2]) return;
        const cv = new Canvas(frame.w, frame.h);
        play(frame.words(), cv);
        fs.writeFileSync(path.join(process.argv[2], 'power-' + name + (own ? '' : '-bar') + '.png'), cv.png());
    };
    // Enter the same map destinations through touch and the native dial.
    let index=0;
    async function enter(id) {
        if(own) return click('HOME:'+id);
        const dst=imports['./home'].routes.findIndex(r=>r[0]===id);
        assert(dst!==-1,id);
        while(index!==dst) {
            await click('NEXT');
            index=(index+1)%imports['./home'].routes.length;
        }
        await click('CHANGE');
    }
    const back=own?'SVC:home':'HOME';
    const logs=()=>click(own?'SVC:1':'NEXT');
    const weather=()=>click(own?'SVC:0':'PREV');
    const shutdown=()=>click(own?'SVC:2':'PREV');
    async function startCheckPage() {
        await enter('weather');
        await shutdown();
        assert(frame.labels.includes('Shut down'));
    }
    buttons.BTN_POWER_DOWN();
    if(own){
        const initial=requests.length;
        const pairing=imports['./pair-phone'];
        reports.paired=false;
        await enter('weather'); await logs();
        assert.strictEqual(pairing.starts,0);
        assert(frame.labels.includes('Pair with iPhone') && !enabled.BTN_UPLOAD && !enabled.BTN_AUTO_REPORT);
        preview('unpaired');
        await click('PAIR');
        assert(pairing.current());
        const scan={phase:'scan',code:'123 456',expires:Date.now()+300000,
            url:'https://alexp50.github.io/bmw-apps/?v=2#v2.0000000000000.'+'x'.repeat(87)};
        pairing.notify(scan); tick();
        assert(frame.labels.includes(scan.code) && frame.labels.includes('Cancel pairing'));
        assert(!enabled.BTN_POWER_DOWN && !enabled.BTN_UPLOAD && !enabled.BTN_CHECK);
        preview('scan');
        await click('PAIR');
        assert(!pairing.current() && !frame.labels.includes(scan.code));
        await click('PAIR');
        pairing.notify(scan); tick();
        await click(back);
        assert(!pairing.current() && pairing.stops===2);
        await enter('weather'); await logs();
        await click('PAIR');
        pairing.notify({phase:'checking'}); tick();
        reports.paired=true;
        pairing.notify({phase:'paired'}); tick();
        assert(frame.labels.includes('Upload now') && frame.labels.includes('Pair a new token'));
        assert.strictEqual(requests.length,initial,'pairing does not implicitly upload');
        await click(back);
        for(const [route,key] of [['weather','DNS'],['logs','UPLOAD'],['shutdown','CHECK']]){
            await enter('weather');
            if(route==='logs') await logs();
            if(route==='shutdown') await shutdown();
            assert(frame.targets.some(t=>t.key===key),route);
            if(route==='shutdown')directCheck=frame.targets.find(t=>t.key==='CHECK');
            assert(!enabled.BTN_POWER_DOWN);
            if (route==='logs') {
                assert(frame.labels.includes('12 of 19 slots with readable log files'));
                assert(frame.labels.includes('Log sources: 19 slots checked'));
                assert(frame.labels.includes('Journal: 3 redacted entries'));
                assert(frame.labels.includes('Automatic reports: Off'));
                await click('AUTO_REPORT');
                assert(frame.labels.includes('Automatic reports: On'));
            }
            preview('shortcut-'+route);
            await click(back);
        }
        assert.strictEqual(requests.length,initial,'no automatic upload or check');

    }
    await enter('weather');
    preview('idle');
    assert(!enabled.BTN_POWER_DOWN && !enabled.BTN_CANCEL && !enabled.BTN_CHECK);
    if (!own) assert(!shown.BTN_CHECK && !shown.BTN_TEST && shown.BTN_NEXT);
    assert.strictEqual(binds, 0, 'entering Power must not contact the car');
    const before = requests.length;
    assert(!enabled.BTN_DNS_FIX && !shown.BTN_DNS_FIX);
    buttons.BTN_DNS_FIX();
    assert.strictEqual(requests.length,before,'repair without a check');
    const runDns = own ? frame.targets.find(t=>t.key==='DNS').run : buttons.BTN_DNS;
    const pending = runDns();
    runDns();
    buttons.BTN_CHECK();
    tick();
    assert.strictEqual(requests.length, before+1);
    assert(!enabled.BTN_DNS && !enabled.BTN_CHECK && !enabled.BTN_POWER_DOWN);
    preview('dns-busy');
    assert.strictEqual(requests[before].action,'check');
    requests[before].resolve('both');
    await pending;
    tick();
    assert(enabled.BTN_DNS_FIX && shown.BTN_DNS_FIX);
    preview('dns-problems');
    const fix = requests.length;
    const fixing = click('DNS_FIX');
    buttons.BTN_DNS_FIX();
    buttons.BTN_DNS();
    assert.strictEqual(requests.length,fix+1);
    assert.strictEqual(requests[fix].action,'fix');
    assert.strictEqual(requests[fix].issue,'both');
    assert(!enabled.BTN_DNS_FIX && !enabled.BTN_DNS);
    preview('dns-fixing');
    requests[fix].resolve('fixed');
    await fixing;
    preview('dns-fixed');
    assert(!enabled.BTN_DNS_FIX && !shown.BTN_DNS_FIX);
    for (const result of ['override','missing','healthy','refused']) {
        const next=requests.length;
        const retry=click('DNS');
        assert.strictEqual(requests.length,next+1);
        assert.strictEqual(requests[next].action,'check','repeat tap must only recheck');
        assert(!enabled.BTN_DNS_FIX);
        requests[next].resolve(result);
        await retry;
        const canFix = ['override','missing'].includes(result);
        assert.strictEqual(enabled.BTN_DNS_FIX,canFix);
        assert.strictEqual(shown.BTN_DNS_FIX,canFix);
    }
    preview('dns-failure');
    const reportIndex=requests.length;
    const runReport=click('DNS');
    const sample={result:'healthy',cache:{cache:'present',written:Math.floor(Date.now()/1000)-185},
        weather:{remote:'ok',loopback:'ok',system:'ok'},rtti:{remote:'ok',loopback:'ok',system:'ok'}};
    requests[reportIndex].resolve(sample);
    await runReport;
    const words=frame.labels.join(' ');
    for (const word of ['Weather','RTTI','All six DNS checks passed.', 'Diagnostic reports','connected','3 min ago','Not reported'])
        assert(words.includes(word),word);
    assert(!enabled.BTN_DNS_FIX && !shown.BTN_DNS_FIX);
    preview('dns-services');
    await logs();
    const uploadIndex=requests.length;
    await click(own?'SOURCES':'CHANGE');
    assert(!enabled.BTN_UPLOAD && !enabled.BTN_PAIR && !enabled.BTN_AUTO_REPORT);
    assert(frame.labels.includes('App log · Journal') && frame.labels.includes('App log · Trace name'));
    preview('sources');
    await click(own?'SRC:1':'NEXT');
    assert(frame.labels.includes('log 4  1.0'));
    await click(own?'SRC:0':'PREV');
    await click(own?'SRC:2':'CHANGE');
    assert.strictEqual(requests.length,uploadIndex,'log inventory uses local metadata only');
    assert(enabled.BTN_UPLOAD && enabled.BTN_PAIR);
    const sending=click('UPLOAD');
    buttons.BTN_UPLOAD();
    assert.strictEqual(requests.length,uploadIndex+1);
    assert(!enabled.BTN_UPLOAD && !enabled.BTN_CHECK);
    requests[uploadIndex].resolve(sample);
    await sending;
    assert(frame.labels.includes('Uploaded to private GitHub #42'));
    preview('uploaded');
    await weather();
    const stale = requests.length;
    const checking = click('DNS');
    events.focus('MAIN',false);
    requests[stale].resolve('missing');
    await checking;
    assert(!enabled.BTN_DNS_FIX && !shown.BTN_DNS_FIX,'late result after losing focus');
    assert(enabled.BTN_DNS && !enabled.BTN_CHECK);
    assert.strictEqual(binds, 0, 'DNS repair must not start vehicle diagnostics');
    await click(back);
    await enter('batteries');
    await wait(1);
    // Lose the renderer mid-read. The fallback canvas must show the same
    // monitor, and restoring the renderer must not clear BMW's stop warning.
    renderer = !own;
    events.layout();
    tick();
    assert(!enabled.BTN_CHECK && !enabled.BTN_POWER_DOWN, 'fallback closed the monitor');
    finishPark({controlParkConsumer:1});
    await wait(1);
    tick();
    assert(warnings.some(msg=>msg.includes('cut-off pending')), 'the in-flight BMW warning must still be handled');
    renderer = own;
    events.layout();
    tick();
    await wait(1);
    tick();
    assert.strictEqual(parkReads,1,'reconnecting must not restart the session');
    if (own) assert.deepStrictEqual(frame.targets.map(t=>t.key),['BATTERIES']);
    else assert(shown.BTN_BATTERIES && !shown.BTN_CHECK && !shown.BTN_POWER_DOWN);
    assert(!enabled.BTN_CHECK && !enabled.BTN_POWER_DOWN);
    await buttons.BTN_CHECK();
    await buttons.BTN_POWER_DOWN();
    assert.strictEqual(b.calls.length,0,'a BMW load warning must not initiate any diagnostics');
    await click('BATTERIES');
    for (const event of ['focus', 'visible', 'shutdown']) {
        await enter('batteries');
        await wait(1);
        events[event]('MAIN', false);
        events.layout();
        tick();
        assert(!enabled.BTN_BATTERIES && enabled.BTN_DNS, event + ' must dismiss the monitor even after a layout change');
        await click(back);
    }
    await startCheckPage();
    const check = frame.targets.find(t => t.key === 'CHECK');
    await click('CHECK');
    checkTargets();
    assert(!enabled.BTN_DNS);
    assert.strictEqual(b.calls.length, 6);
    await buttons.BTN_POWER_DOWN();
    assert.strictEqual(b.writes(), 0, 'immediate repeat');
    await click(back);
    await startCheckPage();
    await wait(550);
    tick();
    await buttons.BTN_POWER_DOWN();
    assert.strictEqual(b.writes(), 0, 'stale confirmation after leaving the page');
    for (const event of ['focus', 'visible', 'layout', 'shutdown']) {
        await click('CHECK');
        events[event]('MAIN', false);
        tick();
        assert(enabled.BTN_CHECK && !enabled.BTN_POWER_DOWN, event + ' must clear the check');
    }
    await click('CHECK');
    await click(own?'SVC:0':'NEXT');
    assert(!enabled.BTN_POWER_DOWN && enabled.BTN_DNS,'switching tabs clears pending confirmation');
    await shutdown();
    assert(enabled.BTN_CHECK && !enabled.BTN_POWER_DOWN);
    await click('CHECK');
    await click('CANCEL');
    assert(enabled.BTN_CHECK);
    await click('CHECK');
    await wait(550);
    tick();
    assert(enabled.BTN_POWER_DOWN);
    preview('ready');
    await buttons.BTN_BATTERIES();
    tick();
    assert(!enabled.BTN_BATTERIES && enabled.BTN_POWER_DOWN,'monitor cannot start during confirmation');
    if (own) {
        const confirm = frame.targets.find(t => t.key === 'POWER_DOWN');
        assert(directCheck.y+directCheck.h<=confirm.y,'shortcut tap cannot confirm shutdown');
        assert(check.y + check.h <= confirm.y || check.y >= confirm.y + confirm.h,
            'a repeated Check tap must never land on Power down');
    }
    vehicleSpeed = 1;
    await click('POWER_DOWN');
    assert.strictEqual(b.writes(), 0, 'speed changed on recheck');
    preview('blocked');
    vehicleSpeed = 0;
    await click('CHECK');
    await wait(550);
    tick();
    await click('POWER_DOWN');
    assert.strictEqual(b.writes(), 1);
    preview('accepted');
    await click(back);
    await startCheckPage();
    await buttons.BTN_CHECK();
    await buttons.BTN_POWER_DOWN();
    assert.strictEqual(b.writes(), 1, 'no second send after reopening');
    assert.strictEqual(binds, 2, 'one transport and one speed proxy per app');
}

// The native diagnostic proxy can bind before it is available. The first
// request must wait, and leaving during that wait must cancel it entirely.
async function delayedStartup(leave, failOnce=false) {
    let ready=false, receive, bound, binds=0, retired=0;
    const messages=[];
    const waiting=new Promise(resolve=>{bound=resolve;});
    const requests=[];
    const signals={
        async proxy(iface) {
            if (iface.endsWith('Vehicle2')) return {getValue:async()=>({})};
            if (!iface.endsWith('InternalTasu')) throw Error('Optional provider');
            binds++;
            return {isAvailable:()=>ready,shutdown(){retired++;}};
        },
        async on(_,event,fn){
            if (failOnce && binds===1) throw Error('temporary subscription failure');
            receive=fn;
        },
        async onAvailable(_,fn){fn(false);bound();},
        async call(_,method,p) {
            requests.push({ready,service:p.serviceID});
            const did=p.udsData.toString('hex');
            const reply=did==='40c6'?'6240c630ae00140801':'7f2231';
            receive({udsResponse:Buffer.concat([Buffer.from([0,0,0,0,0,0,p.targetAddress,0,0]),Buffer.from(reply,'hex')])});
            return 'NO_ERROR';
        }
    };
    const pg=loadPower([]).createPowerPage({signals,spec:{},ui:{enabled(){},visible(){},text(){}},
        log:{info:msg=>messages.push(msg),warn:msg=>messages.push(msg)}},()=>true,()=>{});
    pg.batteries();
    if (failOnce) {
        await pg.tick();
        assert(messages.some(msg=>/40c6.*service unavailable/i.test(msg)));
        assert.strictEqual(requests.length,0);
        const cv=new Recorder(1600,520),labels=[];
        cv.text=label=>labels.push(label);
        pg.render(cv);
        assert(labels.includes('Retry in 5 s') && !labels.includes('Paused'));
        pg.invalidate();
        pg.batteries();
    }
    const first=pg.tick();
    await Promise.race([waiting,wait(1000).then(()=>{throw Error('rebind timed out');})]);
    await wait(10);
    if(leave) pg.invalidate();
    ready=true;
    await first;
    if (failOnce) assert.strictEqual(retired,1);
    assert(requests.every(r=>r.ready && r.service===0x22),'wait before reading');
    if(leave) assert.strictEqual(requests.length,0);
    else {
        assert(requests.length>0);
        const cv=new Recorder(1600,520),labels=[];
        cv.text=label=>labels.push(label);
        pg.render(cv);
        assert(labels.includes('Main battery') && labels.includes('12.46 V'));
        assert(pg.hasCar());
        pg.move(1); pg.render(cv);
        assert(labels.includes('Charge / Health') && !pg.hasCar());
        pg.move(1); pg.render(cv);
        assert(labels.includes('Supply voltage') && pg.hasCar());
        labels.length=0;
        pg.move(1); pg.render(cv);
        assert(labels.includes('Active systems') && pg.hasCar());
        assert(!labels.includes('All off'), 'unknown consumers must never be treated as off');
        assert.strictEqual(labels.filter(label=>label==='Unavailable').length,5);
    }
}

const watchdog=setTimeout(()=>{throw Error('Power simulation did not finish');},15000);
Promise.all([simulate(true), simulate(false), delayedStartup(true), delayedStartup(false), delayedStartup(false,true)]).then(() => {
    console.log('Keeper Power: touch and bar, interruption, recheck, and single-send passed.');
}).catch(err => { console.error(err); process.exitCode = 1; }).finally(()=>clearTimeout(watchdog));
