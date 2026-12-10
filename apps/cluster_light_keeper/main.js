'use strict';

const fs = require('fs');
const mgu = require('./kit/mgu');
const mini = require('./mini-preview');

const STATUS = '/var/opt/mgu-cluster-light-keeper/status.json';
const WAITING = ['Waiting for the first check', 'The background check starts on the next full iDrive boot.', '#eeb66d'];
const PHASES = Object.freeze({
    watching: ['Profile protected', 'The saved camera profile will be restored if an update resets it.', '#53d897'],
    not_installed: ['Cluster Functions is not installed', 'Install Cluster Functions from its original Store source.', '#eeb66d'],
    waiting_install: ['Waiting for Cluster Functions', 'The installed app files are not ready for a check.', '#eeb66d'],
    waiting_confirmation: ['Waiting for a verified profile', 'This keeper needs the green 2, red 0 profile to be set and confirmed first.', '#eeb66d'],
    unsupported: ['Profile has changed upstream', 'This version does not advertise the expected camera profile.', '#eeb66d'],
    settings_unreadable: ['Settings cannot be read', 'The helper will retry when the settings file can be read.', '#eeb66d'],
    different_mapping: ['The learned colours differ', 'The helper paused because the camera reported a different mapping.', '#eeb66d'],
    error: ['The background check hit a problem', 'The helper will retry on its next check.', '#eeb66d'],
});

const GONG_PHASES = Object.freeze({
    ready: ['Gong request ready. Takes effect the next time Cluster Functions starts.', '#53d897'],
    unsupported: ['Gong: this build or its audio interface was not recognized.', '#eeb66d'],
    retry: ['Gong: waiting to recheck the installed build.', '#eeb66d'],
    error: ['Gong: the check could not finish. The helper will retry.', '#eeb66d'],
});
const GONG_WAITING = ['Gong: waiting for the background check.', '#adbaca'];

function readStatus() {
    try {
        if (fs.statSync(STATUS).size > 4096) return {};
        return JSON.parse(fs.readFileSync(STATUS, 'utf8')) || {};
    } catch (_) { return {}; }
}

const SAFE_VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}([+-][A-Za-z0-9.-]{1,20})?$/;
function version(value, fallback) {
    return typeof value === 'string' && SAFE_VERSION.test(value) ? value : fallback;
}

mgu.run({start(ctx) {
    let s = {}, key = '', lastKey, canvas, lastRead = 0, visible = true, epoch = 0, busy = false;
    let previewStatus = 'Parked preview only. The automatic gong stays as it is.';
    function testMini() {
        if (busy || !visible || ctx.preview) return;
        const testEpoch = epoch;
        busy = true;
        previewStatus = 'Checking Park and BMW overlay audio...';
        canvas = null;
        mini.preview(ctx, () => !visible || epoch !== testEpoch)
            .then(message => { previewStatus = message; }, () => { previewStatus = 'MINI_POC preview failed.'; })
            .then(() => { busy = false; canvas = null; });
    }
    ctx.ui.onClick('BTN_MINI_PREVIEW', testMini);
    ctx.ui.onVisible((screen, on) => {
        if (screen !== 'MAIN') return;
        visible = on;
        if (!on) epoch++;
    });
    ctx.onLayout(() => { canvas = null; });
    ctx.loop('MAIN', 1, () => {
        if (Date.now() - lastRead >= 1000) {
            lastRead = Date.now();
            s = readStatus();
            key = JSON.stringify(s);
        }
        if (!canvas || key !== lastKey) {
            lastKey = key;
            const own = Object.prototype.hasOwnProperty.call(PHASES, s.phase);
            const view = own ? PHASES[s.phase] : WAITING;
            const cv = ctx.canvas(1600, 520).clear('#10151b');
            cv.roundRect(44, 58, 1512, 432, 14, '#1a222b');
            cv.fillRect(44, 80, 5, 358, view[2]);
            cv.text(view[0], 88, 132, 45, view[2], {font: 'bold'});
            cv.text(view[1], 88, 181, 27, '#e1e9f1');
            cv.fillRect(88, 215, 1424, 1, '#3c4753');
            cv.text('Camera profile', 88, 270, 24, '#adbaca');
            cv.text(s.pinned ? 'B  |  Green 2, red 0' : 'Not saved', 88, 320, 36, '#f2f6fa');
            cv.text('Cluster Functions', 710, 270, 24, '#adbaca');
            cv.text(version(s.version, 'Unknown'), 710, 320, 36, '#f2f6fa');
            cv.text('Restores', 1240, 270, 24, '#adbaca');
            cv.text(Number.isInteger(s.restored) ? String(s.restored) : '0', 1240, 320, 36, '#f2f6fa');
            const build = version(s.lastRestored, '');
            cv.text(build ? 'Last restored on ' + build + '. Reopen Cluster Functions to reload its settings.' :
                'Checks automatically while iDrive is awake.', 88, 365, 23, '#adbaca');
            const gong = Object.prototype.hasOwnProperty.call(GONG_PHASES, s.gong) ? GONG_PHASES[s.gong] : GONG_WAITING;
            cv.text(gong[0], 88, 405, 20, gong[1]);
            cv.text(previewStatus.slice(0, 82), 88, 457, 21, '#bfd4e8');
            if (cv.own) {
                cv.roundRect(1115, 422, 396, 52, 9, busy ? '#324250' : '#1f4d75');
                cv.text(busy ? 'Checking...' : 'Play MINI_POC', 1141, 455, 25, '#f2f6fa');
                if (!busy) cv.target(1115, 422, 396, 52, testMini, 'mini-poc-preview');
            }
            canvas = cv;
        }
        // iDrive may request a new frame when the screen is reopened.
        return ctx.ui.image('MAIN_GFX', canvas);
    });
}});
