const test = require('node:test');
const assert = require('node:assert');
const { createFailedMessageAcker, receiptFor } = require('../utils/failedAck');
const { createBaileysLogger } = require('../utils/baileysLog');

const quiet = { info() {}, warn() {} };
const node = (over = {}) => ({ tag: 'message', attrs: { id: 'A57B', from: '1710@lid', type: 'text', ...over } });
const tick = () => new Promise(r => setImmediate(r));

test('receiptFor builds the receipt for DMs and groups, and rejects unusable nodes', () => {
    assert.deepStrictEqual(receiptFor(node()), { jid: '1710@lid', participant: undefined, ids: ['A57B'] });
    assert.deepStrictEqual(receiptFor(node({ from: '1203@g.us', participant: '99@lid' })), { jid: '1203@g.us', participant: '99@lid', ids: ['A57B'] });
    assert.strictEqual(receiptFor({ tag: 'status', attrs: { id: 'x', from: 'y' } }), null);
    assert.strictEqual(receiptFor(node({ id: '' })), null);
    assert.strictEqual(receiptFor(null), null);
});

test('a failed message gets one delivery receipt, once', async () => {
    const calls = [];
    const sock = { sendReceipt: async (...a) => { calls.push(a); } };
    const hook = createFailedMessageAcker({ getSock: () => sock, logger: quiet, env: {} });
    assert.strictEqual(hook({ error: new Error('x'), node: node() }, 'error in handling message'), true);
    assert.strictEqual(hook({ error: new Error('x'), node: node() }, 'error in handling message'), false);
    await tick();
    assert.deepStrictEqual(calls, [['1710@lid', undefined, ['A57B'], undefined]]);
});

test('other errors, a missing socket, or ACK_FAILED_MESSAGES=0 do nothing', async () => {
    let n = 0;
    const sock = { sendReceipt: async () => { n++; } };
    assert.strictEqual(createFailedMessageAcker({ getSock: () => sock, logger: quiet, env: {} })({ node: node() }, 'something else'), false);
    assert.strictEqual(createFailedMessageAcker({ getSock: () => null, logger: quiet, env: {} })({ node: node() }, 'error in handling message'), false);
    assert.strictEqual(createFailedMessageAcker({ getSock: () => sock, logger: quiet, env: { ACK_FAILED_MESSAGES: '0' } })({ node: node() }, 'error in handling message'), false);
    await tick();
    assert.strictEqual(n, 0);
});

test('a failing sendReceipt is logged, not thrown', async () => {
    const warns = [];
    const hook = createFailedMessageAcker({ getSock: () => ({ sendReceipt: async () => { throw new Error('closed'); } }), logger: { info() {}, warn: m => warns.push(m) }, env: {} });
    hook({ node: node({ id: 'B1' }) }, 'error in handling message');
    await tick(); await tick();
    assert.match(warns[0], /could not receipt failed message B1: closed/);
});

test('the Baileys logger calls the hook for errors even when the same line is deduplicated', () => {
    const seen = [];
    const l = createBaileysLogger({ log() {}, onError: (o, t) => seen.push(t) });
    l.error({ node: node() }, 'error in handling message');
    l.error({ node: node() }, 'error in handling message');
    l.info('nope');
    assert.strictEqual(seen.length, 2);
});

test('a message that cannot be decrypted gets a NACK ack (once), after a short delay', async () => {
    const calls = [];
    const sock = { sendMessageAck: async (...a) => { calls.push(a); } };
    const hook = createFailedMessageAcker({ getSock: () => sock, logger: quiet, env: {}, delayMs: 5 });
    const key = { remoteJid: '1203@g.us', participant: '99@lid', id: 'AC52', fromMe: false };
    assert.strictEqual(hook({ key, err: new Error('No session found') }, 'failed to decrypt message'), true);
    assert.strictEqual(hook({ key, err: new Error('No session found') }, 'failed to decrypt message'), false);
    assert.strictEqual(calls.length, 0);                    // not yet: Baileys' retry receipt goes first
    await new Promise(r => setTimeout(r, 30));
    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0][0], { tag: 'message', attrs: { id: 'AC52', from: '1203@g.us', participant: '99@lid' }, content: [] });
    assert.strictEqual(calls[0][1], 487);
});

test('decrypt failures of our own messages, without a key, or switched off do nothing', async () => {
    let n = 0;
    const sock = { sendMessageAck: async () => { n++; } };
    const on = createFailedMessageAcker({ getSock: () => sock, logger: quiet, env: {}, delayMs: 1 });
    assert.strictEqual(on({ key: { remoteJid: 'a', id: 'x', fromMe: true } }, 'failed to decrypt message'), false);
    assert.strictEqual(on({}, 'failed to decrypt message'), false);
    const off = createFailedMessageAcker({ getSock: () => sock, logger: quiet, env: { ACK_FAILED_MESSAGES: '0' }, delayMs: 1 });
    assert.strictEqual(off({ key: { remoteJid: 'a', id: 'y' } }, 'failed to decrypt message'), false);
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(n, 0);
});

test('the [ACK] log lines are summed up instead of one per message', async () => {
    const info = [];
    const sock = { sendMessageAck: async () => {} };
    const hook = createFailedMessageAcker({ getSock: () => sock, logger: { info: m => info.push(m), warn() {} }, delayMs: 0, env: {} });
    for (let i = 0; i < 25; i++) hook({ key: { id: 'M' + i, remoteJid: 'g@g.us', participant: 'p@lid' } }, 'failed to decrypt message');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(info.length, 0);                                    // still inside the 10 s window: nothing spammed
});
