'use strict';

const { Diag } = require('./kit/diag');
const UI = require('./interface');
const { T } = UI;
const sedan = require('./sedan');
const g12 = require('./g12');
const { createController } = require('./power-controller');

const ITEMS = [
    ['park', 'Gear', 'In Park', 'Out of Park'],
    ['brake', 'Parking brake', 'Applied', 'Not applied'],
    ['engineOff', 'Engine', 'Off', 'Running'],
    ['stationary', 'Speed', '0 km/h', 'Vehicle moving']
];
const PHASE = {
    checking: ['Checking vehicle', T.text],
    ready: ['Ready to power down', T.text],
    blocked: ['Power down unavailable', T.amber],
    rechecking: ['Checking again', T.text],
    sending: ['Requesting shutdown', T.text],
    accepted: ['Request accepted', T.green],
    rejected: ['Request refused', T.red],
    uncertain: ['No confirmation', T.amber]
};
const MIN_CONFIRM_DELAY_MS = 500;

// Keep the parked car on a studio floor rather than the driving illustration.
function parkedCar(cv) {
    UI.studio(cv, 956, 0, 644, 520);
    // Soft tyre contact under the parked car.
    // Layer low-opacity ramps so the edges feather in the software renderer too.
    for (let i = 0; i < 8; i++) {
        const w = 283 - 12 * i, h = 33 - 3 * i;
        cv.rampRect(1278 - w, 433 - h, 2 * w, 2 * h, h,
            ['#00010300', '#00010354', '#00010365', '#00010354', '#00010300']);
    }
    cv.gradientRect(956, 430, 644, 90, [[0,'#0b0d1000'], [0.7,'#0b0d10dc'], [1,T.bg]]);
    if (!g12(cv,'park',1028,222)) sedan(cv,1068,245);
}

function serviceResults(cv,report) {
    const labels = require('./dns-client').labels;
    function section(y,title,s,detail,value) {
        cv.text(title,994,y+44,36,T.text);
        UI.rule(cv,994,y+58,564);
        function line(name,code,offset) {
            cv.text(name,994,y+offset,28,T.dim);
            UI.fit(cv,labels[code],1558,y+offset,29,342,
                code==='ok' ? T.green : code==='skipped' ? T.dim : T.amber,UI.RIGHT);
        }
        line('BMW DNS',s.remote,93);
        line('Local DNS',s.loopback,132);
        line('iDrive lookup',s.system,171);
        cv.text(detail,994,y+210,28,T.dim);
        UI.fit(cv,value,1558,y+210,28,332,T.text,UI.RIGHT);
    }
    const cache=report.cache || {};
    const written=Number.isSafeInteger(cache.written) && cache.written>0 ? cache.written*1000 : NaN;
    const min=Math.floor((Date.now()-written)/60000);
    const age=cache.cache==='empty'?'Empty':cache.cache!=='present' || !(min>=0)?'Unknown':
        min<1?'Under 1 min ago':min<60?min+' min ago':min<1440?Math.floor(min/60)+' h ago':Math.floor(min/1440)+' d ago';
    section(0,'Weather',report.weather,'Cache at check',age);
    section(234,'RTTI',report.rtti,'Traffic feed','Not reported');
    UI.rule(cv,994,463,564);
    UI.fit(cv,'DNS and cache age do not confirm live data.',994,500,25,564,T.dim);
}

