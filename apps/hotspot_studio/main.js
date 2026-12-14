'use strict';

const net = require('net');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');

const W = 1600, H = 520;
const PAGES = ['Internet', 'Laptops', 'Diagnostics'];
const DIAGNOSTICS = 2;
const PARK_AGE_MS = 3200;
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
    let diagSelectedKey = '', diagNotice = '', diagOwned = '';
    let diagControl = false, diagPing = 0, diagPingBusy = false, diagRevoking = false;
    let diagStarting = false, diagStartCancelled = false, diagLastRevoke = 0;
    let speedFeed = null, gearFeed = null, speed = null, speedAt = 0;
    let gearbox = null, gearboxAt = 0, powertrain = null, powertrainAt = 0;

    const rawValue = (x) => x && typeof x === 'object' ?
        (x.value === undefined ? x._value : x.value) : x;
    const fresh = (at, now) => at > 0 && now >= at && now - at < PARK_AGE_MS;
    const ready = (feed) => !!feed && feed.available === true && !feed.error;
    function parked() {
        const now = Date.now();
        const a = fresh(gearboxAt, now), b = fresh(powertrainAt, now);
        return ready(speedFeed) && ready(gearFeed) && fresh(speedAt, now) && speed === 0 &&
            (a || b) && (!a || gearbox === 'P') && (!b || powertrain === 'P');
    }
    const diagVisible = () => visible && page === DIAGNOSTICS && ctx.ui.isVisible('MAIN') &&
        (!ctx.ui.hasFocus || ctx.ui.hasFocus('MAIN'));
    const diagPermit = () => diagVisible() && parked();
    const VEHICLE = 'de.bmw.infotainment.vehicle.Vehicle2';
    const INFO = 'de.bmw.infrastructure.VehicleInformation';

    function recordSpeed(v) {
        const k = rawValue(v && v.speedVehicleCentreOfGravity);
        speed = typeof k === 'number' && Number.isFinite(k) ? k : null;
        speedAt = Date.now();
        diagTick();
    }
    function recordGearbox(v) {
        const k = rawValue(v && v.statusActualStageDrive);
        gearbox = k === 1 || k === '1' || k === 'P' ? 'P' : null;
        gearboxAt = Date.now();
        diagTick();
    }
    function recordPowertrain(v) {
        const k = rawValue(v && v.statusGearSelectionDrive);
        powertrain = k === 3 || k === '3' || k === 'P' ? 'P' : null;
        powertrainAt = Date.now();
        diagTick();
    }

    function send(message, permit) {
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
                sock.on('connect', () => {
                    if (permit && !permit()) return finish(new Error('Keep Diagnostics open with the car in Park at zero speed'));
                    sock.write(JSON.stringify(message) + '\n');
                });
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
    const factoryDiag = () => state && state.factoryDiag || {};
    const diagClients = () => Array.isArray(factoryDiag().clients) ? factoryDiag().clients.filter(
        (peer) => peer && net.isIPv4(peer.ip) && /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(peer.mac || '')
    ) : [];
    const selectedDiagClient = () => diagClients().find((peer) => peerKey(peer) === diagSelectedKey);
    const diagAddress = () => net.isIPv4(factoryDiag().address) ? factoryDiag().address : '';
    const diagPort = () => [6801, 16801].includes(factoryDiag().port) ? factoryDiag().port : null;
    const diagError = () => short(factoryDiag().error, 118);
    const diagReady = () => factoryDiag().workerReady === true;
    const diagListening = () => factoryDiag().active === true && factoryDiag().listening === true && diagPort() && !diagError();
    const canStartDiag = () => !!(selectedDiagClient() && diagAddress() && diagReady() && diagPermit());
    const diagSession = () => factoryDiag().active ?
        [factoryDiag().address, factoryDiag().client, factoryDiag().expiresAt].join('/') : '';

    function setPage(next) {
        if (next === page) return;
        const leavingDiagnostics = page === DIAGNOSTICS;
        page = next;
        if (leavingDiagnostics) releaseDiag();
    }

    function releaseDiag() {
        if (diagStarting) diagStartCancelled = true;
        if ((!diagOwned && !factoryDiag().active) || diagRevoking) return;
        // Never renew a revoked grant, even if an old status reply arrives.
        const wasOwned = !!diagOwned;
        diagOwned = '';
        if (!wasOwned && Date.now() - diagLastRevoke < 750) return;
        diagLastRevoke = Date.now();
        diagRevoking = true;
        const epoch = ++actionEpoch;
        send({ action: 'diag-heartbeat', parked: false }).then((reply) => {
            if (epoch === actionEpoch) updateState(reply.state);
        }).catch(() => {
            // The helper also expires the session if it stops receiving heartbeats.
        }).then(() => {
            diagRevoking = false;
        });
    }

    function diagTick() {
        if (!diagPermit()) { releaseDiag(); return; }
        if (!diagOwned || diagOwned !== diagSession() || diagPingBusy || diagControl || diagRevoking ||
            Date.now() - diagPing < 950) return;
        diagPingBusy = true;
        diagPing = Date.now();
        const session = diagOwned, epoch = actionEpoch;
        send({ action: 'diag-heartbeat', parked: true }, () => diagPermit() && diagOwned === session)
            .then((reply) => { if (diagOwned === session && epoch === actionEpoch) updateState(reply.state); })
            .catch((e) => { if (diagOwned === session) diagNotice = e.message; })
            .then(() => { diagPingBusy = false; if (!diagPermit()) releaseDiag(); });
    }

    async function diagnosticAction() {
        if (busy || diagControl || diagRevoking) return;
        const startDiag = !factoryDiag().active;
        const peer = selectedDiagClient();
        if (startDiag && !canStartDiag()) {
            diagNotice = !diagReady() ? 'Restart iDrive after updating the Hotspot Studio helper' :
                !parked() ? 'Waiting for fresh Park and zero-speed readings' :
                'Join the BMW hotspot and select this laptop';
            return;
        }
        diagControl = true;
        diagStarting = startDiag;
        diagStartCancelled = false;
        actionEpoch++;
        diagNotice = startDiag ? 'Starting diagnostic session…' : 'Stopping diagnostic session…';
        if (!startDiag) diagOwned = '';
        try {
            const reply = await send(startDiag ?
                { action: 'diag-start', client: peer.ip, clientMac: peer.mac.toLowerCase(), parked: true } :
                { action: 'diag-stop' }, startDiag ? () => diagPermit() && !diagStartCancelled : undefined);
            updateState(reply.state);
            diagOwned = startDiag ? diagSession() : '';
            diagPing = Date.now();
            diagNotice = startDiag ? diagError() : 'Diagnostics stopped';
        } catch (e) {
            diagNotice = e.message;
            if (!startDiag) releaseDiag();
        } finally {
            diagControl = false;
            diagStarting = false;
            if (diagStartCancelled || !diagPermit()) releaseDiag();
        }
    }

    function updateState(next) {
        state = next;
        if (!selectedClient()) selectedKey = '';
        if (!selectedDiagClient()) diagSelectedKey = '';
        if (diagOwned && diagOwned !== diagSession()) diagOwned = '';
        if (credential && credential.session !== sessionKey(proxy())) credential = null;
    }

    async function request(message) {
        if (busy || diagControl) return;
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
        if (busy || diagControl || polling) return;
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
                diagNotice = e.message;
                credential = null;
                state = null;
                if (diagOwned) releaseDiag();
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

    function diagnosticsPage(cv, t) {
        const d = factoryDiag(), list = diagClients(), chosen = selectedDiagClient(), index = list.indexOf(chosen);
        cv.text('ISTA over BMW built-in Wi-Fi', 34, 86, 34, t.text, { font: 'bold' });
        cv.text('Pair one laptop for read-only VIN and fault queries. Keep this screen open while the car is parked.', 34, 119, 21, t.dim);
        G.panel(cv, t, 32, 139, 730, 266, 'Factory hotspot laptops');
        if (!list.length) {
            cv.text('No factory hotspot laptop seen.', 56, 228, 24, t.text);
            cv.text(diagAddress() ? 'Join BMW Wi-Fi and ping ' + diagAddress() + ' from the laptop.' :
                'Turn on the BMW Wi-Fi hotspot in iDrive.', 56, 275, 21, t.dim);
            cv.text('Then refresh and match your laptop IP and MAC.', 56, 316, 21, t.dim);
        } else {
            const offset = index < 0 ? 0 : Math.floor(index / 4) * 4;
            list.slice(offset, offset + 4).forEach((row, i) => {
                const y = 181 + i * 49, selected = peerKey(row) === diagSelectedKey;
                const changeable = !d.active && !diagControl;
                cv.roundRect(56, y, 680, 43, 7, withAlpha(selected ? C.blue : t.text, selected ? 0.24 : 0.05));
                cv.text(row.ip, 77, y + 28, 22, selected ? C.cyan : t.text, { font: 'bold' });
                cv.text(row.mac, 323, y + 28, 20, t.dim);
                if (selected) cv.text('SELECTED', 717, y + 28, 16, C.cyan, { align: 'right' });
                if (changeable) hits.push({ x: 56, y, w: 680, h: 43, fn: () => { diagSelectedKey = peerKey(row); diagNotice = ''; } });
            });
            if (list.length > 4) cv.text((offset + 1) + '–' + Math.min(offset + 4, list.length) + ' of ' + list.length +
                '  •  Use Next laptop to cycle', 56, 395, 16, t.dim);
        }
        G.panel(cv, t, 780, 139, 788, 266, 'Read-only ISTA session');
        const status = diagListening() ? 'LISTENING • ISTA NOT VERIFIED' :
            diagError() || (diagAddress() && !diagReady()) ? 'DIAGNOSTICS NOT READY' :
                d.active ? 'STARTING DIAGNOSTICS' : 'OFF';
        cv.text(status, 804, 198, 22, diagListening() ? C.cyan : status === 'OFF' ? t.dim : C.amber, { font: 'bold' });
        cv.text('Manual ENET target: ' + (diagAddress() || 'unavailable') +
            (diagListening() ? ':' + diagPort() : ''), 804, 244, 24, t.text);
        cv.text(parked() ? 'Park and 0 km/h confirmed' : 'Waiting for fresh Park and zero-speed readings', 804, 282,
            20, parked() ? C.green : C.amber);
        const expiresAt = Number(d.expiresAt);
        const remain = Number.isFinite(expiresAt) ? '  •  ' + Math.max(0, Math.ceil((expiresAt - Date.now() / 1000) / 60)) + ' min remaining' : '';
        cv.text(d.active ? 'Paired laptop: ' + (d.client || '—') + remain : 'No MikroTik or Huawei connection needed.', 804, 323, 20, t.dim);
        const detail = diagListening() && diagPort() === 16801 ? 'Port 6801 busy. Use EDIABAS DiagnosticPort = 16801.' :
            diagAddress() && !diagReady() ? 'Diagnostics service offline. Restart iDrive after updating.' :
            'Coding, service jobs, and clearing faults are blocked.';
        cv.text(detail, 804, 366, 20, t.dim);
        button(cv, 32, 425, 730, 62, 'Refresh laptop list', poll, C.blue, !diagControl);
        button(cv, 780, 425, 788, 62, d.active ? 'Stop diagnostics' : 'Start read-only diagnostics',
            diagnosticAction, d.active ? C.red : C.green, !diagControl && !diagRevoking && (d.active || canStartDiag()));
    }

    async function render() {
        if (visible && Date.now() - lastPoll > 1000) poll();
        diagTick();
        if (credential && Number(proxy().expiresAt) * 1000 <= Date.now()) credential = null;
        const t = ctx.theme(), cv = ctx.canvas(W, H).clear(t.bg);
        hits = [];
        const showCredential = page === 0 && visible && proxy().active && credential &&
            ctx.display && ctx.display.active('MAIN');
        if (page === DIAGNOSTICS) diagnosticsPage(cv, t);
        else if (page === 0) internetPage(cv, t, showCredential);
        else laptopsPage(cv, t);
        const badges = page === DIAGNOSTICS ? [{ text: 'READ ONLY', color: C.cyan }] :
            [{ text: uplink().state === 'online' ? 'LTE ONLINE' : 'LTE OFFLINE',
                color: uplink().state === 'online' ? C.green : C.amber }];
        G.frame(cv, t, PAGES, page, badges);
        const problem = page === DIAGNOSTICS ? diagError() : errorText();
        const label = problem || (page === DIAGNOSTICS ? diagNotice ||
            (state && !state.factoryDiag ? 'Update the Hotspot Studio helper and restart iDrive for Diagnostics' : '') : notice);
        if (label) cv.text(short(label, 116), 1564, 512, 18, problem ? C.red : C.amber, { align: 'right' });
        if (showCredential) {
            // The kit can save software frames as PNGs, including its delayed fallback.
            // Never provide a disk-backed fallback callback for a frame with credentials.
            await ctx.display.present('MAIN_GFX', cv, () => Promise.resolve());
        } else await ctx.ui.image('MAIN_GFX', cv);
    }

    function nextClient() {
        if (page === DIAGNOSTICS) {
            if (factoryDiag().active || diagControl) return;
            const list = diagClients();
            if (!list.length) { diagNotice = 'No factory hotspot laptops found'; return; }
            const i = list.findIndex((row) => peerKey(row) === diagSelectedKey);
            diagSelectedKey = peerKey(list[(i + 1) % list.length]);
            diagNotice = '';
            return;
        }
        const list = clients();
        page = 1;
        if (!list.length) { notice = 'No ENET laptops found'; return; }
        const i = list.findIndex((row) => peerKey(row) === selectedKey);
        selectedKey = peerKey(list[(i + 1) % list.length]);
        notice = '';
    }

    ctx.ui.onClick('BTN_PAGE', () => setPage((page + 1) % PAGES.length));
    ctx.ui.onClick('BTN_ACTION', () => {
        if (page === DIAGNOSTICS) diagnosticAction();
        else if (page === 0 && proxy().active) stop();
        else start();
    });
    ctx.ui.onClick('BTN_CLIENT', nextClient);
    ctx.ui.onClick('BTN_REFRESH', poll);
    ctx.onTab((i) => { if (i >= 0 && i < PAGES.length) setPage(i); });
    ctx.onTap((x, y) => {
        const hit = hits.find((h) => x >= h.x && x < h.x + h.w && y >= h.y && y < h.y + h.h);
        if (hit && !busy) hit.fn();
    });
    ctx.ui.onVisible((name, on) => {
        if (name !== 'MAIN') return;
        visible = on;
        if (on) poll();
        else { credential = null; releaseDiag(); }
    });
    if (ctx.ui.onFocus) ctx.ui.onFocus((name, focused) => {
        if (name === 'MAIN' && !focused) releaseDiag();
    });
    ctx.loop('MAIN', 8, render);
    // Do not block the existing Huawei pages if these optional signals are unavailable.
    ctx.signals.watch(VEHICLE, '1', { statusCarSpeed2: recordSpeed }, ctx.log, { pollMs: 750 })
        .then((feed) => { speedFeed = feed; }).catch(() => {});
    ctx.signals.watch(INFO, '1', { statusGearboxDrive: recordGearbox, DataPowerTrain2: recordPowertrain },
        ctx.log).then((feed) => { gearFeed = feed; }).catch(() => {});
    await poll();
} });
