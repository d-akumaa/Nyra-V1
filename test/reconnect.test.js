const test = require('node:test');
const assert = require('node:assert');
const { createReconnector } = require('../utils/reconnect');

function quietLogger() {
    const lines = [];
    const push = (lvl) => (...a) => lines.push(`${lvl}: ${a.join(' ')}`);
    return { lines, info: push('info'), warn: push('warn'), error: push('error') };
}

// A fake timer so tests do not wait: collects callbacks and runs them on demand.
function fakeTimers() {
    const queue = [];
    return {
        setTimer: (fn, ms) => { queue.push({ fn, ms }); },
        queue,
        fireNext() { const t = queue.shift(); t.fn(); return t.ms; }
    };
}

const tick = () => new Promise(r => setImmediate(r));

test('a failed boot schedules a retry (the old code dropped it)', async () => {
    const timers = fakeTimers();
    const log = quietLogger();
    let calls = 0;
    const rc = createReconnector({
        logger: log,
        setTimer: timers.setTimer,
        connect: async () => { calls++; throw new Error('creds are corrupt'); }
    });

    await rc.run();

    assert.strictEqual(calls, 1);
    assert.strictEqual(timers.queue.length, 1, 'a retry must be queued after a failed attempt');
    assert.strictEqual(rc.connecting, false);
    assert.strictEqual(rc.pending, true);
    assert.ok(!log.lines.some(l => /ignoring duplicate/.test(l)), 'must not be swallowed as a duplicate');
});

test('the retry actually runs connect again, and keeps backing off while it keeps failing', async () => {
    const timers = fakeTimers();
    let calls = 0;
    const rc = createReconnector({
        logger: quietLogger(),
        setTimer: timers.setTimer,
        connect: async () => { calls++; throw new Error('still broken'); }
    });

    await rc.run();                          // attempt 1 fails -> retry queued (2s)
    assert.strictEqual(timers.fireNext(), 2000);
    await tick();                            // attempt 2 fails -> retry queued (4s)
    assert.strictEqual(calls, 2);
    assert.strictEqual(timers.fireNext(), 4000);
    await tick();
    assert.strictEqual(calls, 3);
    assert.strictEqual(timers.queue.length, 1, 'it keeps retrying, never gives up silently');
});

test('backoff is capped at maxDelayMs', async () => {
    const timers = fakeTimers();
    const rc = createReconnector({
        logger: quietLogger(),
        setTimer: timers.setTimer,
        maxDelayMs: 60000,
        connect: async () => { throw new Error('x'); }
    });
    await rc.run();
    let last = 0;
    for (let i = 0; i < 10; i++) { last = timers.fireNext(); await tick(); }
    assert.strictEqual(last, 60000);
});

test('a success stops the retries, and resetAttempts restarts the backoff', async () => {
    const timers = fakeTimers();
    let fail = true;
    const rc = createReconnector({
        logger: quietLogger(),
        setTimer: timers.setTimer,
        connect: async () => { if (fail) throw new Error('down'); return 'sock'; }
    });
    await rc.run();
    fail = false;
    timers.fireNext();
    await tick();
    assert.strictEqual(timers.queue.length, 0);
    assert.strictEqual(rc.attempts, 1);
    rc.resetAttempts();
    assert.strictEqual(rc.attempts, 0);
});

test('run() returns the connect result', async () => {
    const rc = createReconnector({ logger: quietLogger(), connect: async () => 'the-socket' });
    assert.strictEqual(await rc.run(), 'the-socket');
});

test('a close event during an in-flight connect is ignored (no double socket)', async () => {
    const timers = fakeTimers();
    let release;
    const rc = createReconnector({
        logger: quietLogger(),
        setTimer: timers.setTimer,
        connect: () => new Promise(r => { release = r; })
    });
    const p = rc.run();
    assert.strictEqual(rc.connecting, true);
    assert.strictEqual(rc.schedule(), false);
    assert.strictEqual(timers.queue.length, 0);
    release('ok');
    await p;
});

test('a second run() while one is in flight is ignored', async () => {
    let calls = 0;
    let release;
    const rc = createReconnector({
        logger: quietLogger(),
        connect: () => { calls++; return new Promise(r => { release = r; }); }
    });
    const p = rc.run();
    assert.strictEqual(await rc.run(), undefined);
    release('ok');
    await p;
    assert.strictEqual(calls, 1);
});

test('two close events in a row queue only one retry', async () => {
    const timers = fakeTimers();
    const rc = createReconnector({ logger: quietLogger(), setTimer: timers.setTimer, connect: async () => 'x' });
    assert.strictEqual(rc.schedule(), true);
    assert.strictEqual(rc.schedule(), false);
    assert.strictEqual(timers.queue.length, 1);
});