// The landing screen is a choice, not a pre-flight checklist. It makes no
// reads; only an explicit selection starts monitoring or the parked check.
function landing(cv, expired, enabled, batteries, check, dns, checkDns, fixDns, upload) {
    if (dns.report) serviceResults(cv,dns.report);
    else {
        parkedCar(cv);
        cv.text(expired ? 'Check expired' : 'Vehicle services', 1002, 65, 40, expired ? T.amber : T.text);
        UI.lines(cv, expired ? 'Check the parked vehicle again to prepare for shutdown.' :
            'View both batteries, check Weather and traffic or send a diagnostic report.', 1002, 119, 31, 555, T.text);
        cv.text('Shutdown requires confirmation.',1002,207,28,T.dim);
    }

    cv.gradientRect(346,0,609,520,[[0,'#1c1e22'],[0.55,'#1b1e22'],[1,T.bg]]);
    function choice(y, title, caption, key, run) {
        // These are actions. The display draws focus on the current controller target.
        UI.keyFace(cv,346,y,609,130,false);
        const ink = enabled ? T.text : T.dim;
        if (key === 'BATTERIES') {
            cv.strokeRoundRect(378,y+50,44,28,4,2.5,ink);
            cv.fillRect(424,y+57,4,14,ink);
            for (let i=0;i<3;i++) cv.fillRect(383+12*i,y+55,9,18,ink);
        } else UI.tabIcon(cv,'power',402,y+65,ink);
        cv.text(title,458,y+57,39,ink);
        UI.fit(cv,caption,459,y+99,28,435,T.dim);
        if (enabled) {
            UI.arrow(cv,917,y+65,'right',T.orange);
            if (cv.own) cv.target(346,y,609,130,run,key,2);
        }
    }
    choice(0,'Battery monitor','Charge, current and active systems','BATTERIES',batteries);
    choice(130,'Prepare shutdown','Park, parking brake on, engine off','CHECK',check);
    if (dns.busy || enabled) {
        cv.text('ConnectedDrive',378,315,34,T.text);
        const progress = dns.busy === 'upload' ? 'Saving and uploading logs…' : dns.busy === 'fix' ? 'Restoring and verifying BMW DNS…' : 'Checking Weather and RTTI…';
        UI.fit(cv,dns.busy ? progress : dns.message || 'Weather and real-time traffic',
            378,358,29,546,dns.busy || !dns.message ? T.dim : dns.ok ? T.green : T.amber);
        if (!dns.busy && dns.mobile) UI.fit(cv,dns.mobile,378,394,27,546,T.dim);
        // Keep Check in place: a second tap must never turn into a repair.
        function button(x, label, key, run) {
            UI.keyFace(cv,x,418,174,78,false);
            cv.text(label,x+87,468,28,dns.busy ? T.dim : T.orange,UI.MID);
            if (cv.own && !dns.busy) cv.target(x,418,174,78,run,key,2);
        }
        button(378,dns.busy === 'check' ? 'Checking…' : 'Check DNS','DNS',checkDns);
        button(564,dns.busy === 'upload' ? 'Sending…' : 'Upload logs','UPLOAD',upload);
        if (dns.issue || dns.busy === 'fix')
            button(750,dns.busy ? 'Fixing…' : 'Fix DNS','DNS_FIX',fixDns);
    } else cv.text('Finishing battery check…',380,331,30,T.dim);
    UI.divider(cv,955,0,520);
}

function conditions(cv, s) {
    const r = s.results || {};
    ITEMS.forEach(([key, label, yes, no], i) => {
        const y = 96 + i * 82, value = r[key];
        if (i) UI.rule(cv, 357, y, 587);
        cv.text(label, 381, y+52, 35, T.text);
        if (value === true) {
            cv.text(yes, 874, y+52, 33, T.text, UI.RIGHT);
            cv.polyline([[891,y+40],[902,y+50],[922,y+28]], 4, T.orange);
        } else if (value === false) {
            cv.text(no, 921, y+52, 33, T.amber, UI.RIGHT);
        } else {
            cv.text(s.phase === 'blocked' ? 'Unverified' : '—', 921, y+52, 33, T.dim, UI.RIGHT);
        }
    });
}

