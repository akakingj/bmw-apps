'use strict';

const { Diag } = require('./kit/diag');
const UI = require('./interface');
const { T } = UI;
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

const services=['weather','logs','shutdown'];
const titles=['Weather & traffic','Diagnostic reports','Shut down'];

function serviceResults(cv,report) {
    const labels=require('./dns-client').labels;
    const cache=report.cache || {};
    const written=Number.isSafeInteger(cache.written) && cache.written>0 ? cache.written*1000 : NaN;
    const min=Math.floor((Date.now()-written)/60000);
    const age=cache.cache==='empty'?'Empty':cache.cache!=='present' || !(min>=0)?'Unknown':
        min<1?'Under 1 min ago':min<60?min+' min ago':min<1440?Math.floor(min/60)+' h ago':Math.floor(min/1440)+' d ago';
    cv.text('Lookup',846,132,32,T.dim);
    cv.text('Weather',1190,132,34,T.text,UI.MID);
    cv.text('RTTI',1442,132,34,T.text,UI.MID);
    [['BMW DNS','remote'],['Local DNS','loopback'],['iDrive lookup','system']].forEach(([name,key],i)=>{
        const y=201+65*i;
        UI.rule(cv,846,y-46,710);
        cv.text(name,846,y,30,T.text);
        [report.weather,report.rtti].forEach((item,j)=>{
            const code=item[key];
            UI.fit(cv,labels[code],1190+252*j,y,30,236,code==='ok'?T.green:code==='skipped'?T.dim:T.amber,UI.MID);
        });
    });
    UI.rule(cv,846,357,710);
    cv.text('Weather cache',846,409,29,T.dim);
    cv.text(age,1556,409,30,T.text,UI.RIGHT);
    cv.text('Traffic feed',846,469,29,T.dim);
    cv.text('Not reported',1556,469,30,T.text,UI.RIGHT);
}

function weather(cv,dns,button) {
    const progress=dns.busy==='fix'?'Checking the repair…':'Checking Weather and traffic…';
    UI.fit(cv,dns.busy?progress:dns.message||'ConnectedDrive',44,150,40,716,
        dns.busy||!dns.message?T.text:dns.ok?T.green:T.amber);
    if(!dns.busy && dns.mobile) UI.fit(cv,dns.mobile,44,210,32,716,T.dim);
    // Keep Check in place: a second tap must never turn into a repair.
    button(251,dns.busy==='check'?'Checking…':'Check DNS','DNS','dns',true,'weather');
    if(dns.issue || dns.busy==='fix') button(352,dns.busy?'Fixing…':'Fix DNS','DNS_FIX','fixDns');
    cv.text('DNS and cache age do not confirm live data.',44,492,28,T.dim);
    if(dns.report) serviceResults(cv,dns.report);
    else {
        UI.tabIcon(cv,'weather',888,211,T.orange);
        cv.text('Weather and RTTI',860,288,46,T.text);
        UI.lines(cv,'Check how the car looks up each service through BMW DNS, local DNS and iDrive.',860,357,32,666,T.dim);
    }
}

const sourceRows=4;
function sourceList(cv,r,page,move,done) {
    const first=page*sourceRows, end=Math.min(first+sourceRows,r.entries.length);
    r.entries.slice(first,end).forEach((entry,i)=>{
        const y=123+i*85;
        const id=entry.id==='cluster_light_keeper'?'THE 7':entry.id.replace(/_/g,' ');
        const tags=[];
        if(entry.coverage==='read') tags.push('App log');
        if(entry.coverage==='partial') tags.push('Partial');
        if(entry.coverage==='unreadable') tags.push('Unreadable');
        if(entry.journal) tags.push('Journal');
        if(entry.trace) tags.push('Trace name');
        if(i) UI.rule(cv,38,y-53,722);
        UI.fit(cv,id+(entry.version?'  '+entry.version:''),44,y,32,396,T.text);
        UI.fit(cv,tags.length?tags.join(' · '):'No readable log',755,y,30,300,tags.length?T.orange:T.dim,UI.RIGHT);
    });
    const actions=[['Previous',first>0,()=>move(-1)],['Next',end<r.entries.length,()=>move(1)],['Done',true,done]];
    actions.forEach(([label,active,run],i)=>{
        const x=32+i*248;
        UI.keyFace(cv,x,416,240,88,i===2);
        cv.text(label,x+120,471,32,active?T.text:T.dim,UI.MID);
        if(cv.own && active) cv.target(x,416,240,88,run,'SRC:'+i,2);
    });
    cv.text('Log sources',858,167,43,T.text);
    cv.text((first+1)+'–'+end+' of '+r.entries.length+' apps',858,228,34,T.orange);
    UI.lines(cv,'Journal means a recent entry matched this app and version. A trace name alone does not mean the log was readable.',858,307,31,662,T.dim);
}

