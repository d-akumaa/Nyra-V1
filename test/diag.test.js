const test = require('node:test');
const assert = require('node:assert');
const diag = require('../utils/diag');
const { analyse } = require('../scripts/diag-log');

test('describeNode flattens a stream:error node and hides buffers', () => {
    const node = {
        tag: 'stream:error',
        attrs: { code: '500' },
        content: [{ tag: 'ack', attrs: { id: 'ABC', class: 'status' }, content: new Uint8Array(12) }]
    };
    const out = diag.describeNode(node);
    assert.strictEqual(out.tag, 'stream:error');
    assert.strictEqual(out.content[0].attrs.class, 'status');
    assert.strictEqual(out.content[0].content, '<12 bytes>');
    assert.doesNotThrow(() => JSON.stringify(out));
});

test('parseHandlers detects a missing top-level status handler', () => {
    const without = `ws.on('CB:call', a); ws.on('CB:receipt', b); ws.on('CB:ack,class:message', c);`;
    const r = diag.parseHandlers(without);
    assert.strictEqual(r.hasStatusHandler, false);
    assert.deepStrictEqual(r.handlers, ['CB:ack,class:message', 'CB:call', 'CB:receipt']);

    const withIt = without + ` ws.on("CB:status", d);`;
    assert.strictEqual(diag.parseHandlers(withIt).hasStatusHandler, true);
});

test('describeClose reports code, uptime and the error data field', () => {
    diag.markOpen();
    const err = Object.assign(new Error('Stream Errored (ack)'), {
        output: { statusCode: 500, payload: { statusCode: 500 } },
        data: { tag: 'stream:error', attrs: {}, content: [{ tag: 'ack', attrs: { class: 'status' } }] }
    });
    const line = diag.describeClose({ error: err });
    assert.match(line, /code=500/);
    assert.match(line, /afterOpen=\d+\.\d\dm/);
    assert.match(line, /"class":"status"/);
    assert.match(line, /errKeys=/);
});

test('describeClose copes with no error at all', () => {
    assert.match(diag.describeClose(undefined), /code=n\/a/);
});

test('heartbeatSuffix reflects recorded upsert types', () => {
    diag.recordUpsert('append', 3);
    diag.recordUpsert('notify', 1);
    const s = diag.heartbeatSuffix();
    assert.match(s, /append:3/);
    assert.match(s, /notify:1/);
});

test('log analyser finds drops at 50 minutes and the last inbound line', () => {
    const log = [
        '[2026-12-02 20:51:03] [INFO] 🟢 X WhatsApp bot connected successfully as +1',
        '[2026-12-02 21:00:00] [INFO] 📩 Inbound payload received (1 msg)',
        '[2026-12-02 21:41:03] [WARN] Connection lost. Code: 500 | Reason: Stream Errored (ack)',
        '[2026-12-02 21:41:06] [INFO] 🟢 X WhatsApp bot connected successfully as +1',
        '[2026-12-02 22:00:00] [WARN] Connection lost. Code: 503 | Reason: Stream Errored (unknown)'
    ].join('\n');
    const r = analyse(log);
    assert.strictEqual(r.drops.length, 2);
    assert.strictEqual(r.nearFifty.length, 1);
    assert.strictEqual(r.inboundCount, 1);
    assert.strictEqual(r.lastInbound, '2026-12-02T21:00:00.000Z');
});
