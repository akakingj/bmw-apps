'use strict';
(() => {
    let fragment = location.hash;
    try {
        history.replaceState(null, '', location.pathname);
    } catch (_) { return; }
    if (!fragment || window.top !== window || location.origin !== 'https://alexp50.github.io' ||
        location.pathname !== '/bmw-apps/' || !window.isSecureContext) return;

    const get = id => document.getElementById(id);
    const field = get('token'), match = get('match'), send = get('send');
    const opened = Date.now(), limit = 5 * 60 * 1000;
    let link, timer, closed = false;

    function show(section) {
        for (const id of ['notice','compare','entry']) get(id).hidden = section !== id;
        get('privacy').hidden = section === 'notice';
    }
    function notice(title, message) {
        get('title').textContent = title;
        get('message').textContent = message;
        show('notice');
    }
    function clear() {
        clearTimeout(timer);
        fragment = '';
        link = null;
        get('code').textContent = '';
        field.value = '';
        field.disabled = send.disabled = match.disabled = true;
    }
    function expire() {
        clear();
        notice('Pairing expired', 'Start pairing again in THE 7 and scan a fresh QR code.');
    }
    function current() {
        if (closed || !link) return false;
        if (Date.now() - opened >= limit) {
            expire();
            return false;
        }
        return true;
    }
    window.addEventListener('pagehide', () => {
        closed = true;
        clear();
        notice('Pairing closed', 'Check the result in iDrive. To start again, scan a new code.');
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) current();
    });

    match.addEventListener('click', () => {
        if (match.disabled || !current()) return;
        match.disabled = true;
        get('code').textContent = '';
        show('entry');
        field.disabled = send.disabled = false;
        field.focus();
    });
    field.addEventListener('input', () => { get('error').hidden = true; });
    field.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            send.click();
        }
    });
    send.addEventListener('click', async () => {
        if (send.disabled || !current()) return;
        if (!/^github_pat_[A-Za-z0-9_]{40,220}$/.test(field.value.trim())) {
            field.value = '';
            get('error').hidden = false;
            field.focus();
            return;
        }
        send.disabled = true;
        try {
            const result = link.send(field.value.trim());
            clear();
            notice('Sending securely…', 'Leave the pairing screen open in iDrive.');
            await result;
            if (!closed) notice('Check iDrive', 'Look for “Paired” in THE 7. Tap Upload now and check for a private issue number. If pairing has expired, scan a new code.');
        } catch (_) {
            clear();
            if (!closed) notice('Transfer not confirmed', 'Check iDrive first. If it is not paired, check both internet connections and scan a new code.');
        }
    });

    async function prepare() {
        notice('Opening pairing…', 'Keep the code visible in iDrive.');
        try {
            const session = await window.SevenLink.prepare(fragment);
            if (closed) return;
            fragment = '';
            link = session;
            if (!current()) return;
            // iDrive has its own five-minute timeout. Its clock can differ from the phone.
            timer = setTimeout(expire, limit - (Date.now() - opened));
            get('code').textContent = link.code;
            match.disabled = false;
            show('compare');
        } catch (_) {
            clear();
            if (!closed) notice('Cannot open this code', 'Start pairing again in THE 7 and open the new code in Safari.');
        }
    }
    prepare();
})();
