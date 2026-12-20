const test = require('node:test');
const assert = require('node:assert/strict');
const fp = require('../utils/chatbot/forgetPerson');
const groupChat = require('../utils/chatbot/groupChat');

test('aliasesFor: display name words and self-claimed names', () => {
    const a = fp.aliasesFor({ displayName: 'Lil Art', said: ["hey I'm Arthur", 'call me Artie'] });
    for (const n of ['art', 'arthur', 'artie']) assert.ok(a.has(n), n);
});

test('scrubText drops only sentences that mention the person', () => {
    const a = fp.aliasesFor({ displayName: 'Lil Art', said: [] });
    const out = fp.scrubText('Arthur is rude. Femi is late. Lil Art likes football.', a);
    assert.match(out, /Femi is late/);
    assert.ok(!/Art/.test(out), out);
    assert.equal(fp.mentions('nothing here', a), false);
});

test('groupChat.forgetPerson removes by uid and leaves others', () => {
    groupChat.clear('9@g.us');
    groupChat.observe('9@g.us', 'A', 'one', 'a@s.whatsapp.net');
    groupChat.observe('9@g.us', 'B', 'two', 'b@s.whatsapp.net');
    groupChat.forgetPerson('9@g.us', 'a@s.whatsapp.net', []);
    assert.deepEqual(groupChat.recent('9@g.us', 10), ['B: two']);
});
