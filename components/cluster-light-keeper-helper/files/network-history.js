'use strict';

// Passive: run on the existing keeper tick, with no network or ECU requests.
// Use the Weather file's size and modification time, never its contents.
const fs = require('fs');
const OAP = '/var/opt/public/oap/';
function snapshot(io=fs) {
    function small(file) {
        const s = io.lstatSync(file);
        if (!s.isFile() || s.size>32768 || io.realpathSync(file)!==file) throw Error('unavailable');
        return io.readFileSync(file,'utf8');
    }
    function resolver(file) {
        try {
            const lines=small(file).split(/\r?\n/).map(x=>x.replace(/#.*/,'').trim().replace(/\s+/g,' ')).filter(Boolean);
            switch(lines.join(',')) {
            case '': return 'empty';
            case 'nameserver 127.0.0.1': return 'local';
            case 'nameserver 160.48.199.226': return 'bmw';
            case 'nameserver 94.140.14.14,nameserver 94.140.15.15': return 'override';
            default: return 'other';
            }
        } catch (_) { return 'unknown'; }
    }
    const row={resolver:resolver('/etc/resolv.conf'),upstream:resolver('/var/volatile/resolv.conf'),
        cache:'unknown',written:null};
    try {
        const uid=Number(JSON.parse(small(OAP+'oap_12201/data/apps/weather.json')).userId);
        if (!Number.isInteger(uid) || uid<12203 || uid>12450) return row;
        const name=OAP+'oap_'+uid+'/data/weatherDataCache.json';
        const s=io.lstatSync(name);
        if (!s.isFile() || io.realpathSync(name)!==name) return row;
        row.cache=s.size>2?'present':'empty';
        row.written=Math.floor(s.mtime.getTime()/1000);
    } catch (_) {}
    return row;
}
function append(rows,s,now) {
    rows=Array.isArray(rows)?rows:[];
    const last=rows[rows.length-1], at=Math.floor(now/1000);
    if (last && last.at<=at && at-last.at<900 &&
        ['resolver','upstream','cache','written'].every(k=>last[k]===s[k])) return null;
    return rows.slice(-159).concat(Object.assign({at},s));
}
module.exports={snapshot,append};
