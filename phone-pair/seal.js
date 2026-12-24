'use strict';
// A single recipient: the live car that generated the displayed ephemeral P-256 key.
// No network request contains the QR fragment, private key or clear text token.
window.SevenLink = (() => {
    const bytes = s => new TextEncoder().encode(s);
    const encode = a => btoa(String.fromCharCode(...a)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    const decode = s => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0));
    const hash = async s => new Uint8Array(await crypto.subtle.digest('SHA-256',bytes(s)));
    const curve = {name:'ECDH', namedCurve:'P-256'};
    async function prepare(fragment) {
        const match = /^#v1\.(\d{13})\.([A-Za-z0-9_-]{87})$/.exec(fragment);
        if (!match) throw Error('code');
        const expires = Number(match[1]), raw = decode(match[2]);
        if (raw[0]!==4 || encode(raw)!==match[2]) throw Error('key');
        const peer = await crypto.subtle.importKey('raw',raw,curve,false,[]);
        const salt = await hash('topic:'+fragment);
        const topic = 'seven-'+encode(salt);
        const digits = new DataView((await hash('verify:'+fragment)).buffer).getUint32(0);
        const code = String(digits%1000000).padStart(6,'0').replace(/^.../,'$& ');
        const until = Date.now()+300000;
        let sent=false;
        async function send(token) {
            if (sent || Date.now()>until || !/^github_pat_[A-Za-z0-9_]{40,220}$/.test(token)) throw Error('input');
            const local = await crypto.subtle.generateKey(curve,false,['deriveBits']);
            const pub = new Uint8Array(await crypto.subtle.exportKey('raw',local.publicKey));
            const bits = await crypto.subtle.deriveBits({name:'ECDH',public:peer},local.privateKey,256);
            const material = await crypto.subtle.importKey('raw',bits,'HKDF',false,['deriveKey']);
            new Uint8Array(bits).fill(0);
            const key = await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info:bytes('THE 7/pair/v1')},
                material,{name:'AES-GCM',length:256},false,['encrypt']);
            const iv = crypto.getRandomValues(new Uint8Array(12)), clear = bytes(token);
            token = '';
            let box;
            try {
                box = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes(fragment)},key,clear);
            } finally { clear.fill(0); }
            const body = ['v1',encode(pub),encode(iv),encode(new Uint8Array(box))].join('.');
            if (sent || Date.now()>until) throw Error('expired');
            const abort = new AbortController();
            const timer = setTimeout(()=>abort.abort(),15000);
            try {
                const response = await fetch('https://ntfy.sh/'+topic,{
                    method:'POST',headers:{'X-Cache':'no','X-Firebase':'no','Content-Type':'text/plain'},
                    credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
                    signal:abort.signal,body
                });
                if (!response.ok) throw Error('network');
                sent=true;
            } finally { clearTimeout(timer); }
        }
        return {code,expires,send};
    }
    return {prepare};
})();
