const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { buildStatusAck, attachStatusAck, isEnabled } = require('../utils/statusAck');

const quiet = { info() {}, warn() {}, error() {} };

// Real shapes copied from a live <status> stanza the bot received.
const statusNode = {
    tag: 'status',
    attrs: {
        from: 'status@broadcast', type: 'media', id: 'A522E941BC3851D9CF61DB9364653DA0',
        participant: '43989222822045@lid', offline: '8', t: '1796239396'
    },
    content: []
};
const reactionNode = {
    tag: 'status',
    attrs: { from: '120363433760826258@g.us', type: 'reaction', id: 'AC023D2AF8C5DAD4CF726D04C697DDB9', participant: '170669853692083@lid' },
    content: []
};

function fakeSock(sendNode) {
    const ws = new EventEmitter();
    return { ws, sendNode, sent: [] };
}
const tick = () => new Promise(r => setImmediate(r));

test('buildStatusAck mirrors how Baileys acks other stanzas', () => {
    assert.deepStrictEqual(buildStatusAck(statusNode), {
        tag: 'ack',
        attrs: {
            id: 'A522E941BC3851D9CF61DB9364653DA0',
            to: 'status@broadcast',
            class: 'status',
            participant: '43989222822045@lid',
            type: 'media'
        }
    });
});

test('buildStatusAck addresses group reactions back to the group and never sets an error', () => {
    const ack = buildStatusAck(reactionNode);
    assert.strictEqual(ack.attrs.to, '120363433760826258@g.us');
    assert.strictEqual(ack.attrs.type, 'reaction');
    assert.ok(!('error' in ack.attrs));
});

test('buildStatusAck copies recipient and omits absent optional fields', () => {
    const ack = buildStatusAck({ tag: 'status', attrs: { id: 'X', from: 'a@s.whatsapp.net', recipient: 'b@s.whatsapp.net' } });
    assert.deepStrictEqual(ack.attrs, { id: 'X', to: 'a@s.whatsapp.net', class: 'status', recipient: 'b@s.whatsapp.net' });
});

test('buildStatusAck returns null without id or from', () => {
    assert.strictEqual(buildStatusAck({ tag: 'status', attrs: { from: 'a' } }), null);
    assert.strictEqual(buildStatusAck({ tag: 'status', attrs: { id: 'a' } }), null);
    assert.strictEqual(buildStatusAck(undefined), null);
});

test('attachStatusAck sends one ack per CB:status stanza', async () => {
    const sent = [];
    const sock = fakeSock(async (n) => { sent.push(n); });
    const stats = attachStatusAck(sock, quiet, {});
    sock.ws.emit('CB:status', statusNode);
    sock.ws.emit('CB:status', reactionNode);
    await tick();
    assert.strictEqual(sent.length, 2);
    assert.strictEqual(sent[0].tag, 'ack');
    assert.strictEqual(sent[0].attrs.class, 'status');
    assert.strictEqual(stats.acked, 2);
    assert.strictEqual(stats.failed, 0);
});

test('a failing sendNode is counted and never throws', async () => {
    const sock = fakeSock(async () => { throw new Error('socket closed'); });
    const stats = attachStatusAck(sock, quiet, {});
    assert.doesNotThrow(() => sock.ws.emit('CB:status', statusNode));
    await tick();
    assert.strictEqual(stats.failed, 1);
    assert.strictEqual(stats.acked, 0);
});

test('ACK_STATUS_STANZAS=0 turns it off', async () => {
    const sent = [];
    const sock = fakeSock(async (n) => { sent.push(n); });
    assert.strictEqual(attachStatusAck(sock, quiet, { ACK_STATUS_STANZAS: '0' }), null);
    sock.ws.emit('CB:status', statusNode);
    await tick();
    assert.strictEqual(sent.length, 0);
    assert.strictEqual(isEnabled({}), true);
    assert.strictEqual(isEnabled({ ACK_STATUS_STANZAS: 'off' }), false);
});

test('attach is skipped safely when the socket lacks sendNode or ws.on', () => {
    assert.strictEqual(attachStatusAck({ ws: new EventEmitter() }, quiet, {}), null);
    assert.strictEqual(attachStatusAck({ sendNode() {} }, quiet, {}), null);
    assert.strictEqual(attachStatusAck(undefined, quiet, {}), null);
});
