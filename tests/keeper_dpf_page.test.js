'use strict';

// Stage real THE 7/DPF resources and the renderer. The only fakes are the
// helper handoff, the car signal providers and the THE 7 navigation callbacks.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seven-dpf-page-'));
const root = path.resolve(__dirname, '..');
process.on('exit', () => fs.rmSync(tmp, {recursive:true, force:true}));
fs.cpSync(path.join(root, 'kit/runtime'), path.join(tmp, 'kit'), {recursive:true});
for (const name of ['interface.js','illustrations.js','sedan.js','g12.pack'])
    fs.copyFileSync(path.join(root,'apps/cluster_light_keeper',name),path.join(tmp,name));
for (const name of ['reader','dpf','dpf-session','demo','sport','catalog'])
    fs.copyFileSync(path.join(root,'apps/dpf_monitor',name+'.js'),path.join(tmp,name+'.js'));
const local = id => require(path.join(tmp,id));
const { Recorder } = local('kit/record');
const { theme } = local('kit/themes');
const Sport = local('sport');
const createSession = local('dpf-session').createSession;
// An idle D83 with a reading above the old dial limit. The historical interval
// is still 258 km away, but the DDE has not predicted a start time.
function checkSport() {
    const ctx = {dataDir:tmp,settings:{get:()=>undefined}};
    const session = createSession(ctx, {data:()=>({coolant:105})});
    const reader = session.reader;
    reader.sgbd = '0F2670';
    reader.checked = true;
    function set(id, value) {
        reader.records[id] = {ok:true,at:Date.now(),value};
    }
    for (const [id,n] of Object.entries({'44BB':0,'467E':0,'44BE':40.5,'4502':298,'44ED':-8,
        '44B7':20970,'44BF':204,'44C7':462})) set(id,n);
    function labels(page) {
        const cv = new Recorder(1600,520), strings=[];
        cv.own = true; cv.chrome = {};
        const paint = cv.text.bind(cv);
        cv.text = (s,...args)=>{strings.push(s);paint(s,...args);};
        Sport.draw(cv,theme(),page,session.snapshot(),()=>{});
        return strings;
    }
    const idle = labels(0);
    assert(idle.includes('60') && idle.includes('40.5') && idle.includes('Since last regeneration'));
    assert(idle.includes('204') && !idle.includes('258') && idle.some(s=>s.includes('-8.0 hPa')));
    assert(labels(1).includes('258') && labels(1).includes('To average interval'));
    set('44F8',3.1); set('4B52',29.8);
    assert(labels(0).some(s=>s.includes('3.1 hPa')) && labels(1).includes('29.8 g'));
    assert(labels(4).includes('-8.0 hPa') && labels(4).includes('3.1 hPa'));
    reader.records['44F8'].at -= 16000;
    assert.strictEqual(session.snapshot().pressure,-8,'do not use a stale correction');
    set('44F8',-1.6); set('44BE',63.2);
    assert(labels(0).includes('80') && labels(0).some(s=>s.includes('-1.6 hPa')));
    reader.records['44F8'].error = 'No response';
    assert.strictEqual(session.snapshot().pressure,-8);
    set('44BB',4);
    assert(labels(0).includes('Regeneration requested') && !labels(1).includes('258'));
    set('467E',2);
    assert(labels(0).includes('Remaining this cycle'));
}
checkSport();
const pageModule = {exports:{}};
let handoff = null, reads = 0;
const io = {
    lstatSync: () => ({isFile:()=>true, uid:0, gid:12222, mode:0o440, nlink:1, size:300}),
    readFileSync: () => { reads++; return JSON.stringify(handoff); }
};
vm.runInNewContext(fs.readFileSync(path.join(root,'apps/cluster_light_keeper/dpf-page.js'),'utf8'),
    {require: id => id==='fs' ? io : local(id), module:pageModule, process:{getuid:()=>12222}});
const { createDpfPage } = pageModule.exports;
const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
function frame(page, own=true) {
    const cv = new Recorder(1600,520);
    cv.own = own;
    if (own) cv.chrome = {};
    page.render(cv);
    return cv;
}
function press(page, key) {
    const found = frame(page).targets.find(t => t.key===key);
    assert(found, key + ' unreachable');
    found.run();
}

