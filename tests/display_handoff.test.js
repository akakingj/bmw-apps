'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const renderd = require('../kit/runtime/renderd');
const theme = require('../kit/runtime/themes').theme;
const NativeClient = renderd.RenderClient;

// Only the renderer transport is simulated. The image passed to the HMI is
// the result of the real Recorder -> Canvas software path.
class Renderer extends EventEmitter {
    constructor(_id, _log, opts) {
        super();
        this.opts = opts;
        this.native = Renderer.native;
        this.ready = false;
        this.visible = false;
        this.onScreen = null;
        this.touch = true;
        this.info = { controller: true };
        this.screen = { w: 1920, h: 720 };
        this.frames = 0;
    }
    static available() { return true; }
    connect() { this.ready = true; this.emit('ready'); }
    place() {}
    show(on) { this.visible = on; }
    claim() {}
    grab(on) { this.grabbed = !!on; }
    frame() { this.frames++; return true; }
    state(onScreen, front) {
        this.onScreen = onScreen;
        this.emit('state', { onScreen, front });
    }
}
renderd.RenderClient = Renderer;
const { Display } = require('../kit/runtime/display');
renderd.RenderClient = NativeClient;

function setup(native, preferKitRenderer = false) {
    Renderer.native = native;
    let focused = true, onFocus;
    const hmi = { images: [], buttons: [], invalidations: 0 };
    const ui = {
        onVisible() {},
        onFocus(fn) { onFocus = fn; },
        isVisible(name) { return name === 'MAIN'; },
        hasFocus() { return focused; },
        visible(id, on) { hmi.buttons.push([id, on]); },
        _invalidate() { hmi.invalidations++; },
    };
    const settings = { get() {}, onChange() {} };
    const log = { info() {}, warn() {}, error() {} };
    const spec = { id: 'fixture', title: 'Fixture',
        screens: [{ name: 'MAIN', kind: 'canvas', preferKitRenderer, buttons: [['BTN_PAGE', 'Next']] }] };
    const display = new Display(ui, log, spec, settings, () => theme());
    const gpu = display.gpu;
    function openSurface() {
        clearTimeout(display.showTimer);
        display.showTimer = null;
        gpu.show(true);
    }
    function focus(on) { focused = on; onFocus('MAIN'); }
    function paint() {
        const recorder = display.canvas(1600, 520).clear('#123456');
        return display.present('MAIN_GFX', recorder, (_name, canvas) => {
            hmi.images.push(Array.from(canvas.d.subarray(0, 3)));
            return Promise.resolve();
        });
    }
    function cleanup() {
        clearTimeout(display.showTimer);
        clearTimeout(display.frontTimer);
        clearInterval(display.keepTimer);
    }
    openSurface();
    return { display, gpu, hmi, focus, paint, openSurface, cleanup };
}