// Constructed once, on first visit. The single-send latch survives every page switch.
// Home shortcuts are destinations, never implicit commands. Keep upload,
// repair and shutdown behind separate, explicit buttons on the next page.
function shortcut(cv, section, expired, dns, enabled, invoke) {
    UI.panel(cv,346,0,609,520);
    UI.divider(cv,955,0,520);
    const logs=section==='logs', shutdown=section==='shutdown';
    const title=shutdown?'Shut down':logs?'Diagnostic reports':'Weather & traffic';
    cv.text(title,380,67,42,T.text);
    UI.rule(cv,377,88,544);
    function button(x,y,w,label,key,action) {
        UI.keyFace(cv,x,y,w,91,false);
        UI.fit(cv,label,x+w/2,y+57,34,w-28,enabled[action]?T.orange:T.dim,UI.MID);
        if(cv.own && enabled[action])cv.target(x,y,w,91,()=>invoke(action),key,2);
    }
    if(shutdown){
        parkedCar(cv);
        cv.text(expired?'Check expired':'Before shutdown',1002,65,39,expired?T.amber:T.text);
        UI.lines(cv,'Select Park, apply the parking brake and switch off the engine.',380,148,34,539,T.text);
        // The next screen places Confirm at y=424. Keep this hit area clear of it.
        button(378,268,543,'Check parked vehicle','CHECK','check');
        UI.lines(cv,'You will be asked to confirm.',380,436,30,539,T.dim);
        return;
    }
    if (logs) {
        const r=dns.summary || {};
        if (dns.pair) {
            const p=dns.pair;
            if (p.phase==='scan') {
                UI.lines(cv,'Scan with your iPhone camera. Open alexp50.github.io and match this code before pasting your token.',380,148,30,536,T.text);
                cv.text(p.code,649,343,65,T.orange,UI.MID);
                require('./pair-qr').draw(cv,p.url,1276,227,390);
                const left=Math.max(0,Math.ceil((p.expires-Date.now())/1000));
                cv.text('Code expires in '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0'),1276,479,30,T.dim,UI.MID);
            } else {
                UI.lines(cv,p.phase==='checking'?'Checking private GitHub access…':'Opening a secure pairing session…',380,156,32,534,T.text);
                UI.lines(cv,'Keep this screen open.',1002,155,33,548,T.dim);
            }
            button(378,375,543,'Cancel pairing','PAIR','pair');
            return;
        }
        const info=!r.paired?'Pair your phone to send private reports.':
            r.error==='auth' || r.error==='private'?'Check private GitHub access.':
            r.error==='uplink'?'Offline. Reports saved in iDrive.':
            r.error==='pending'?'Waiting for GitHub confirmation.':
            r.error && r.error!=='unknown'?'Upload deferred. Logs saved.':
            r.enabled?'Automatic reports are on.':'Send a report now or enable automatic uploads.';
        UI.lines(cv,dns.busy?'Saving and uploading logs…':dns.message || info,380,130,30,534,
            dns.busy?T.text:dns.message?dns.ok?T.green:T.amber:!r.paired?T.amber:T.text);
        if (r.paired) {
            button(378,196,543,'Upload now','UPLOAD','upload');
            button(378,300,543,'Automatic reports: '+(r.enabled?'On':'Off'),'AUTO_REPORT','autoReport');
            button(378,404,543,'Pair a new token','PAIR','pair');
        } else {
            UI.lines(cv,'A one-time QR code connects your iPhone and iDrive. No shared Wi-Fi needed.',380,248,29,530,T.dim);
            button(378,375,543,'Pair with iPhone','PAIR','pair');
        }
        cv.text('Private GitHub',1002,65,39,T.text);
        UI.rule(cv,1001,88,550);
        UI.fit(cv,r.total?r.readable+' of '+r.total+' slots with readable log files':'Waiting for the background check',1002,141,32,548,T.text);
        UI.fit(cv,r.number?'Last upload: #'+r.number+'  /  '+new Date(r.last*1000).toISOString().slice(0,16).replace('T',' ')+' UTC':'No confirmed upload yet',1002,192,29,548,T.dim);
        UI.rule(cv,1001,229,550);
        UI.lines(cv,r.paired?'One daily report. Crashes are sent sooner, at most once an hour.':'Your phone encrypts the token for this car. The ppng.io relay carries only the encrypted copy.',1002,280,29,548,T.text);
        UI.fit(cv,Number.isInteger(r.scanned)?'Log sources: '+r.scanned+' slots checked':'Waiting for log source inventory',1002,414,28,548,T.dim);
        UI.fit(cv,r.journalFailed?'Journal unavailable. File logs only.':
            Number.isInteger(r.journal)?'Journal: '+r.journal+' redacted entries':'Waiting for journal check',1002,460,28,548,T.dim);
        return;
    }
    if(dns.report) serviceResults(cv,dns.report);
    else {
        parkedCar(cv);
        cv.text('ConnectedDrive',1002,65,39,T.text);
        UI.lines(cv,'Checks BMW and local DNS. Live Weather and RTTI data cannot be verified here.',1002,116,29,548,T.dim);
    }
    const progress=dns.busy==='fix'?'Checking the repair…':'Checking Weather and traffic…';
    UI.lines(cv,dns.busy?progress:dns.message || 'Check the connection used by BMW Weather and real-time traffic.',380,147,32,534,
        !dns.busy && dns.message ? dns.ok?T.green:T.amber : T.text);
    if(!dns.busy && dns.mobile)UI.fit(cv,dns.mobile,380,290,29,535,T.dim);
    button(378,375,262,'Check DNS','DNS','dns');
    if(dns.issue || dns.busy==='fix')button(659,375,262,'Fix DNS','DNS_FIX','fixDns');
}

function createPowerPage(ctx, visible, redraw, home) {
    let section='overview';
    function open(id){
        stopPair();
        section=id;
        if (section==='logs') readStatus();
        nativeMask='';
        if(id==='batteries'){
            batteries();
            if(!showing)section='overview';
        }
        redraw();
    }
    const { ui, log } = ctx;
    function createLink() {
        const link = new Diag(ctx.signals, log);
        link.quiet = true;
        return link;
    }
    let diag = createLink();
    let starting = null, session = 0;
    async function bounded(pending, ms) {
        let timer;
        try {
            return await Promise.race([pending, new Promise((_,reject)=>{
                timer=setTimeout(()=>reject(Error('Read timed out')),ms);
            })]);
        } finally { clearTimeout(timer); }
    }
    async function waitForProvider(proxy, ticket) {
        for (let i=0; i<20; i++) {
            if (ticket!==session || !showing || !visible()) return false;
            if (!proxy.isAvailable || proxy.isAvailable()) return true;
            await new Promise(resolve=>setTimeout(resolve,50));
        }
        return false;
    }
    const transport = {
        physical(...args) {
            // Bind TASU on an explicit check or monitor visit. Subsequent reads and
            // confirmation go directly to the controller's no-retry transport.
            if (!starting && diag.p && !diag.error && (!showing || !diag.p.isAvailable || diag.p.isAvailable()))
                return diag.physical(...args);
            if (args[1] !== 0x22) throw new Error('Diagnostics unavailable');
            // init() stores its error on the instance. A new monitor sample
            // may rebind a failed link; shutdown commands never take this path.
            if (showing && !starting && diag.error) {
                const old = diag.p;
                diag = createLink();
                if (old && old.shutdown) Promise.resolve().then(()=>old.shutdown()).catch(()=>{});
            }
            if (diag.error) throw new Error('Diagnostics unavailable');
            const ticket = session;
            if (!starting && !diag.p) starting = diag.init().then(() => { starting = null; });
            return bounded(starting, 1800).then(async () => {
                if (showing && (diag.error || !await waitForProvider(diag.p, ticket)))
                    throw new Error('Diagnostics unavailable');
                if (diag.error || ticket !== session || !visible()) throw new Error('Check cancelled');
                return diag.physical(...args);
            });
        }
    };
    let speedProxy = null;
    async function readSpeed() {
        if (!speedProxy) speedProxy = await ctx.signals.proxy('de.bmw.infotainment.vehicle.Vehicle2', '1');
        const value = await speedProxy.getValue('statusCarSpeed2', 900);
        return value && typeof value === 'object' ? value.speedVehicleCentreOfGravity : null;
    }

    // The monitor owns the transport only while this subpage is open. It
    // cannot run while a shutdown check is armed or a send is in progress.
    let monitor=null, showing=false;
    async function readPark() {
        const ticket = session;
        try {
            if (!speedProxy) speedProxy = await bounded(ctx.signals.proxy('de.bmw.infotainment.vehicle.Vehicle2', '1'),1000);
            if (await waitForProvider(speedProxy,ticket))
                return await bounded(speedProxy.getValue('statusControlParkConsumer', 700),900);
        } catch (_) { /* Optional on older head units. */ }
        return null;
    }
    function batteries() {
        if (!visible()) return;
        if (showing) return section==='batteries' && home?home():invalidateView();
        if (!allowed(controller.state()).check) return;
        if (!monitor) {
            const cabin=require('./power-cabin').createCabin(ctx.signals);
            monitor=require('./power-monitor').createMonitor({
                diag:transport, log, visible:()=>showing && visible(), redraw, readPark,
                publish:require('./battery-share').publish,
                readBatteries:require('./batteries').readBatteries,
                readAux:require('./power-aux').readAux,
                readCabin:active=>cabin.read(active)
            });
        }
        log.info('Battery monitor: opened');
        session++;
        showing=true;
        nativeMask='';
        monitor.reset();
        redraw();
    }
    let statusAt=0;
    function readStatus() {
        statusAt=Date.now();
        try { dns.summary=require('./connection-log').reportStatus(ctx.dataDir); }
        catch (_) { dns.summary=null; }
    }
    function tick() {
        if (dns.pair && !visible()) stopPair();
        if (dns.pair && dns.pair.phase==='scan' && Math.floor(Date.now()/1000)!==pairTick) {
            pairTick=Math.floor(Date.now()/1000);
            update();
        }
        if (section==='logs' && visible() && Date.now()-statusAt>=15000) {
            readStatus();
            update();
        }
        if (showing && visible()) return monitor.poll();
    }

    let lastSeconds = 0, phase = null, readyAt = null, readyTimer = null, nativeMask = '';
    const verifier = ctx.spec.config && ctx.spec.config.vehicleVerifier;
    const controller = createController({ diag: transport, verifier, visible, readSpeed, update });

    function update() {
        // Rendering runs on the next visible UI tick, after the state change completes.
        redraw();
    }

    function syncPhase(next) {
        if (phase === next) return;
        phase = next;
        if (readyTimer !== null) clearTimeout(readyTimer);
        readyTimer = null;
        readyAt = next === 'ready' ? Date.now() : null;
        if (readyAt !== null) readyTimer = setTimeout(() => { readyTimer = null; update(); }, MIN_CONFIRM_DELAY_MS);
    }

    const dns = { busy:null };
    let pairing=null, pairTick=0;
    function stopPair() {
        if (pairing) pairing.stop();
        if (dns.pair) require('./pair-qr').clear();
        pairing=null;
        dns.pair=null;
    }
    function togglePair() {
        clearDns();
        if (dns.pair) { stopPair(); update(); return; }
        const ticket=session;
        const current=()=>session===ticket && section==='logs' && visible() && !!dns.pair;
        function changed(p) {
            if (!current()) { stopPair(); return; }
            if (p.phase==='scan' || p.phase==='checking') {
                if (p.phase==='checking') require('./pair-qr').clear();
                dns.pair=p;
            } else {
                stopPair();
                readStatus();
                dns.ok=p.phase==='paired';
                dns.message=({
                    paired:'Paired. Select Upload now to verify.',
                    folder:'Update the background check or retry in one minute.',
                    uplink:'No Internet uplink. Try again.',
                    expired:'Code expired. Pair again for a new code.',
                    private:'Token cannot access the private repo.',
                    auth:'Check token access to the logs repo.',
                    timeout:'GitHub timed out. Pair again.',
                    network:'GitHub unavailable. Try again.',
                    storage:'Could not save this token.',
                    invalid:'Invalid pairing data. Pair again.'
                })[p.phase] || 'Pairing link unavailable. Try again.';
            }
            update();
        }
        dns.pair={phase:'opening'};
        try { pairing=require('./pair-phone').start(ctx.dataDir,current,changed); }
        catch (e) { changed({phase:e.message}); }
        update();
    }
    function clearDns() {
        Object.assign(dns, {issue:null, message:'', mobile:'', ok:false, report:null});
    }
    async function runDns(action) {
        const ticket = session, issue = dns.issue;
        clearDns();
        dns.busy = action;
        update();
        try {
            const client = require('./dns-client');
            const sending = action==='upload';
            const [reply, mobile] = await Promise.all([
                client.request(sending?'check':action, action === 'fix' ? issue : null), client.mobile(ctx.signals)
            ]);
            const report = reply && typeof reply === 'object' ? reply : null;
            const result = report ? report.result : reply;
            let stored=false;
            try {
                require('./connection-log').save(ctx.dataDir,action,reply,mobile);
                stored=true;
            } catch (_) { log.warn('ConnectedDrive history write failed'); }
            log.info('ConnectedDrive '+action+': '+result+'; '+mobile);
            if (ticket !== session || !visible()) return;
            if (action === 'check' && client.repairable(result)) dns.issue = result;
            dns.report = report;
            dns.mobile = mobile;
            dns.message = report ? client.summary(report) : client.results[result];
            dns.ok = report ? [report.weather,report.rtti].every(s=>
                s.remote==='ok' && s.loopback==='ok' && s.system==='ok') && result==='healthy' :
                result === 'fixed' || result === 'healthy';
            if (sending) {
                if (!stored) throw Error('storage');
                const number=await require('./connection-log').upload(ctx.dataDir);
                log.info('ConnectedDrive report #'+number);
                if (ticket !== session || !visible()) return;
                dns.message='Uploaded to private GitHub #'+number;
                dns.ok=true;
            }
        } catch (e) {
            if (ticket === session && visible()) {
                dns.ok=false;
                const errors={
                    busy:'Upload already in progress.',
                    storage:'Could not save this check.',
                    setup:'Pair in Diagnostic reports first.',
                    auth:'Logs saved. Check GitHub access.',
                    private:'Upload stopped. Check private repo.',
                    uplink:'Logs saved. No Internet uplink.',
                    timeout:'Upload timed out. Check GitHub.',
                    rejected:'GitHub did not confirm upload.'
                };
                dns.message = action==='upload' ? errors[e.message] || 'Upload not confirmed. Check Internet.' :
                    action === 'check' ? 'DNS check unavailable.' : 'Repair not verified. Check again.';
            }
        } finally {
            if (section==='logs') readStatus();
            dns.busy = null;
            update();
        }
    }

    function allowed(s) {
        syncPhase(s.phase);
        if (dns.pair) return {pair:section==='logs' && visible(),dns:false,fixDns:false,check:false,cancel:false,confirm:false};
        if (dns.busy || !visible() || showing || (monitor && monitor.state().busy)) return { dns: false, fixDns: false, check: false, cancel: false, confirm: false };
        return {
            dns: (section==='overview'||section==='weather') && s.phase === 'idle',
            pair:section==='logs' && s.phase==='idle',
            autoReport:section==='logs' && !!(dns.summary && dns.summary.paired) && s.phase==='idle',
            upload:(section==='overview'||section==='logs' && !!(dns.summary && dns.summary.paired)) && s.phase === 'idle',
            fixDns: (section==='overview'||section==='weather') && s.phase === 'idle' && !!dns.issue,
            check: (section==='overview'||section==='shutdown'||section==='batteries') && (s.phase === 'idle' || s.phase === 'blocked'),
            cancel: s.phase === 'checking' || s.phase === 'ready' || s.phase === 'rechecking',
            confirm: s.phase === 'ready' && s.seconds > 0 && readyAt !== null && Date.now() - readyAt >= MIN_CONFIRM_DELAY_MS
        };
    }

    function invoke(action) {
        const enabled = allowed(controller.state());
        if (!enabled[action]) return;
        if (action==='pair') return togglePair();
        if (action==='check' && section==='batteries') return;
        if (action==='autoReport') {
            clearDns();
            try {
                require('./connection-log').setAutomatic(ctx.dataDir,!(dns.summary && dns.summary.enabled));
                readStatus();
            } catch (_) { dns.message='Could not save report preference.'; }
            update();
            return;
        }
        if (action === 'upload') return runDns('upload');
        if (action === 'dns') return runDns('check');
        if (action === 'fixDns') return runDns('fix');
        if (action === 'cancel') {
            invalidateView();
            return;
        }
        if (action !== 'check' && action !== 'confirm') return;
        clearDns();
        const task = action === 'check' ? controller.check() : controller.powerDown();
        return Promise.resolve(task).catch(() => {
            log.warn('Power check unavailable');
            invalidateView();
        });
    }

    function invalidateView() {
        stopPair();
        if (showing) log.info('Battery monitor: closed');
        if (section==='batteries') section='overview';
        clearDns();
        session++;
        showing=false;
        if (monitor) monitor.reset();
        controller.invalidate();
        syncPhase(null);
        nativeMask = '';
        update();
    }

    function render(cv) {
        const s = controller.state();
        const enabled = allowed(s);
        const monitorState=showing ? monitor.state() : null;
        const mask = JSON.stringify([showing,enabled,s.phase]);
        if (mask !== nativeMask) {
            nativeMask = mask;
            ui.enabled('BTN_BATTERIES', showing || enabled.check);
            ui.text('BTN_BATTERIES', showing ? section==='batteries'?'THE 7':'Back to vehicle services' : 'Battery monitor');
            ui.text('BTN_CHECK', s.phase === 'blocked' ? 'Check again' : 'Prepare shutdown');
            ui.enabled('BTN_DNS', enabled.dns);
            ui.enabled('BTN_UPLOAD', !!enabled.upload);
            ui.enabled('BTN_PAIR', !!enabled.pair);
            ui.text('BTN_PAIR', dns.pair?'Cancel pairing':dns.summary && dns.summary.paired?'Pair a new token':'Pair with iPhone');
            ui.enabled('BTN_AUTO_REPORT', !!enabled.autoReport);
            ui.enabled('BTN_DNS_FIX', enabled.fixDns);
            ui.visible('BTN_DNS_FIX', enabled.fixDns);
            ui.enabled('BTN_CHECK', enabled.check);
            ui.enabled('BTN_CANCEL', enabled.cancel);
            ui.enabled('BTN_POWER_DOWN', enabled.confirm);
        }

        if (showing) {
            require('./power-view').render(cv, monitorState, batteries,section==='batteries');
            return;
        }
        lastSeconds = s.seconds;
        if (s.phase === 'idle') {
            if(section!=='overview' && section!=='batteries'){
                shortcut(cv,section,s.message.includes('expired'),dns,enabled,invoke);
                return;
            }
            landing(cv, s.message.includes('expired'), enabled.check, batteries, () => invoke('check'), dns,
                () => invoke('dns'), () => invoke('fixDns'), () => invoke('upload'));
            return;
        }
        const p = PHASE[s.phase];
        const ready = s.phase === 'ready';
        parkedCar(cv);
        UI.fit(cv, p[0],1001,63,39,554,p[1]);
        const message = ready ? 'Select Confirm shutdown to switch off. The car will check again first.' : s.message;
        UI.lines(cv, message, 1002, 118, 32, 554, T.text);
        if (enabled.check) {
            UI.keyFace(cv, 990, 432, 576, 79, false);
            cv.strokeRoundRect(1019, 458, 42, 26, 3, 2, T.orange);
            cv.fillRect(1062, 464, 4, 14, T.orange);
            for (let i=0;i<3;i++) cv.fillRect(1025+10*i,464,7,14,T.orange);
            cv.text('Battery monitor',1092,483,34,T.text);
            UI.arrow(cv,1529,472,'right');
            if (cv.own) cv.target(990,432,576,79,batteries,'BATTERIES',2);
        }
        UI.panel(cv, 346, 0, 608, 520);
        conditions(cv, s);
        // Both Prepare shutdown and Check again stay above Confirm.
        // Repeating either tap cannot send a shutdown request.
        const active = enabled.check || enabled.cancel;
        UI.keyFace(cv, 346, 0, 608, 96, enabled.check);
        cv.text(enabled.cancel ? 'Cancel' : enabled.check ? 'Check again' : 'Vehicle check', 381, 61, 38, active ? T.text : T.dim);
        if (active) UI.arrow(cv, 909, 48, enabled.check ? 'right' : 'left');
        if (cv.own && active) {
            const action = enabled.check ? 'check' : 'cancel';
            cv.target(346, 0, 608, 96, () => invoke(action), enabled.check ? 'CHECK' : 'CANCEL', 2);
        }

        UI.keyFace(cv, 346, 424, 608, 96, enabled.confirm);
        cv.text(ready ? 'Confirm shutdown' : 'Power down', 381, 485, 38, enabled.confirm ? T.text : '#93989d');
        if (ready) {
            cv.text(s.seconds + ' s left', 923, 485, 34, T.text, UI.RIGHT);
            cv.fillRect(346, 514, 608 * s.seconds / 12, 6, T.orange);
            if (cv.own && enabled.confirm) cv.target(346, 424, 608, 96, () => invoke('confirm'), 'POWER_DOWN', 2);
        } else {
            UI.tabIcon(cv, 'power', 906, 472, '#93989d');
        }
        UI.divider(cv, 955, 0, 520);
    }

    function countdownChanged() {
        return phase === 'ready' && lastSeconds !== controller.state().seconds;
    }

    return { render, open, section:()=>section, invoke, invalidate: invalidateView, countdownChanged, batteries, tick, monitoring:()=>showing };
}

module.exports = { createPowerPage };
