'use strict';

const view = require('./night-view');
const control = require('./night-control');
const share = require('./night-share');

const mapText = {map:'Map hidden',quiet:'Hide not confirmed',waiting:'No active fullscreen map',
    warning:'Alert or protected view',unsupported:'Renderer cannot hide'};
const sceneText = {dim:'Scene at zero',stock:'BMW colours',waiting:'Scene busy',error:'Lighting error'};
function helperText(status, source, live) {
    const item = status[source] || {};
    const phase = source==='display' && status.phase==='not_installed' ? 'not_installed' : item.phase;
    if (phase==='ready' && (source!=='display' || item.night))
        return !live ? 'Ready' : source==='display' ? 'Restart Cluster Functions' : 'Restart Ambient Config';
    if (phase==='not_installed') return 'Not installed';
    if (phase==='unsupported') return item.reason==='version' ? 'Unsupported version' : 'Files do not match';
    if (phase==='error') return 'Check failed';
    return 'Waiting for helper';
}

function createNightPage(ctx, visible, redraw, back, readStatus=()=>({})) {
    const device = control.create(ctx);
    const opted = () => ctx.settings.get('nightFavorite') === true;
    const linked = () => ctx.settings.get('nightCluster') === true;
    let setup = false, dark = false, restoring = false, session = null, result = null;
    let status = readStatus(), lastRead = 0, work = Promise.resolve();
    function focus(key) {
        if (ctx.display) ctx.display.focusKey = 'tgt:NIGHT:' + key;
        redraw();
    }
    function sync(now) {
        if (now-lastRead<1000 && now>=lastRead) return;
        lastRead=now;
        const next=readStatus();
        if (JSON.stringify(next)!==JSON.stringify(status)) { status=next; redraw(); }
    }
    function link(on) {
        if (session || restoring || !visible()) return;
        ctx.settings.set('nightCluster',on);
        setup=false;
        result=null;
        lastRead=0;
        focus('activate');
    }
    function sample(s,now) {
        s.map = share.feedback('cluster',s.id,now);
        s.scene = share.feedback('ambient',s.id,now);
    }
    function rows(s,info) {
        const channel = (state,labels,source) => labels[state] ||
            (s && !s.sent ? 'Night link unavailable' : helperText(status,source,!!s));
        const values = [
            ['Ambient Config',channel(s && s.scene,sceneText,'ambient')],
            ['Cluster Functions',channel(s && s.map,mapText,'display')]
        ];
        if (s) {
            const field = k => info[k] || (s.done ? 'No reply' : 'Checking…');
            values.push(['BMW ambient lights',s.custom ? 'Via Ambient Config' : field('ambient')],
                ['Cluster brightness',field('cluster')],['Head-up display',field('hud')],
                ['Rear screens',field('rear')],['Reading lights',field('reading')]);
        }
        return values;
    }
    function wake(reason) {
        if (restoring || (!session && !device.pending())) return work;
        const previous = session;
        if (previous) {
            const values=rows(previous,previous.started ? device.status() : {});
            result={values,reason:reason==='failed' ? 'failed' : dark ? 'ended' : 'cancelled'};
            share.publish(false,Date.now());
            try { ctx.log.info('Night Panel '+result.reason+': '+JSON.stringify(values)); } catch (_) {}
        }
        session=null;
        dark=setup=false;
        restoring=true;
        focus('activate');
        // Cancel queued commands, then undo only changes still owned by us.
        work=work.catch(()=>false).then(()=>device.restore()).catch(()=>false).then(ok=>{
            restoring=false;
            if (!previous && ok) result=null;
            redraw();
        });
        return work;
    }
    function toggle() {
        if (!visible() || restoring || !device.valid()) return work;
        if (session || device.pending()) return wake();
        if (!linked()) { link(true); return work; }
        sync(Date.now());
        if (preparing()) { result=null; redraw(); return work; }
        result=null;
        setup=false;
        const id=Date.now();
        session={id,sent:share.publish(true,id,undefined,id),done:false,started:false};
        focus('activate');
        return work;
    }
    function tick() {
        const s=session, now=Date.now();
        if (!s) { if (linked() && !setup) sync(now); return; }
        if (!visible() || now<s.id) { wake(); return; }
        s.sent=share.publish(true,now,undefined,s.id);
        sample(s,now);
        const elapsed=now-s.id;
        // Let Ambient Config claim its own scene before reaching for BMW's
        // controls. Never fight an active scene by changing the saved colour.
        if (!s.started && (s.scene || elapsed>=1200 || !s.sent ||
            (status.ambient && status.ambient.phase==='not_installed'))) {
            s.started=true;
            s.custom=s.scene!=='stock' && (!!s.scene || (status.ambient && status.ambient.phase==='ready'));
            work=device.start(()=>session===s && visible(),s.custom)
                .catch(()=>false).then(()=>{ s.done=true; redraw(); });
        }
        const changes=s.started ? device.applied() : [];
        const ambient=s.scene==='dim' || (changes.includes('ambient') &&
            (s.scene==='stock' || (!s.scene && status.ambient && status.ambient.phase==='not_installed')));
        const confirmed=ambient || s.map==='map' || changes.includes('cluster');
        if (confirmed) {
            if (!dark) { dark=true; focus('wake'); }
            s.lastOK=now;
        } else if ((dark && now-s.lastOK>2200) || (!dark && ((s.done && elapsed>=4200) || elapsed>=12500))) {
            // A successful HUD/reading-light request alone isn't a reason to
            // take away the driver's only indication that Night failed.
            wake('failed');
        } else if (!dark) redraw();
    }
    function shortcut() {
        if (!visible() || session || restoring) return;
        setup=!setup;
        focus(setup ? 'favorite' : 'shortcut');
    }
    function preference() {
        if (!setup || !visible() || session) return;
        ctx.settings.set('nightFavorite',!opted());
        redraw();
    }
    function preparing() {
        return linked() && rows(null).some(row=>row[1]==='Waiting for helper');
    }
    function bar() {
        const first=setup ? (opted() ? 'Turn off' : 'Turn on') :
            dark ? 'Wake' : session ? 'Cancel' : restoring ? 'Restoring…' : !device.valid() ? 'Unavailable' :
            device.pending() ? 'Restore' : !linked() ? 'Connect apps' : preparing() ? 'Check again' : 'Activate';
        return [first,setup ? 'Back' : 'Shortcut',setup && linked() ? 'Disconnect apps' : 'Green light'];
    }
    const unlink=()=>link(false);
    function render(cv) {
        if (dark) {
            cv.fillRect(0,0,1600,520,'#000000');
            if (cv.chrome && cv.own) cv.chrome.dark=true;
            if (cv.own) cv.target(0,0,1600,520,wake,'NIGHT:wake',0);
            return;
        }
        if (setup) {
            view.drawShortcut(cv,opted(),preference,shortcut,linked() ? unlink : null);
            return;
        }
        const values=session ? rows(session,session.started ? device.status() : {}) :
            result ? result.values : linked() ? rows(null) : null;
        const waiting=values && values.some(row=>row[1]==='Waiting for helper');
        const ready=values && values.some(row=>row[1]==='Ready');
        const lines=!device.valid() ? ['Saved settings could not be read.','Night Panel is unavailable.'] :
            session ? ['Checking the lights and cluster…','Waiting for a confirmed change.'] :
            restoring ? ['Restoring previous settings…',''] :
            device.pending() ? ['Some settings are still pending.','Select Restore before trying again.'] :
            result ? (result.reason==='failed' ? ['Night Panel stopped.','No light or cluster change confirmed.'] :
                [result.reason==='cancelled' ? 'Cancelled.' : 'Night Panel off.','Previous settings checked.']) :
            !linked() ? ['Connect Cluster Functions and','Ambient Config for Night Panel.'] :
            waiting ? ['Checking the installed apps…','Allow up to 40 seconds.'] :
            ready ? ['Restart each ready app once after setup.','Then activate with the map showing.'] :
            ['Use BMW lighting and brightness.','See app availability on the right.'];
        view.draw(cv,{label:bar()[0],lines,values,heading:session ? 'Live check' :
            result ? 'Last activation' : 'Night Panel setup'},toggle,shortcut,back);
    }
    return {
        render,bar,shortcut,toggle,tick,
        primary:()=>setup ? preference() : toggle(),
        exit:()=>setup && linked() ? unlink() : back(),
        touch(phase) {
            if (!dark) return false;
            if (phase===3) wake();
            return true;
        },
        reset() {
            setup=false;
            return session ? wake() : work;
        }
    };
}

module.exports={ createNightPage };