async function nativeHandoff() {
    const { display, gpu, hmi, focus, paint, openSurface, cleanup } = setup(true);
    try {
        await paint();
        assert.strictEqual(gpu.frames, 1, 'submit the first frame before the acknowledgment');
        assert.deepStrictEqual(hmi.images, [[18, 52, 86]], 'pending renderer keeps actual page in HMI');
        assert.deepStrictEqual(hmi.buttons, [['BTN_PAGE', true]]);
        assert.strictEqual(gpu.grabbed, false);
        assert.strictEqual(display.active(), false, 'pending path keeps software pacing');

        gpu.state(false, true);
        assert.strictEqual(hmi.invalidations, 0, 'being in front does not confirm surface coverage');
        assert.strictEqual(hmi.buttons.length, 1);
        gpu.state(true, true);
        gpu.state(true, true);
        assert.strictEqual(display.active(), true);
        assert.deepStrictEqual(hmi.buttons[1], ['BTN_PAGE', false]);
        assert.strictEqual(hmi.invalidations, 1, 'one appearance acknowledgment, one handoff');
        assert.strictEqual(gpu.grabbed, true);
        await paint();
        assert.notDeepStrictEqual(hmi.images[1], [18, 52, 86], 'blank the native image only after acknowledgment');

        gpu.state(false, true);
        gpu.state(false, true);
        assert.strictEqual(display.active(), false);
        assert.strictEqual(gpu.grabbed, false);
        assert.strictEqual(hmi.invalidations, 2, 'one loss, one fallback handoff');
        assert.deepStrictEqual(hmi.buttons[2], ['BTN_PAGE', true]);
        assert.deepStrictEqual(hmi.images[2], [18, 52, 86], 'restore a usable page on surface loss');
        await paint();
        gpu.state(true, true);
        await paint();

        const beforePopup = hmi.buttons.length;
        focus(false);
        gpu.state(false, false);
        gpu.state(false, false);
        const popupImages = hmi.images.length;
        await paint();
        assert.strictEqual(hmi.buttons.length, beforePopup, 'no native button flapping under an HMI popup');
        assert.strictEqual(hmi.images.length, popupImages, 'app does not repaint over the covering popup');

        focus(true);
        assert.strictEqual(hmi.invalidations, 5, 'return to focus performs only one fallback reset');
        assert.deepStrictEqual(hmi.buttons[beforePopup], ['BTN_PAGE', true]);
        openSurface();
        await paint();
        gpu.state(true, true);
        assert.deepStrictEqual(hmi.buttons[beforePopup + 1], ['BTN_PAGE', false]);
    } finally { cleanup(); }
}

async function legacy() {
    const { display, gpu, hmi, paint, cleanup } = setup(false);
    try {
        await paint();
        assert.strictEqual(display.active(), true);
        assert.strictEqual(gpu.frames, 1);
        assert.notDeepStrictEqual(hmi.images[0], [18, 52, 86], 'legacy path has no visibility acknowledgment');
        assert.deepStrictEqual(hmi.buttons, [['BTN_PAGE', true]]);
    } finally { cleanup(); }
}

// The Store daemon yields kit clients to a separately installed kit
// renderer. Don't reconnect to the daemon that just handed us off.
function socketSelection() {
    const fs = require('fs'), vm = require('vm');
    const paths = [], store = '/run/mgu-render/render.sock', kit = '/run/mgu-renderd/renderd.sock';
    const net = { createConnection(path) {
        paths.push(path);
        const socket = new EventEmitter();
        socket.write = () => true;
        return socket;
    } };
    let clients = {}, retry;
    vm.runInNewContext(fs.readFileSync(require.resolve('../kit/runtime/renderd'), 'utf8'), {
        module: clients, Buffer, process: { env: {}, platform: 'linux' },
        require: id => ({fs:{statSync:()=>({isSocket:()=>true})}, net, events:EventEmitter, './record':{}})[id],
        setTimeout(fn) { retry=fn; return 1; }, clearTimeout() {}
    });
    const spec = require('../apps/cluster_light_keeper/app.json');
    const { gpu, cleanup } = setup(true, spec.screens[0].preferKitRenderer);
    const log = { info(){}, warn(){} };
    try {
        const c = new clients.exports.RenderClient(spec.id, log, gpu.opts);
        c.connect();
        c.sock.emit('error', Error('connection refused'));
        c.sock.emit('close');
        retry();
        c.sock.emit('connect');
        const ready = Buffer.alloc(20);
        ready.writeUInt32LE(101, 0); ready.writeUInt32LE(12, 4);
        ready.writeUInt32LE(1920, 12); ready.writeUInt32LE(720, 16);
        c.sock.emit('data', ready);
        c.sock.emit('close');
        retry();
        c.sock.emit('connect');
        c.sock.emit('close'); // Kit accepts but closes before READY.
        retry();
        new clients.exports.RenderClient('another_app', log, {}).connect();
        new clients.exports.RenderClient('explicit', log, {preferKit:true, socket:'/custom'}).connect();
        assert.deepStrictEqual(paths,[kit,store,kit,store,store,'/custom']);
    } finally { cleanup(); }
}

(async () => {
    socketSelection();
    await nativeHandoff();
    await legacy();
    console.log('Display handoff: native pending, acknowledgment, loss, popup and legacy passed.');
})().catch(err => { console.error(err); process.exitCode = 1; });
