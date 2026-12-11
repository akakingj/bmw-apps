'use strict';

const net = require('net');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');

const W = 1600, H = 520;
const PAGES = ['Internet', 'Laptops'];
const C = { green: '#34d987', cyan: '#27d8ff', blue: '#4c8dff', amber: '#ffb52e', red: '#ff4b55' };
const short = (v, n) => {
    const s = String(v || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
const peerKey = (peer) => peer.ip + '/' + String(peer.mac || '').toLowerCase();
const sessionKey = (proxy) => proxy.active ? [proxy.address, proxy.port, proxy.client, proxy.expiresAt].join('/') : '';

mgu.run({ async start(ctx) {
    const socketPath = (ctx.spec.config && ctx.spec.config.socket) || '/run/hotspot-studio/control.sock';
    let page = 0, state = null, selectedKey = '', credential = null, notice = '', busy = false, polling = false;
    let visible = true, lastPoll = 0, actionEpoch = 0, hits = [];

    function send(message) {
        return new Promise((resolve, reject) => {
            let sock, buffer = '', done = false;
            const timer = setTimeout(() => finish(new Error('Hotspot Studio helper did not answer')), 4000);
            function finish(error, reply) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                if (sock) sock.destroy();
                if (error) reject(error); else resolve(reply);
            }
            try {
                sock = net.connect(socketPath);
                sock.setEncoding('utf8');
                sock.on('connect', () => sock.write(JSON.stringify(message) + '\n'));
                sock.on('data', (chunk) => {
                    buffer += chunk;
                    if (buffer.length > 65536) return finish(new Error('Hotspot Studio helper reply was too large'));
                    const end = buffer.indexOf('\n');
                    if (end < 0) return;
                    let reply;
                    try { reply = JSON.parse(buffer.slice(0, end)); }
                    catch (_) { return finish(new Error('Invalid Hotspot Studio helper reply')); }
                    if (!reply || !reply.ok) return finish(new Error(short(reply && reply.error, 120) || 'Hotspot Studio request was refused'));
                    if (!reply.state || !reply.state.enet || !reply.state.proxy)
                        return finish(new Error('Update the Hotspot Studio helper for BMW-ENET support'));
                    finish(null, reply);
                });
                sock.on('error', () => finish(new Error('Hotspot Studio helper is unavailable')));
                sock.on('end', () => finish(new Error('Hotspot Studio helper closed the connection')));
            } catch (_) { finish(new Error('Hotspot Studio helper is unavailable')); }
        });
    }

    const enet = () => state && state.enet || {};
    const uplink = () => state && state.uplink || {};
    const proxy = () => state && state.proxy || {};
    const clients = () => Array.isArray(enet().clients) ? enet().clients.filter((peer) => peer && net.isIPv4(peer.ip)) : [];
    const selectedClient = () => clients().find((peer) => peerKey(peer) === selectedKey);
    const enetAddress = () => String(enet().address || '').split('/')[0];
    const canStart = () => !!(selectedClient() && enetAddress() && uplink().state === 'online');
    const errorText = () => short(proxy().error || (state && state.error), 116);
    const listening = () => proxy().active === true && proxy().listening === true && !errorText();

    function updateState(next) {
        state = next;
        if (!selectedClient()) selectedKey = '';
        if (credential && credential.session !== sessionKey(proxy())) credential = null;
    }

    async function request(message) {
        if (busy) return;
        busy = true;
        actionEpoch++;
        notice = 'Working…';
        credential = null;
        try {
            const reply = await send(message);
            updateState(reply.state);
            const c = reply.credentials;
            if (message.action === 'start' && proxy().active && visible && c &&
                typeof c.username === 'string' && typeof c.password === 'string' && c.password) {
                credential = { session: sessionKey(proxy()), username: c.username, password: c.password };
            }
            notice = errorText() || (message.action === 'stop' ? 'Sharing stopped' : '');
        } catch (e) { notice = e.message; }
        finally { busy = false; lastPoll = Date.now(); }
    }

    async function poll() {
        if (busy || polling) return;
        polling = true;
        const epoch = actionEpoch;
        try {
            const reply = await send({ action: 'status' });
            if (epoch === actionEpoch) {
                updateState(reply.state);
                if (errorText()) notice = errorText();
                else if (notice === 'Hotspot Studio helper is unavailable' || notice === 'Hotspot Studio helper did not answer') notice = '';
            }
        } catch (e) {
            if (epoch === actionEpoch) {
                notice = e.message;
                credential = null;
                state = null;
            }
        } finally { lastPoll = Date.now(); polling = false; }
    }

    function start() {
        if (busy) return;
        const peer = selectedClient();
        if (!peer) { page = 1; notice = 'Select your laptop before starting a session'; return; }
        if (!canStart()) { notice = 'Wait for BMW-ENET and the Huawei uplink'; return; }
        page = 0;
        request({ action: 'start', client: peer.ip });
    }

    function stop() { if (proxy().active) request({ action: 'stop' }); }

    function button(cv, x, y, w, h, label, fn, color, enabled) {
        cv.roundRect(x, y, w, h, 9, withAlpha(color, enabled ? 0.18 : 0.06));
        cv.text(label, x + w / 2, y + h / 2 + 8, 24, enabled ? color : withAlpha(color, 0.48),
            { align: 'center', font: 'bold' });
        if (enabled) hits.push({ x, y, w, h, fn });
    }

    function internetPage(cv, t, showCredential) {
        const p = proxy(), u = uplink(), peer = selectedClient();
        const online = u.state === 'online';
        cv.text('Huawei internet over BMW-ENET', 34, 86, 34, t.text, { font: 'bold' });
        cv.text('Keep ISTA or E-Sys on direct ENET. Only HTTPS traffic configured to use the proxy goes through the Huawei.', 34, 119, 21, t.dim);
        G.panel(cv, t, 32, 139, 730, 266, 'Laptop and Huawei uplink');
        cv.text(online ? 'HUAWEI ONLINE' : 'WAITING FOR HUAWEI', 56, 205, 24, online ? C.green : C.amber, { font: 'bold' });
        cv.text('MGU on ENET: ' + (enetAddress() || 'unavailable'), 56, 252, 24, t.text);
        cv.text(peer ? 'Selected laptop: ' + peer.ip : 'No laptop selected', 56, 292, 24, t.text);
        cv.text('Join BMW-ENET, then ping the MGU from the laptop.', 56, 339, 22, t.dim);
        cv.text('Open Laptops and select the entry matching your laptop IP.', 56, 371, 21, t.dim);

        G.panel(cv, t, 780, 139, 788, 266, 'HTTPS proxy session');
        const status = listening() ? 'LISTENING • INTERNET NOT VERIFIED' :
            p.active ? (errorText() ? 'PROXY NOT READY' : 'STARTING PROXY') : 'OFF';
        cv.text(status, 804, 198, 22, listening() ? C.cyan : p.active ? C.amber : t.dim, { font: 'bold' });
        if (p.active) {
            const expiresAt = Number(p.expiresAt);
            const minutes = Number.isFinite(expiresAt) ? Math.max(0, Math.ceil((expiresAt - Date.now() / 1000) / 60)) : null;
            const remaining = minutes !== null ? '  •  ' + minutes + ' min remaining' : '';
            cv.text((p.address || enetAddress() || '—') + ':' + (p.port || 3129) + '  •  Client ' + (p.client || '—'), 804, 239, 23, t.text);
            if (showCredential) {
                cv.text('Username: ' + credential.username, 804, 280, 24, t.text);
                cv.text('Password: ' + credential.password, 804, 321, 29, C.cyan, { font: 'bold' });
            } else {
                cv.text(credential ? 'Waiting for the display to show the password.' : 'Password is shown only when generated.', 804, 284, 22, t.dim);
                if (!credential) cv.text('Select the laptop and choose New password to replace it.', 804, 318, 21, t.dim);
            }
            cv.text('HTTPS to public IPv4 port 443' + remaining, 804, 371, 21, t.dim);
        } else {
            cv.text('One laptop at a time, for up to 60 minutes.', 804, 255, 24, t.text);
            cv.text('Enter the shown proxy address and login in a compatible app.', 804, 299, 21, t.dim);
            cv.text('Stops when you end the session or iDrive restarts.', 804, 347, 21, t.dim);
        }

        if (p.active) {
            button(cv, 32, 425, 730, 62, 'Stop sharing', stop, C.red, !busy);
            button(cv, 780, 425, 788, 62, peer ? 'New password' : 'Select laptop', start, C.cyan, !busy);
        } else {
            button(cv, 32, 425, 730, 62, 'Select laptop', () => { page = 1; }, C.blue, !busy);
            button(cv, 780, 425, 788, 62, 'Start Huawei internet', start, C.green, !busy && canStart());
        }
    }

    function laptopsPage(cv, t) {
        const list = clients(), chosen = selectedClient(), index = list.indexOf(chosen);
        cv.text('Select your laptop on BMW-ENET', 34, 86, 34, t.text, { font: 'bold' });
        cv.text(enetAddress() ? 'If your laptop is missing, ping ' + enetAddress() + ' from it, then refresh.' :
            'Connect the MikroTik to the car and join BMW-ENET. The MGU address will appear here.', 34, 119, 21, t.dim);
        if (!list.length) {
            G.panel(cv, t, 32, 150, 1536, 235, 'No ENET laptops seen');
            cv.text('The list shows recent devices on the MGU’s ENET network.', 56, 239, 25, t.text);
            cv.text('Check the laptop’s IP and select that exact entry when it appears.', 56, 281, 22, t.dim);
        } else {
            const offset = index < 0 ? 0 : Math.floor(index / 4) * 4;
            list.slice(offset, offset + 4).forEach((row, i) => {
                const y = 149 + i * 58, selected = peerKey(row) === selectedKey;
                cv.roundRect(32, y, 1536, 51, 8, withAlpha(selected ? C.blue : t.text, selected ? 0.24 : 0.05));
                cv.fillRect(32, y, 6, 51, selected ? C.blue : t.edge);
                cv.text(selected ? 'SELECTED' : 'DEVICE ' + (offset + i + 1), 56, y + 33, 18, selected ? C.cyan : t.dim, { font: 'bold' });
                cv.text(row.ip, 324, y + 34, 26, t.text, { font: 'bold' });
                cv.text(row.mac || '—', 785, y + 33, 21, t.dim);
                cv.text(row.interface || 'ENET', 1530, y + 33, 20, t.dim, { align: 'right' });
                hits.push({ x: 32, y, w: 1536, h: 51, fn: () => { selectedKey = peerKey(row); notice = ''; } });
            });
            if (list.length > 4) cv.text((offset + 1) + '–' + Math.min(offset + 4, list.length) + ' of ' + list.length +
                '  •  Use Next laptop to cycle', 34, 400, 18, t.dim);
        }
        button(cv, 32, 425, 730, 62, 'Refresh laptop list', poll, C.blue, !busy);
        button(cv, 780, 425, 788, 62, proxy().active ? 'Start new session' : 'Start Huawei internet', start, C.green, !busy && canStart());
    }

    async function render() {
        if (visible && Date.now() - lastPoll > 1000) poll();
        if (credential && Number(proxy().expiresAt) * 1000 <= Date.now()) credential = null;
        const t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg);
        hits = [];
        const showCredential = page === 0 && visible && proxy().active && credential &&
            ctx.display && ctx.display.active('MAIN');
        if (page === 0) internetPage(cv, t, showCredential); else laptopsPage(cv, t);
        G.frame(cv, t, PAGES, page, [{ text: uplink().state === 'online' ? 'LTE ONLINE' : 'LTE OFFLINE',
            color: uplink().state === 'online' ? C.green : C.amber }]);
        const label = errorText() || notice;
        if (label) cv.text(short(label, 116), 1564, 512, 18, errorText() ? C.red : C.amber, { align: 'right' });
        if (showCredential) {
            // The kit can save software frames as PNGs, including its delayed fallback.
            // Never provide a disk-backed fallback callback for a frame with credentials.
            await ctx.display.present('MAIN_GFX', cv, () => Promise.resolve());
        } else await ctx.ui.image('MAIN_GFX', cv);
    }

    function nextClient() {
        const list = clients();
        page = 1;
        if (!list.length) { notice = 'No ENET laptops found'; return; }
        const i = list.findIndex((row) => peerKey(row) === selectedKey);
        selectedKey = peerKey(list[(i + 1) % list.length]);
        notice = '';
    }

    ctx.ui.onClick('BTN_PAGE', () => { page = (page + 1) % PAGES.length; });
    ctx.ui.onClick('BTN_ACTION', () => {
        if (page === 0 && proxy().active) stop(); else start();
    });
    ctx.ui.onClick('BTN_CLIENT', nextClient);
    ctx.ui.onClick('BTN_REFRESH', poll);
    ctx.onTab((i) => { if (i >= 0 && i < PAGES.length) page = i; });
    ctx.onTap((x, y) => {
        const hit = hits.find((h) => x >= h.x && x < h.x + h.w && y >= h.y && y < h.y + h.h);
        if (hit && !busy) hit.fn();
    });
    ctx.ui.onVisible((name, on) => {
        if (name !== 'MAIN') return;
        visible = on;
        if (on) poll();
        else credential = null;
    });
    ctx.loop('MAIN', 8, render);
    await poll();
} });
