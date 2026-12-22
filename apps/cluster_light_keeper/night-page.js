'use strict';

const view = require('./night-view');
const control = require('./night-control');
const share = require('./night-share');

function createNightPage(ctx, visible, redraw, back) {
    const device = control.create(ctx);
    const opted = () => ctx.settings.get('nightFavorite') === true;
    let setup = false, dark = false, restoring = false, result = '';
    let work = Promise.resolve();
    function focus(key) {
        if (ctx.display) ctx.display.focusKey = 'tgt:NIGHT:' + key;
        redraw();
    }
    function wake() {
        if (restoring || (!dark && !device.pending())) return work;
        const wasDark = dark;
        dark = setup = false;
        if (wasDark) share.publish(false,Date.now());
        restoring = true;
        focus('activate');
        // Bring the UI back immediately. Wait for in-flight writes before
        // checking each control and restoring just our own changes.
        work = work.then(() => device.restore()).catch(() => false).then(ok => {
            restoring = false;
            const groups = device.report();
            result = !ok ? 'Some settings are still pending.' : !wasDark ? 'Restore complete.' :
                device.clusterSkipped() ? 'Cluster dimming skipped to preserve layout.' :
                groups.length ? 'Confirmed: ' + groups.join(' · ') : 'No cabin changes confirmed.';
            redraw();
        });
        return work;
    }
    function toggle() {
        if (!visible() || restoring || !device.valid()) return work;
        if (dark || device.pending()) return wake();
        result = '';
        setup = false;
        dark = true;
        share.publish(true,Date.now());
        focus('wake');
        work = device.start(() => dark && visible()).catch(() => false);
        return work;
    }
    function shortcut() {
        if (!visible() || dark) return;
        setup = !setup;
        focus(setup ? 'favorite' : 'shortcut');
    }
    function preference() {
        if (!setup || !visible() || dark) return;
        ctx.settings.set('nightFavorite', !opted());
        redraw();
    }
    function bar() {
        const first = setup ? (opted() ? 'Turn off' : 'Turn on') :
            dark ? 'Wake' : restoring ? 'Restoring…' : !device.valid() ? 'Unavailable' :
            device.pending() ? 'Restore' : 'Activate';
        return [first, setup ? 'Back' : 'Shortcut'];
    }
    function render(cv) {
        if (dark) {
            cv.fillRect(0,0,1600,520,'#000000');
            if (cv.chrome && cv.own) cv.chrome.dark = true;
            if (cv.own) cv.target(0,0,1600,520,wake,'NIGHT:wake',0);
        } else if (setup) {
            view.drawShortcut(cv, opted(), preference, shortcut);
        } else {
            const lines = !device.valid() ? ['Saved settings could not be read.', 'Night Panel is unavailable.'] :
                restoring ? ['Restoring previous settings…',''] :
                device.pending() ? [result || 'Saved settings found.', 'Restore before activating again.'] :
                result ? ['Night Panel off.', result] :
                ['Hide the map and cabin lights.', 'Dim the cluster and active HUD.'];
            view.draw(cv, {label:bar()[0], lines},toggle,shortcut,back);
        }
    }
    return {
        render, bar, shortcut, toggle,
        tick() {
            if (dark && visible()) share.publish(true,Date.now());
        },
        primary:() => setup ? preference() : toggle(),
        touch(phase) {
            if (!dark) return false;
            if (phase === 3) wake();
            return true;
        },
        reset() {
            setup = false;
            return dark ? wake() : work;
        }
    };
}

module.exports={ createNightPage };
