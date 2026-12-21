'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Exercise the actual shared decoder from the helper package, not a mock of
// the D83 flag interpretation or a second set of production rules.
const source = path.resolve(__dirname, '../components/cluster-light-keeper-helper');
const manifest = require(path.join(source, 'component.json'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-regen-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
for (const name of ['regen-watch.js', 'catalog.js', 'dpf.js', 'kit/sgbd.js']) {
    const entry = manifest.files.find((f) => f.path === name);
    assert(entry, 'Missing helper file: ' + name);
    const dst = path.join(root, name);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(source, entry.from || 'files/' + name), dst);
}
const { create } = require(path.join(root, 'regen-watch'));
const reply = (did, raw) => Array.from(Buffer.from('62' + did + raw, 'hex'));

function setup() {
    const diag = new EventEmitter();
    const values = { F150: '0F2670', '44BB': '00', '467E': '00000000', '44B8': '015B' };
    const calls = [];
    let now = 100000;
    const watch = create({ clock: () => now });
    const sample = async (ms, update) => {
        now += ms;
        Object.assign(values, update);
        await watch.tick(diag, () => diag.live);
        return watch.current();
    };
    diag.live = true;
    diag.physical = async (ecu, sid, bytes, ms, accept, options) => {
        assert.strictEqual(ecu, 0x12);
        assert.strictEqual(sid, 0x22);
        assert.strictEqual(options.maxRetries, 0);
        assert(options.hardTimeoutMs <= 1000);
        assert(!accept([0x62, 0x12, 0x34, 0]));
        const did = Buffer.from(bytes).toString('hex').toUpperCase();
        assert(Object.prototype.hasOwnProperty.call(values, did));
        calls.push(did);
        const value = values[did];
        if (typeof value === 'function') return value();
        if (value === 'NRC') return [0x7f, 0x22, 0x31];
        if (value === null) return null;
        const uds = reply(did, value);
        diag.emit('frame', { ecu, uds });
        return uds;
    };
    return { diag, watch, calls, sample, advance: (ms) => { now += ms; } };
}


async function main() {
    {
        const { sample, watch, calls } = setup();
        assert.deepStrictEqual(await sample(0), { active: false, requested: false, notice: null });
        assert.deepStrictEqual(calls, ['F150', '44BB', '467E']);
        assert.strictEqual((await sample(5000, { '44BB': '04' })).notice, 'requested');
        assert.deepStrictEqual(await sample(5000, { '44BB': '05', '467E': '80000002' }),
            { active: true, requested: true, notice: 'active' });
        await sample(5000);
        assert.strictEqual((await sample(1000)).notice, null);
        assert(watch.current().active);
        // Temporary loss of active, still requested. No completion or new banners.
        assert.deepStrictEqual(await sample(4000, { '467E': '00000000', '44BB': '06' }),
            { active: false, requested: true, notice: null });
        assert.deepStrictEqual(await sample(5000, { '467E': '00000002' }),
            { active: true, requested: true, notice: null });
        assert.strictEqual((await sample(5000, { '44BB': '00', '467E': '00000001' })).notice, null);
        assert.strictEqual((await sample(5000, { '44B8': '015C' })).notice, 'complete');
        await sample(5000);
        assert.strictEqual((await sample(5000)).notice, null);
        for (let i = 0; i < 17; i++) await sample(5000);
        assert.strictEqual((await sample(5000, { '44BB': '06' })).notice, 'requested');
        assert.strictEqual(calls.filter(d => d === 'F150').length, 1);
    }
    {
        const { sample, watch, calls, diag, advance } = setup();
        diag.live = false;
        assert.strictEqual(await sample(0), null);
        assert.strictEqual(calls.length, 0);
        diag.live = true;
        await sample(0);
        advance(4500);
        const emit = (ecu, did, value) => diag.emit('frame', { ecu, uds: reply(did, value) });
        emit(0x12, '44BB', '05');
        emit(0x12, '467E', '00000002');
        emit(0x12, '44B8', '015B');
        emit(0x13, '467E', '00000000');
        assert.strictEqual((await sample(500)).notice, 'active');
        assert.strictEqual(calls.length, 3, 'reuse matching recent DDE records');
        assert.strictEqual(watch.current(true), null);
        assert.deepStrictEqual(watch.current(), { active: true, requested: true, notice: null });
        advance(12000);
        assert.strictEqual(watch.current(), null);
        assert.strictEqual((await sample(0, { '467E': '00000002' })).notice, null);
        watch.stop();
        assert.strictEqual(watch.current(), null);
        assert.strictEqual(diag.listenerCount('frame'), 0);
        assert.strictEqual((await sample(5000)).notice, null, 'brief dropout must not replay');
        emit(0x12, '467E', 'FFFFFFFF');
        assert.strictEqual(watch.current(), null, 'a newer invalid mode supersedes the last good one');
        assert.deepStrictEqual(await sample(120000, { '467E': '00000000', '44B8': '015C' }),
            { active: false, requested: false, notice: null }, 'never carry completion across a long interruption');
    }
    for (const bad of [null, 'NRC', 'FFFFFFFF', '0002', () => { throw Error('timeout'); }]) {
        const { sample, calls } = setup();
        await sample(0, { '467E': '00000002' });
        assert.strictEqual(await sample(5000, { '467E': bad }), null);
        const attempts = calls.length;
        assert.strictEqual(await sample(25000), null);
        assert.strictEqual(calls.length, attempts);
        assert.strictEqual((await sample(5000, { '467E': '00000002' })).notice, null);
    }
    for (const count of ['015B', '015A', '015D', 'FFFF', 'NRC']) {
        const { sample } = setup();
        assert.strictEqual((await sample(0, { '467E': '00000002' })).notice, 'active');
        assert.strictEqual((await sample(5000, { '467E': '00000000', '44B8': count })).notice, null);
    }
    {
        const { sample } = setup();
        assert.strictEqual((await sample(0, { '467E': '00000002', '44B8': 'FFFF' })).notice, 'active');
        assert.strictEqual((await sample(5000, { '467E': '00000000', '44B8': '0000' })).notice, null);
        assert.strictEqual(await sample(5000, { '44BB': 'FF' }), null);
    }
    {
        const { sample, calls } = setup();
        assert.strictEqual(await sample(0, { F150: 'AABBCC' }), null);
        assert.strictEqual(await sample(60000), null);
        assert.deepStrictEqual(calls, ['F150']);
    }
    {
        const { sample, watch, calls, diag } = setup();
        let finish;
        const pending = sample(0, { F150: () => new Promise(resolve => { finish = resolve; }) });
        await sample(100);
        assert.deepStrictEqual(calls, ['F150']);
        diag.live = false;
        watch.stop();
        finish(reply('F150', '0F2670'));
        await pending;
        assert.deepStrictEqual(calls, ['F150'], 'no further requests after stop');
        assert.strictEqual(watch.current(), null);
    }
    console.log('Keeper DPF watch: live D83 flags, confirmation, priority, passive reuse and cancellation OK');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
