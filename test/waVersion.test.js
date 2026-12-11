const test = require('node:test');
const assert = require('node:assert');
const { resolveWaVersion } = require('../utils/waVersion');

const baileysList = async () => ({ version: [2, 3000, 111] });

test('WA_VERSION pin wins and skips every lookup', async () => {
    const r = await resolveWaVersion({
        env: { WA_VERSION: '2.3000.999' },
        fetchLatestWaWebVersion: async () => { throw new Error('must not be called'); },
        fetchLatestBaileysVersion: async () => { throw new Error('must not be called'); }
    });
    assert.deepStrictEqual(r.version, [2, 3000, 999]);
});

test('a malformed pin is ignored with a log line', async () => {
    const logs = [];
    const r = await resolveWaVersion({
        env: { WA_VERSION: 'banana' },
        fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 222], isLatest: true }),
        fetchLatestBaileysVersion: baileysList,
        log: m => logs.push(m)
    });
    assert.deepStrictEqual(r.version, [2, 3000, 222]);
    assert.strictEqual(logs.length, 1);
});

test('live WhatsApp Web version is used when the lookup succeeds', async () => {
    const r = await resolveWaVersion({
        env: {},
        fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 222], isLatest: true }),
        fetchLatestBaileysVersion: baileysList
    });
    assert.deepStrictEqual(r, { version: [2, 3000, 222], source: 'WhatsApp Web' });
});

test('falls back to the Baileys list when the live lookup reports not-latest or throws', async () => {
    const notLatest = await resolveWaVersion({
        env: {},
        fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 1], isLatest: false }),
        fetchLatestBaileysVersion: baileysList
    });
    assert.deepStrictEqual(notLatest.version, [2, 3000, 111]);

    const threw = await resolveWaVersion({
        env: {},
        fetchLatestWaWebVersion: async () => { throw new Error('offline'); },
        fetchLatestBaileysVersion: baileysList
    });
    assert.deepStrictEqual(threw.version, [2, 3000, 111]);
});

test('falls back to the Baileys list when the library lacks fetchLatestWaWebVersion', async () => {
    const r = await resolveWaVersion({ env: {}, fetchLatestWaWebVersion: undefined, fetchLatestBaileysVersion: baileysList });
    assert.strictEqual(r.source, 'Baileys list');
});
