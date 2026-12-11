const test = require('node:test');
const assert = require('node:assert');
const { scheduleDelete, delaySecondsFromEnv, humanDelay, DEFAULT_SECONDS } = require('../utils/autoDelete');

function fakeSock() {
    const sent = [];
    return { sent, sendMessage: async (jid, content) => { sent.push({ jid, content }); } };
}
function fakeTimers() {
    const q = [];
    return { q, setTimer: (fn, ms) => { q.push({ fn, ms }); return { unref() {} }; } };
}
const key = { id: 'ABC123', remoteJid: '123@g.us', fromMe: true };

test('default is 2 minutes', () => {
    assert.strictEqual(DEFAULT_SECONDS, 120);
    assert.strictEqual(delaySecondsFromEnv({}), 120);
    assert.strictEqual(delaySecondsFromEnv({ SP_AUTO_DELETE_SECONDS: '' }), 120);
});

test('env can change or disable it; junk falls back to the default', () => {
    assert.strictEqual(delaySecondsFromEnv({ SP_AUTO_DELETE_SECONDS: '300' }), 300);
    assert.strictEqual(delaySecondsFromEnv({ SP_AUTO_DELETE_SECONDS: '0' }), 0);
    assert.strictEqual(delaySecondsFromEnv({ SP_AUTO_DELETE_SECONDS: 'off' }), 0);
    assert.strictEqual(delaySecondsFromEnv({ SP_AUTO_DELETE_SECONDS: 'abc' }), 120);
    assert.strictEqual(delaySecondsFromEnv({ SP_AUTO_DELETE_SECONDS: '-5' }), 120);
});

test('humanDelay wording', () => {
    assert.strictEqual(humanDelay(120), '2 minutes');
    assert.strictEqual(humanDelay(60), '1 minute');
    assert.strictEqual(humanDelay(90), '90 seconds');
});

test('schedules one timer for 120s and deletes the message for everyone when it fires', async () => {
    const sock = fakeSock();
    const t = fakeTimers();
    assert.strictEqual(scheduleDelete({ sock, chat: '123@g.us', key, seconds: 120, setTimer: t.setTimer }), true);
    assert.strictEqual(t.q.length, 1);
    assert.strictEqual(t.q[0].ms, 120000);
    assert.strictEqual(sock.sent.length, 0, 'nothing is deleted before the timer fires');
    await t.q[0].fn();
    assert.strictEqual(sock.sent.length, 1);
    assert.strictEqual(sock.sent[0].jid, '123@g.us');
    assert.deepStrictEqual(sock.sent[0].content, { delete: { id: 'ABC123', remoteJid: '123@g.us', fromMe: true } });
});

test('disabled (0 seconds) or no key: nothing scheduled', () => {
    const sock = fakeSock();
    const t = fakeTimers();
    assert.strictEqual(scheduleDelete({ sock, chat: 'x', key, seconds: 0, setTimer: t.setTimer }), false);
    assert.strictEqual(scheduleDelete({ sock, chat: 'x', key: undefined, seconds: 120, setTimer: t.setTimer }), false);
    assert.strictEqual(scheduleDelete({ sock, chat: 'x', key: {}, seconds: 120, setTimer: t.setTimer }), false);
    assert.strictEqual(t.q.length, 0);
});

test('a failed delete is swallowed and logged, never thrown', async () => {
    const warns = [];
    const sock = { sendMessage: async () => { throw new Error('boom'); } };
    const t = fakeTimers();
    scheduleDelete({ sock, chat: 'x', key, seconds: 5, setTimer: t.setTimer, log: { warn: (m) => warns.push(m) } });
    await t.q[0].fn();
    assert.strictEqual(warns.length, 1);
    assert.match(warns[0], /boom/);
});

test('the real timer is unref-ed so it cannot keep the process alive', () => {
    const sock = fakeSock();
    let unrefCalled = false;
    scheduleDelete({ sock, chat: 'x', key, seconds: 1, setTimer: () => ({ unref() { unrefCalled = true; } }) });
    assert.strictEqual(unrefCalled, true);
});
