'use strict';

// Log text is untrusted. Reconstruct short excerpts from diagnostic words
// and tightly formatted codes only, both before persistence and before upload.
const words=new Map();
for (const word of (
    'a an the and or in to from while on off of at by with without for after before during again already due is are was has be not no '+
    'INFO WARN WARNING ERROR ERR FATAL SDK_ERROR SDK_WARN crash crashed exit code exception uncaught uncaughtException '+
    'Promise unhandled rejection unhandledRejection TypeError RangeError ReferenceError SyntaxError RemoteError Error '+
    'read reading write writing open close file directory path access permission denied exists missing invalid value property properties '+
    'undefined null object function method argument parse parsing token unexpected end string number JSON buffer memory out limit exceeded '+
    'cannot could unable failed failure failing refused rejected stopped cancelled aborted unsupported supported available unavailable '+
    'initialization init load loading save update start starting startup reason autostart initialized subscribe subscription units service '+
    'app front screen display render renderer renderd frame model RHMI INVALID_MODELID cached updates send sendCachedUpdates '+
    'connection connected connecting closed disconnected disconnect reset broken pipe socket network host server client '+
    'request response lookup resolve resolver DNS timeout timed out waiting provisioning retry retrying lost reachable unreachable '+
    'ECONNRESET ECONNREFUSED ETIMEDOUT EPIPE ENOTFOUND EAI_AGAIN SERVFAIL ENETUNREACH EHOSTUNREACH EACCES EPERM ENOSPC ENOENT '+
    'EEXIST EADDRINUSE EINVAL EIO EBUSY EBADF EROFS ENOTDIR ENODEV HTTP HTTPS TLS certificate expired unknown status '+
    'TASU weather RTTI signal gong volume audio playback upload battery monitor charging voltage current data vehicle proxy '+
    'cluster ambient config map widget camera traffic green red colour mode DPF regeneration engine temperature sensor '+
    'strobe show lights light lamp lamps body controller functions high low beam cornL cornR fog fogL fogR indL indR parkL parkR '+
    'brake reverse rearFog ess left right turn indicator parking rear cornering flashes flash other ways none bytes bdc flm fle '+
    'NRC diagnostic conditions correct negative response ECU UDS CAN flm2 g05 '+
    'forecast traffic cache stale expired rejected server response certificate authentication TLS handshake refused backend '+
    'connect disconnected route missing provisioning unavailable subscription refresh'
).split(' ')) words.set(word.toLowerCase(),word);

// Ambient Config records the results of its own read-only capability checks
// in one long line. Retain the controller family and reply shape, never
// addresses, payload bytes, file names or arbitrary suffixes.
function lampProbe(text) {
    const groups=[];
    for (const piece of text.split(',').slice(0,8)) {
        const m=/^\s*(flm2?|fle|bdc|g05)(?:@[a-f0-9]{2})?\s+(?:7f 22 ([a-f0-9]{2})|NRC ([a-f0-9]{2})|(\d{1,4}) bytes|(none))\s*$/i.exec(piece);
        if (m) groups.push(m[1].toLowerCase()+' '+(m[4]?m[4]+' bytes':m[5]?'none':'NRC '+(m[2]||m[3]).toUpperCase()));
    }
    return groups.length?'lamp probe: '+groups.join(', '):'';
}

function excerpt(input) {
    if (typeof input!=='string') return '';
    const lamps=/(?:strobe: other ways to the lamps:|^lamp probe:)\s*(.*)/i.exec(input.slice(0,1536));
    if (lamps) return lampProbe(lamps[1]);
    const text=input.slice(0,1536)
        .replace(/^\s*\[?\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?\]?\s*/,'')
        .replace(/^\s*(?:\[?(?:SDK_)?(?:INFO|WARN(?:ING)?|ERR(?:OR)?|FATAL)\]?\s+)+/i,'')
        .replace(/\bNRC\s*[:=]\s*/gi,'NRC ')
        .replace(/\b(flm|fle|bdc)@[a-f0-9]{2}\s+7f\s+[a-f0-9]{2}\s+([a-f0-9]{2})\b/gi,'$1 NRC $2')
        .replace(/\b(flm|fle|bdc)@[a-f0-9]{2}\b/gi,'$1')
        .replace(/\b(?:bearer|authorization|cookie|secret|password|token|key|vin|latitude|longitude|location|user|ssid|email)\b.*/i,' ...')
        .replace(/(?:https?:\/\/|[\\/]|(?:^|\s)\S+@)\S*/gi,' ... ')
        .replace(/\bCurrentVehicleUnits::initVehicleDataProxy\b/g,'vehicle units init')
        .replace(/\bRhmiApplication::sendCachedUpdates\b/g,'RHMI sendCachedUpdates');
    const parts=text.match(/[a-z0-9_.@-]+|[:(),]|\S/gi)||[];
    const safe=[];
    for (const token of parts) {
        let v=words.get(token.toLowerCase());
        const prev=safe[safe.length-1];
        if (/^[:(),]$/.test(token)) v=token;
        if (prev==='NRC' && /^(?:0x)?[0-9a-f]{2}$/i.test(token)) v=token.slice(-2).toUpperCase();
        if (prev==='HTTP' && /^[45]\d\d$/.test(token)) v=token;
        if ((prev==='code'||prev==='after') && /^\d{1,3}$/.test(token)) v=token;
        if (!v && prev==='...') continue;
        safe.push(v||'...');
    }
    return safe.join(' ').replace(/ ([:,)])/g,'$1').replace(/\( /g,'(').slice(0,144);
}

// Reserve a recent failure for each app, then distinct diagnostics, then
// fill remaining slots with the newest context. Preserve collection order.
function retain(rows,limit) {
    if (rows.length<=limit) return rows;
    const keep=new Set(), seen=new Set();
    for (let pass=0;pass<3 && keep.size<limit;pass++) {
        for (let i=rows.length-1;i>=0 && keep.size<limit;i--) {
            const e=rows[i];
            if (pass===2) { keep.add(i); continue; }
            if (e[2]==='info' || (!pass && e[2]==='warn')) continue;
            const key=pass?[e[1],e[3],e[5]].join('|'):e[1];
            if (!seen.has(key)) { seen.add(key); keep.add(i); }
        }
    }
    return rows.filter((_,i)=>keep.has(i));
}
module.exports={excerpt,retain};