async function run() {
    let focused = true, exits = 0, subscriptions = 0, closed = 0, links = 0, receive;
    const calls = [], errors = [];
    const storage = {dpfPreferences:{demo:'on'}, keeperExtras:{x:24}};
    const ctx = {
        dataDir:tmp, settings:{get:k=>storage[k], set:(k,v)=>{ storage[k]=v; }},
        log:{info(){},warn:e=>errors.push(e),error:e=>errors.push(e)},
        signals:{
            async watch(iface,instance,handlers) {
                subscriptions++;
                if (handlers.statusEngineTemperature) handlers.statusEngineTemperature({temperatureEngineDrive:139});
                if (handlers.statusCarSpeed2) handlers.statusCarSpeed2({speedVehicleCentreOfGravity:4096});
                return {shutdown:async()=>{closed++;}};
            },
            async proxy(){ links++; return {}; },
            async on(proxy,name,cb){ receive = cb; },
            async onAvailable(proxy,cb){ cb(true); },
            async call(proxy,name,request) {
                calls.push(request);
                const did = request.udsData.readUInt16BE(0);
                const payload = did===0xf150 ? [0x0f,0x26,0x70] : [0];
                receive({udsResponse:[0,0,0,0,0,0,0x12,0,0,0x62,...request.udsData,...payload]});
                return 'NO_ERROR';
            }
        }
    };
    const page = createDpfPage(ctx,()=>focused,()=>{},()=>{ exits++; page.setActive(false); });
    try {
        page.open();
        const standalone = createSession({
            dataDir:tmp, settings:{get:k=>k==='demo'?'on':undefined}, theme:()=>theme()
        },{});
        const expected = new Recorder(1600,520);
        expected.chrome = {}; expected.own = true;
        Sport.draw(expected, theme(), 0, standalone.snapshot(), ()=>{});
        assert.deepStrictEqual(frame(page).words(),expected.words(),'Sport gauge graphics diverged');
        for (let i=0;i<Sport.count;i++) {
            const rendered = frame(page);
            assert.strictEqual(rendered.chrome.tabs.badges[0].text,'DEMO');
            assert(rendered.targets.length > 0);
            assert(frame(page,false).n > 0);
            page.native('next');
        }
        press(page,'soot-trend');
        press(page,'back-cycle');
        press(page,'menu-4');
        press(page,'more-data');
        press(page,'sport');
        page.tab(6);
        press(page,'DPF_theme:2');
        press(page,'DPF_BACK');
        page.tab(0);
        assert.strictEqual(exits,1);
        assert.strictEqual(subscriptions+links+calls.length,0,'demo must not touch the vehicle');
        // A delayed helper handoff must never replace a user choice or import test modes.
        handoff = {schema:1,uid:12223,settings:{theme:'ice',regenTarget:8,tempUnit:'F',
            liveInterval:3,demo:'off',variantPolicy:'compatible'}};
        page.open();
        assert(!storage.dpfPreferences.imported,'wrong UID accepted');
        handoff.uid = 12222;
        page.open();
        const imported = JSON.parse(JSON.stringify(storage.dpfPreferences));
        assert.deepStrictEqual(imported,{imported:true,theme:'amber',regenTarget:8,tempUnit:'F',liveInterval:3,demo:'on'});
        const before = reads;
        page.open();
        assert.strictEqual(reads,before);
        page.native('change');
        page.native('change');
        assert.strictEqual(storage.dpfPreferences.regenTarget,10);
        press(page,'DPF_demo:0');
        page.native('back');
        await pause(20);
        assert.strictEqual(calls.length,1);
        assert.strictEqual(calls[0].udsData.readUInt16BE(0),0xf150);
        assert(!frame(page).chrome.tabs.badges.length,'live readings should not display demo badge');
        focused = false;
        page.setActive(false);
        await pause(580);
        assert.strictEqual(calls.length,1,'reader polled after loss of focus');
        focused = true;
        page.setActive(true);
        await pause(40);
        assert(calls.length > 1,'reader did not resume');
        assert(calls.every(r=>r.targetAddress===0x12 && r.serviceID===0x22));
        page.tab(6);
        press(page,'DPF_demo:1');
        const prior = calls.length;
        await pause(300);
        assert.strictEqual(calls.length,prior,'reader polled in demo');
        assert.strictEqual(links,1);
        assert.strictEqual(subscriptions,2);
        assert.deepStrictEqual(Object.keys(storage).sort(),['dpfPreferences','keeperExtras']);
        assert.strictEqual(storage.keeperExtras.x,24);
        assert.deepStrictEqual(errors,[]);
    } finally { await page.shutdown(); }
    assert.strictEqual(closed,2);
    console.log('THE 7 DPF: Sport parity, all pages, preferences, demo isolation and reader pause/resume passed');
}
run().catch(e=>{ console.error(e); process.exitCode = 1; });