function reports(cv,dns,button,move,done) {
    const r=dns.summary||{}, p=dns.pair;
    if(dns.sourcePage>=0) return sourceList(cv,r,dns.sourcePage,move,done);
    if(p) {
        if(p.phase==='scan') {
            UI.lines(cv,'Scan with your iPhone camera. Open alexp50.github.io and match this code before pasting your token.',44,146,33,701,T.text);
            cv.text(p.code,400,341,65,T.orange,UI.MID);
            require('./pair-qr').draw(cv,p.url,1200,266,366);
            const left=Math.max(0,Math.ceil((p.expires-Date.now())/1000));
            cv.text('Code expires in '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0'),1200,497,30,T.dim,UI.MID);
        } else {
            UI.lines(cv,p.phase==='checking'?'Checking private GitHub access…':'Opening a secure pairing session…',44,198,36,710,T.text);
            cv.text('Keep this screen open.',860,272,36,T.dim);
        }
        button(386,'Cancel pairing','PAIR','pair');
        return;
    }
    const info=!r.paired?'Not paired':
        r.error==='auth'||r.error==='private'?'Check private GitHub access.':
        r.error==='uplink'?'Offline. Reports saved in iDrive.':
        r.error==='pending'?'Waiting for GitHub confirmation.':
        r.error && r.error!=='unknown'?'Upload deferred. Logs saved.':'Paired';
    cv.text('Private GitHub',854,135,32,T.dim);
    const ok=dns.message?dns.ok:info==='Paired';
    UI.fit(cv,dns.busy?'Saving and uploading logs…':dns.message||info,854,201,40,689,
        dns.busy?T.text:ok?T.green:T.amber);
    UI.lines(cv,!r.paired?'Your phone encrypts the token for this car. The ppng.io relay carries only the encrypted copy.':
        r.enabled?'One daily report. Crashes are sent sooner, at most once an hour.':'Manual uploads only.',854,259,29,680,T.text);
    UI.rule(cv,854,346,686);
    UI.fit(cv,r.total?r.readable+' of '+r.total+' slots with readable log files':'Waiting for the background check',854,399,30,685,T.text);
    UI.fit(cv,r.journalFailed?'Journal unavailable. File logs only.':
        Number.isInteger(r.journal)?'Journal: '+r.journal+' redacted entries':'Waiting for journal check',854,447,28,680,T.dim);
    UI.fit(cv,r.number?'Last upload: #'+r.number+'  /  '+new Date(r.last*1000).toISOString().slice(0,16).replace('T',' ')+' UTC':'No confirmed upload yet',854,492,27,685,T.dim);
    if(r.paired) {
        button(100,'Upload now','UPLOAD','upload',true,'logs');
        button(202,'Automatic reports: '+(r.enabled?'On':'Off'),'AUTO_REPORT','autoReport');
        button(390,'Pair a new token','PAIR','pair');
    } else {
        cv.text('Send private reports',44,143,40,T.text);
        UI.lines(cv,'Scan a one-time QR code to connect your iPhone and iDrive. No shared Wi-Fi needed.',44,201,32,699,T.dim);
        button(374,'Pair with iPhone','PAIR','pair',true,'logs');
    }
    if(r.paired || r.entries && r.entries.length)
        button(r.paired?296:274, Number.isInteger(r.scanned)?'Log sources: '+r.scanned+' slots checked':'Log sources','SOURCES','sources');
}

function shutdown(cv,s,enabled,button) {
    UI.studio(cv,801,70,799,450);
    if(g12.vehicle) g12.vehicle(cv,'batteryAux');
    if(s.phase==='idle') {
        const expired=s.message.includes('expired');
        cv.text(expired?'Check expired':'Before shutdown',44,146,41,expired?T.amber:T.text);
        UI.lines(cv,'Select Park, apply the parking brake and switch off the engine.',44,209,33,706,T.text);
        button(293,'Check parked vehicle','CHECK','check',true,'power');
        cv.text('You will be asked to confirm.',44,459,30,T.dim);
        return;
    }

    const [title,ink]=PHASE[s.phase];
    cv.text(title,850,122,37,ink);
    const ready=s.phase==='ready';
    const message=ready?'Confirm shutdown to switch off. The car will check again first.':s.message;
    UI.lines(cv,message,851,454,29,704,T.text);
    ITEMS.forEach(([key,label,yes,no],i)=>{
        const y=113+i*59, value=s.results[key];
        if(i) UI.rule(cv,38,y-40,716);
        cv.text(label,48,y,31,T.dim);
        const unknown=s.phase==='blocked'?'Unverified':'—';
        cv.text(value===true?yes:value===false?no:unknown,748,y,32,
            value===true?T.text:value===false?T.amber:T.dim,UI.RIGHT);
    });
    // The initial check and every retry are entirely above Confirm.
    if(enabled.cancel) button(315,'Cancel','CANCEL','cancel');
    if(enabled.check) button(315,'Check again','CHECK','check',true);
    if(ready) {
        button(424,'Confirm shutdown','POWER_DOWN','confirm',true,'power',s.seconds+' s left');
        cv.fillRect(32,510,736*s.seconds/12,5,T.orange);
    }
}

function servicePage(cv,section,s,dns,enabled,invoke,pick,home,move) {
    UI.header(cv,'Services',titles,services.indexOf(section),pick,home,'SVC');
    UI.panel(cv,0,70,800,450);
    function button(y,label,key,action,selected,icon,detail) {
        const active=!!enabled[action], color=active?T.text:T.dim;
        UI.keyFace(cv,32,y,736,91,active&&selected);
        if(icon) UI.tabIcon(cv,icon,84,y+45,color);
        cv.text(label,icon?132:64,y+57,35,color);
        if(detail) cv.text(detail,733,y+57,31,color,UI.RIGHT);
        else if(active) UI.arrow(cv,730,y+46,'right',selected?T.text:T.orange);
        if(cv.own && active) cv.target(32,y,736,91,()=>invoke(action),key,2);
    }
    if(section==='logs') reports(cv,dns,button,move,()=>invoke('sources'));
    else if(section==='shutdown') shutdown(cv,s,enabled,button);
    else weather(cv,dns,button);
    UI.divider(cv,800,70,450);
}

function createPowerPage(ctx, visible, redraw, home) {
    let section='weather', batteryTab=0;
    function open(id) {
        const next=services.includes(id)||id==='batteries'?id:'weather';
        if(showing && next==='batteries') return selectBattery(0);
        if(next!==section) invalidateView();
        // Keep a sent request and its result visible across page switches.
        section=controller.state().phase!=='idle'?'shutdown':next;
        if(section==='logs') readStatus();
        if(section==='batteries') {
            batteries();
            if(!showing) section='weather';
        }
        nativeMask='';
        redraw();
    }
    function selectBattery(index) {
        if(!visible() || !showing || index===batteryTab) return;
        batteryTab=index;
        nativeMask='';
        redraw();
    }
    function selectService(index) {
        if(!visible() || showing || services[index]===section) return;
        open(services[index]);
    }
    function move(step) {
        if(!visible()) return;
        if(dns.sourcePage>=0) {
            const last=Math.ceil(dns.summary.entries.length/sourceRows)-1;
            dns.sourcePage=Math.min(last,Math.max(0,dns.sourcePage+step));
            redraw();
        } else if(showing) selectBattery((batteryTab+step+4)%4);
        else selectService((services.indexOf(section)+step+3)%3);
    }
    function change() {
        if(allowed(controller.state()).sources) invoke('sources');
        else move(1);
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
        if (showing) return batteryTab?selectBattery(0):home?home():invalidateView();
        if (section!=='batteries') {
            if(controller.state().phase==='idle' && !dns.busy && !dns.pair) open('batteries');
            return;
        }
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
        batteryTab=0;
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
        if(dns.sourcePage>=0) {
            const entries=dns.summary && dns.summary.entries || [];
            dns.sourcePage=Math.min(dns.sourcePage,Math.ceil(entries.length/sourceRows)-1);
        }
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

    const dns = { busy:null, sourcePage:-1 };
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
        const sources=section==='logs' && s.phase==='idle' && !!(dns.summary && dns.summary.entries && dns.summary.entries.length);
        if(dns.sourcePage>=0) return {sources,dns:false,fixDns:false,check:false,cancel:false,confirm:false};
        return {
            sources,
            dns: section==='weather' && s.phase === 'idle',
            pair:section==='logs' && s.phase==='idle',
            autoReport:section==='logs' && !!(dns.summary && dns.summary.paired) && s.phase==='idle',
            upload:section==='logs' && !!(dns.summary && dns.summary.paired) && s.phase === 'idle',
            fixDns: section==='weather' && s.phase === 'idle' && !!dns.issue,
            check: (section==='shutdown'||section==='batteries') && (s.phase === 'idle' || s.phase === 'blocked'),
            cancel: s.phase === 'checking' || s.phase === 'ready' || s.phase === 'rechecking',
            confirm: s.phase === 'ready' && s.seconds > 0 && readyAt !== null && Date.now() - readyAt >= MIN_CONFIRM_DELAY_MS
        };
    }

    function invoke(action) {
        const enabled = allowed(controller.state());
        if (!enabled[action]) return;
        if(action==='sources') {
            dns.sourcePage=dns.sourcePage>=0?-1:0;
            update();
            return;
        }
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
        dns.sourcePage=-1;
        if (showing) log.info('Battery monitor: closed');
        if (section==='batteries') section='weather';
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
            ui.text('BTN_CHANGE',enabled.sources?(dns.sourcePage>=0?'Done':'Log sources'):'Next view');
            ui.enabled('BTN_BATTERIES', showing);
            ui.text('BTN_BATTERIES', batteryTab?'Battery':'Map');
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

        if(showing) {
            require('./power-view').render(cv, monitorState, batteries, batteryTab, selectBattery, g12.vehicle);
            return;
        }
        lastSeconds=s.seconds;
        servicePage(cv,section,s,dns,enabled,invoke,selectService,home,move);
    }

    function countdownChanged() {
        return phase === 'ready' && lastSeconds !== controller.state().seconds;
    }

    function hasCar() {
        return showing ? batteryTab!==1 && !!monitor.state().sample :
            section==='shutdown' && controller.state().phase==='idle';
    }

    return { render, open, move, change, hasCar, section:()=>section, invoke, invalidate: invalidateView, countdownChanged, batteries, tick, monitoring:()=>showing };
}

module.exports = { createPowerPage };
