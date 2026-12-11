const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { buildStatusAck, attachStatusAck, isEnabled, isRelayable, asMessageNode, isRelayEnabled } = require('../utils/statusAck');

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

// Real shape: a group message wrapped in <status> (pkmsg + skmsg enc children), from the owner's logs.
const groupTextNode = {
    tag: 'status',
    attrs: { from: '120363035429257194@g.us', type: 'text', id: 'A556901842D64956AF5B92943A05C6DA', participant: '43989222822045@lid', t: '1796928474' },
    content: [{ tag: 'enc', attrs: { type: 'pkmsg', v: '2' }, content: Buffer.from('x') }, { tag: 'enc', attrs: { type: 'skmsg', v: '2' }, content: Buffer.from('y') }]
};

test('isRelayable: group stanzas with encrypted content only', () => {
    assert.strictEqual(isRelayable(groupTextNode), true);
    assert.strictEqual(isRelayable(reactionNode), false, 'no enc children, nothing to decrypt');
    assert.strictEqual(isRelayable({ ...groupTextNode, attrs: { ...groupTextNode.attrs, from: 'status@broadcast' } }), false, 'contact statuses are not relayed');
    assert.strictEqual(isRelayable({ ...groupTextNode, attrs: { ...groupTextNode.attrs, from: '1203@newsletter' } }), false);
    assert.strictEqual(isRelayable(undefined), false);
});

test('asMessageNode only changes the tag', () => {
    const m = asMessageNode(groupTextNode);
    assert.strictEqual(m.tag, 'message');
    assert.strictEqual(groupTextNode.tag, 'status', 'the original is untouched');
    assert.deepStrictEqual(m.attrs, groupTextNode.attrs);
    assert.strictEqual(m.content, groupTextNode.content);
});

test('a group <status> stanza is handed to the CB:message handler (and still acked)', async () => {
    const sent = [], got = [];
    const sock = fakeSock(async (n) => { sent.push(n); });
    sock.ws.on('CB:message', n => got.push(n));
    const stats = attachStatusAck(sock, quiet, {});
    sock.ws.emit('CB:status', groupTextNode);
    sock.ws.emit('CB:status', statusNode);                // a contact status: acked, not relayed
    await tick();
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].tag, 'message');
    assert.strictEqual(got[0].attrs.from, '120363035429257194@g.us');
    assert.strictEqual(stats.relayed, 1);
    assert.strictEqual(sent.length, 2, 'both stanzas are still acked');
});

test('RELAY_GROUP_STATUS=0 keeps the ack but stops relaying; a throwing handler never breaks the ack', async () => {
    const sent = [], got = [];
    const sock = fakeSock(async (n) => { sent.push(n); });
    sock.ws.on('CB:message', n => got.push(n));
    const stats = attachStatusAck(sock, quiet, { RELAY_GROUP_STATUS: '0' });
    sock.ws.emit('CB:status', groupTextNode);
    await tick();
    assert.strictEqual(got.length, 0);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(stats.relayed, 0);
    assert.strictEqual(isRelayEnabled({}), true);
    assert.strictEqual(isRelayEnabled({ RELAY_GROUP_STATUS: 'off' }), false);

    const sock2 = fakeSock(async (n) => { sent.push(n); });
    sock2.ws.on('CB:message', () => { throw new Error('boom'); });
    const s2 = attachStatusAck(sock2, quiet, {});
    assert.doesNotThrow(() => sock2.ws.emit('CB:status', groupTextNode));
    await tick();
    assert.strictEqual(s2.acked, 1);
});
