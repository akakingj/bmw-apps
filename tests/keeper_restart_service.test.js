'use strict';

// Exercise the shipped per-connection service, not a process or a vehicle.
// Only the two guard operations, socket descriptors and clock are simulated.
const assert = require('assert');
const fs = require('fs');
const {EventEmitter} = require('events');
const vm = require('vm');
const source = fs.readFileSync(require.resolve('../components/cluster-light-keeper-helper/files/restart-service'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function connection(options = {}) {
    const stdin = new EventEmitter(), timers = new Map(), replies = [], calls = [];
    const ticket = Object.freeze({id:1});
    let now = 1760000000000, monotonic = 100000, encoding, exited = false, finish;
    stdin.setEncoding = codec => { encoding = codec; };
    const guard = {
        prepare() {
            if (options.checkError) throw Error('simulation');
            return options.refusal || ticket;
        },
        async restart(value, active) {
            calls.push({value, active});
            if (options.hold) await new Promise(resolve => { finish = resolve; });
            if (options.restartError) throw Error('simulation');
            return options.outcome || 'LOADED';
        }
    };
    const files = {
        writeSync(fd, line) {
            assert.strictEqual(fd, 1);
            if (options.lost) throw Error('broken pipe');
            if (options.short) return line.length - 1;
            replies.push(String(line));
            return line.length;
        }
    };
    const proc = {
        stdin, getuid:()=>options.uid || 0, platform:'linux',
        hrtime(start=[0,0]) {
            const ms = monotonic - start[0]*1000 - start[1]/1e6;
            return [Math.floor(ms/1000), (ms-Math.floor(ms/1000)*1000)*1e6];
        },
        exit() { exited = true; timers.clear(); }
    };
    const sandbox = {
        process:proc, Date:class extends Date { static now() { return now; } },
        setTimeout(fn, ms) { timers.set(fn, monotonic+ms); return fn; },
        clearTimeout(fn) { timers.delete(fn); },
        require(name) {
            if (name==='fs') return files;
            if (name==='./restart-guard') return guard;
            throw Error('Unexpected dependency: '+name);
        }
    };
    vm.runInNewContext(source, sandbox, {filename:'restart-service.js'});
    return {
        replies, calls,
        send(chunk) {
            if (exited) return;
            const bytes = Buffer.from(chunk);
            stdin.emit('data', encoding ? bytes.toString(encoding) : bytes);
        },
        close(event='end') { if (!exited) stdin.emit(event); },
        advance(ms, run=true, wallDelta=ms) {
            now += wallDelta;
            monotonic += ms;
            if (run) for (const [fn, at] of [...timers]) {
                if (monotonic >= at && timers.delete(fn)) fn();
            }
        },
        complete() { if (finish) finish(); },
        verify() {
            assert(exited, 'per-connection helper must exit');
            assert(calls.every(c => c.value === ticket), 'only use the original guard ticket');
            for (const line of replies) assert(/^(READY|LOADED|RUNNING|GUARD|OFF|PATCH|COOLDOWN|BUSY|STOPPED|FAILED)\n$/.test(line));
        }
    };
}

async function check(c) {
    c.send('CHECK\n');
    await flush();
    assert.deepStrictEqual(c.replies, ['READY\n']);
    assert.strictEqual(c.calls.length, 0);
}

(async () => {
    const refusals = ['OFF','GUARD','PATCH','BUSY','COOLDOWN','FAILED'];
    for (const result of ['LOADED','RUNNING','STOPPED',...refusals]) {
        const c = connection({outcome:result});
        c.send('CH');
        c.send('ECK\n');
        await flush();
        assert.deepStrictEqual(c.replies, ['READY\n']);
        c.advance(4750);
        c.send('RE');
        c.send('START\n');
        await flush();
        assert.strictEqual(c.calls.length, 1);
        assert.deepStrictEqual(c.replies,['READY\n',result+'\n']);
        c.verify();
    }
    for (const options of [...refusals.map(refusal=>({refusal})), {refusal:'READY'}, {refusal:'LOADED'},
        {refusal:'OFF\nREADY'}, {checkError:true}, {lost:true}, {short:true}, {uid:12223}]) {
        const c = connection(options);
        c.send('CHECK\n');
        await flush();
        c.send('RESTART\n');
        await flush();
        assert.strictEqual(c.calls.length, 0, JSON.stringify(options));
        assert(!c.replies.some(r=>/READY|LOADED|RUNNING/.test(r)), JSON.stringify(options));
        if (refusals.includes(options.refusal)) assert.deepStrictEqual(c.replies, [options.refusal+'\n']);
        c.verify();
    }
    for (const first of ['RESTART\n', 'CHECK\nRESTART\n', 'CHECK\nR', ' CHECK\n', 'CHECK\r\n',
        'CHECK robertn_waze_cluster\n', 'CHECK\u0000\n', 'X'.repeat(4096)+'\n', Buffer.from([195,72,69,67,75,10])]) {
        const c = connection();
        c.send(first);
        await flush();
        c.send('RESTART\n');
        await flush();
        assert(!c.replies.includes('READY\n'));
        assert.strictEqual(c.calls.length, 0);
        c.verify();
    }
    for (const second of ['CHECK\n', 'RESTART all\n', 'RESTART\nRESTART\n', 'RESTART\nX', 'restart\n', '\n']) {
        const c = connection();
        await check(c);
        c.send(second);
        await flush();
        assert.strictEqual(c.calls.length, 0);
        c.verify();
    }
    for (const event of ['end','close','error','timeout','late','backward','forward']) {
        const c = connection();
        await check(c);
        if (event==='timeout') c.advance(5001);
        else if (event==='late') c.advance(5001, false); // delayed event loop
        else if (event==='backward') c.advance(5001, false, -1);
        else if (event==='forward') c.advance(300, false, 5001);
        else c.close(event);
        c.send('RESTART\n');
        await flush();
        assert.strictEqual(c.calls.length, 0, event);
        c.verify();
    }
    const stalled = connection();
    stalled.send('CHE');
    stalled.advance(12000);
    stalled.send('CK\n');
    await flush();
    assert(!stalled.replies.includes('READY\n'));
    stalled.verify();
    for (const options of [{restartError:true}, {outcome:'BOGUS'}, {outcome:'READY'}, {outcome:'LOADED\nX'}]) {
        const c = connection(options);
        await check(c);
        c.send('RESTART\n');
        await flush();
        assert.strictEqual(c.calls.length, 1);
        assert.deepStrictEqual(c.replies, ['READY\n','FAILED\n']);
        c.verify();
    }
    for (const event of ['repeat','end','timeout']) {
        const pending = connection({hold:true});
        await check(pending);
        pending.send('RESTART\n');
        await flush();
        assert.strictEqual(pending.calls.length, 1);
        assert(pending.calls[0].active());
        if (event === 'repeat') pending.send('RESTART\n');
        else if (event === 'timeout') pending.advance(15001);
        else pending.close();
        assert(!pending.calls[0].active(), 'lost authorization: '+event);
        pending.complete();
        await flush();
        assert.strictEqual(pending.calls.length, 1);
        assert(!pending.replies.includes('LOADED\n'));
        pending.verify();
    }
    console.log('Restart service: two-step handoff, fixed ticket, timeouts, framing, disconnect and one-shot dispatch passed.');
})().catch(err=>{console.error(err); process.exitCode = 1;});
