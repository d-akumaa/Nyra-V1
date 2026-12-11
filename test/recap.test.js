'use strict';
// Recap command, stats counters and the cross-talk "chime" call (no network: scripted fake HTTP).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-recap-'));
process.env.CHATBOT_MEMORY_FILE = path.join(tmp, 'memory.json');
process.env.CHATBOT_GROUP_MEMORY_FILE = path.join(tmp, 'groups.json');
process.env.CHATBOT_STATS_FILE = path.join(tmp, 'stats.json');
process.env.GROQ_API_KEYS = 'keyA';
process.env.GROQ_MODELS = 'm1';
delete process.env.GROQ_API_KEY; delete process.env.OPENROUTER_API_KEY; delete process.env.CHATBOT_KEYLESS;

const root = path.join(__dirname, '..');
const resolve = p => require.resolve(path.join(root, p));
const bodies = [];
let handler = () => { throw new Error('no handler'); };
require.cache[resolve('utils/http.js')] = {
    id: resolve('utils/http.js'), filename: resolve('utils/http.js'), loaded: true,
    exports: { post: async (url, body) => { bodies.push(body); return handler(body); } }
};
const ok = text => ({ data: { choices: [{ message: { content: text } }] } });

const groupChat = require(resolve('utils/chatbot/groupChat.js'));
const engine = require(resolve('utils/chatbot/engine.js'));
const recap = require(resolve('plugins/group/recap.js'));
const G = 'g@g.us';
const fakeMsg = () => { const out = []; return { out, from: G, reply: async t => { out.push(String(t)); } }; };

test('recap: parseWindow reads message counts and durations', () => {
    const { parseWindow } = recap._test;
    assert.equal(parseWindow('').n, 60);
    assert.equal(parseWindow('100').n, 100);
    assert.equal(parseWindow('5').n, 10, 'at least 10');
    assert.equal(parseWindow('999').n, groupChat.MAX_LINES);
    assert.equal(parseWindow('2h').withinMs, 2 * 3600000);
    assert.equal(parseWindow('30m').withinMs, 30 * 60000);
    assert.equal(parseWindow('nonsense').n, 60);
});

test('recap: too little chat says so and makes no AI call', async () => {
    groupChat._test.reset(); recap._test.reset(); bodies.length = 0;
    groupChat.observe(G, 'Ada', 'hi');
    const m = fakeMsg();
    await recap.exec({ msg: m, args: [] });
    assert.match(m.out[0], /enough to recap/i);
    assert.equal(bodies.length, 0);
});

test('recap: sends the chat to the model, strips tags, replies, and rate-limits itself', async () => {
    groupChat._test.reset(); recap._test.reset(); bodies.length = 0;
    for (let i = 0; i < 8; i++) groupChat.observe(G, i % 2 ? 'Ada' : 'Bo', `line ${i}`);
    handler = () => ok('• Ada and Bo chatted [[mood:happy]]');
    const m = fakeMsg();
    await recap.exec({ msg: m, args: [] });
    assert.match(m.out[0], /Recap/);
    assert.match(m.out[0], /Ada and Bo chatted/);
    assert.ok(!/\[\[/.test(m.out[0]));
    assert.match(bodies[0].messages[1].content, /Ada: line 1/);
    assert.match(bodies[0].messages[0].content, /never invent/i);
    await recap.exec({ msg: m, args: [] });
    assert.match(m.out[1], /just did one/);
    assert.equal(bodies.length, 1, 'cooldown means no second AI call');
});
