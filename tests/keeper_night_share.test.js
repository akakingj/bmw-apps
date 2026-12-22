'use strict';
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const path = require('path');
const share = require('../components/cluster-light-keeper-helper/files/night-share');
const cards = require('../components/cluster-light-keeper-helper/files/cluster-cards');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'night-slot-'));
const file = path.join(dir,'signal');
let now = 1800000000000;
const reader = (enabled) => cards.create({
    clock:()=>now,settings:()=>({enabled}),readNight:t=>share.active(t,file)
});
const host = reader(true);
try {
    assert(!share.publish(true,now,file),'an uninstalled helper cannot create the file');
    fs.writeFileSync(file,'');
    assert(!host.night());
    assert(share.publish(true,now,file));
    now += 200;
    assert(host.night());
    assert(!reader(false).night());
    assert(share.publish(false,now,file));
    now += 200;
    assert(!host.night());
    assert(share.publish(true,now,file));
    now += 400;
    assert(host.night());
    now += 1500;
    assert(!host.night(),'a stopped foreground app must not persist');
    assert(share.publish(true,now,file));
    now -= 500;
    assert(!host.night(),'future heartbeat');
    fs.writeFileSync(file,'N:'+now+':'+(now-1)+'  ');
    assert(!share.active(now,file),'torn write');
    fs.truncateSync(file,4);
    assert(!share.active(now,file),'short read');
    console.log('Night Panel signal: foreground, opt-out, wake, timeout, rollback and corrupt reads passed');
} finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
}
