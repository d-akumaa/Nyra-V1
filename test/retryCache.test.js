const test = require('node:test');
const assert = require('node:assert');
const { createRetryCounterCache, phoneResendEnabled } = require('../utils/retryCache');
const { createBaileysLogger } = require('../utils/baileysLog');

// Baileys' sendRetryRequest: count = cache.get(key) || 0; count += 1; cache.set(key, count); if (count === 1) askPhone()
const attempt = (cache, key) => {
    let n = cache.get(key) || 0;
    n += 1;
    cache.set(key, n);
    return n;
};

test('first attempt is counted as 2, so Baileys skips the phone-resend step (count === 1)', () => {
    const c = createRetryCounterCache();
    assert.strictEqual(attempt(c, 'id1:'), 2);
    assert.strictEqual(attempt(c, 'id1:'), 3);
    assert.strictEqual(attempt(c, 'id2:'), 2);
});

test('counts survive "reconnects" because one cache is shared, and expire after an hour', () => {
    let t = 1000;
    const c = createRetryCounterCache({ now: () => t });
    attempt(c, 'a');
    t += 30 * 60 * 1000;
    assert.strictEqual(attempt(c, 'a'), 3);
    t += 61 * 60 * 1000;
    assert.strictEqual(c.get('a'), 1);             // expired: back to the floor
});

test('del and flushAll work; get never goes below the floor', () => {
    const c = createRetryCounterCache();
    c.set('k', 4);
    assert.strictEqual(c.get('k'), 4);
    c.del('k');
    assert.strictEqual(c.get('k'), 1);
    c.set('x', 3); c.flushAll();
    assert.strictEqual(c.size(), 0);
});

test('BAILEYS_PHONE_RESEND=1 opts back into Baileys\' own behaviour', () => {
    assert.strictEqual(phoneResendEnabled({}), false);
    assert.strictEqual(phoneResendEnabled({ BAILEYS_PHONE_RESEND: '1' }), true);
});

test('Baileys logger prints errors as one short line and ignores lower levels', () => {
    const out = [];
    const l = createBaileysLogger({ log: m => out.push(m) });
    l.info({ a: 1 }, 'noise');
    l.debug('noise');
    l.error({ key: { remoteJid: '1203@g.us', participant: '2349123@lid', id: 'ABC' }, err: new Error('Bad MAC') }, 'failed to decrypt message');
    assert.strictEqual(out.length, 1);
    assert.match(out[0], /^\[baileys\] error: failed to decrypt message \| Bad MAC \| from=1203 by=2349123 id=ABC$/);
    assert.strictEqual(typeof l.child({}).error, 'function');
});

test('identical lines within a minute are collapsed, and the count is reported later', () => {
    let t = 0;
    const out = [];
    const l = createBaileysLogger({ log: m => out.push(m), now: () => t });
    for (let i = 0; i < 5; i++) l.error('boom');
    assert.strictEqual(out.length, 1);
    t = 61000;
    l.error('boom');
    assert.strictEqual(out.length, 2);
    assert.match(out[1], /\+4 (identical|similar)/);
});

test('a backlog from one sender is one line plus a count, even though every message id differs', () => {
    const out = [];
    let t = 0;
    const lg = createBaileysLogger({ log: m => out.push(m), now: () => t });
    for (let i = 0; i < 170; i++) lg.error({ err: new Error('No session found to decrypt message'), key: { remoteJid: 'g@g.us', participant: 'p@lid', id: 'ID' + i } }, 'failed to decrypt message');
    assert.equal(out.length, 1);
    assert.match(out[0], /id=ID0/);
    lg.error({ err: new Error('No session found to decrypt message'), key: { remoteJid: 'other@g.us', participant: 'p@lid', id: 'X' } }, 'failed to decrypt message');
    assert.equal(out.length, 2);                                     // another chat is its own line
    t = 61000;
    lg.error({ err: new Error('No session found to decrypt message'), key: { remoteJid: 'g@g.us', participant: 'p@lid', id: 'ID999' } }, 'failed to decrypt message');
    assert.match(out.at(-1), /\+169 similar/);
});
