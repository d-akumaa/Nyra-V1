'use strict';
// Per-group personality memory: storage rules + engine integration with a scripted fake HTTP layer (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-gm-'));
process.env.CHATBOT_MEMORY_FILE = path.join(tmp, 'memory.json');
process.env.CHATBOT_GROUP_MEMORY_FILE = path.join(tmp, 'groups.json');
process.env.CHATBOT_GROUP_NOTES_EVERY = '2';             // a summary update every 2 exchanges
process.env.GROQ_API_KEYS = 'keyA';
process.env.GROQ_MODELS = 'm1';
delete process.env.GROQ_API_KEY; delete process.env.OPENROUTER_API_KEY; delete process.env.CHATBOT_KEYLESS; delete process.env.CHATBOT_GROUP_NOTES;

const root = path.join(__dirname, '..');
const resolve = p => require.resolve(path.join(root, p));
const bodies = [];
let handler = () => { throw new Error('no handler'); };
require.cache[resolve('utils/http.js')] = {
    id: resolve('utils/http.js'), filename: resolve('utils/http.js'), loaded: true,
    exports: { post: async (url, body) => { bodies.push(body); return handler(body); } }
};
const ok = text => ({ data: { choices: [{ message: { content: text } }] } });
const isSummary = b => /private notes about a WhatsApp group/.test(b.messages[0].content);
const settle = () => new Promise(r => setTimeout(r, 30));

const groupMemory = require(resolve('utils/chatbot/groupMemory.js'));
const groupChat = require(resolve('utils/chatbot/groupChat.js'));
const engine = require(resolve('utils/chatbot/engine.js'));
const G = '1203@g.us';
const chat = (text, o = {}) => engine.replyFull('nyra', engine.userKey('nyra', 'u1@s.whatsapp.net'), text, { speaker: 'Tobi', groupJid: G, ...o });
const reset = () => { groupMemory._test.reset(); groupChat._test.reset(); bodies.length = 0; };

test('notes: nothing is recorded or injected until a group has a summary', async () => {
    reset();
    handler = () => ok('hey there [[mood:happy rel:0 sticker:no]]');
    await chat('hi');
    const main = bodies.find(b => !isSummary(b));
    assert.doesNotMatch(main.messages.at(-1).content, /private notes/);
    assert.match(main.messages.at(-1).content, /Do not mention past conversations/);
    assert.equal(groupMemory.getNotes('nyra', G), '');
});

test('notes: every few exchanges the model folds the chat into a short summary, which then rides on the user turn', async () => {
    reset();
    handler = b => ok(isSummary(b)
        ? '<think>hm</think>Notes: Tobi is the group clown. Running joke: Femi is always late. [[mood:x]]'
        : 'sure thing [[mood:happy rel:0 sticker:no]]');
    await chat('remember Femi is always late lol');
    assert.equal(bodies.filter(isSummary).length, 0, 'too early to summarise');
    await chat('yeah he missed the bus again', { speaker: 'Tobi' });
    await settle();
    const sum = bodies.find(isSummary);
    assert.ok(sum, 'a summary update ran');
    assert.match(sum.messages[1].content, /Tobi: remember Femi is always late/);
    assert.match(sum.messages[1].content, /\(you\): sure thing/);
    assert.equal(groupMemory.getNotes('nyra', G), 'Tobi is the group clown. Running joke: Femi is always late.');   // cleaned: no tags, think block or "Notes:"
    bodies.length = 0;
    await chat('what was that joke again?');
    const main = bodies.at(-1);
    assert.match(main.messages.at(-1).content, /\[Your private notes about this group chat.*Femi is always late/s);
    assert.match(main.messages.at(-1).content, /group notes/);                        // the prompt allows using them
    assert.doesNotMatch(main.messages[0].content, /Femi/, 'the cached persona prompt never changes');
    assert.equal(groupMemory.getNotes('frieren', G), '', 'notes belong to one persona');
    assert.equal(groupMemory.getNotes('nyra', 'other@g.us'), '', 'and to one group');
});

test('notes: a failed update keeps the lines and retries later; profanity never lands in the notes', async () => {
    reset();
    let clock = 5_000_000;
    groupMemory._test.setClock(() => clock);
    handler = b => ok(isSummary(b) ? '<think>nothing usable</think>' : 'ok [[mood:neutral rel:0 sticker:no]]');   // an answer that cleans down to nothing = a failed update
    await chat('one'); await chat('two'); await settle();
    assert.equal(groupMemory.getNotes('nyra', G), '');
    assert.equal(groupMemory.describe('nyra', G).waiting, 2, 'lines are kept');
    const before = bodies.filter(isSummary).length;
    await chat('three'); await settle();
    assert.equal(bodies.filter(isSummary).length, before, 'backs off for a while');
    clock += 6 * 60 * 1000;
    handler = b => ok(isSummary(b) ? 'Tobi is a fucking legend.' : 'ok [[mood:neutral rel:0 sticker:no]]');
    await chat('four'); await settle();
    assert.equal(groupMemory.getNotes('nyra', G), 'Tobi is a *** legend.');
    assert.equal(groupMemory.describe('nyra', G).waiting, 0, 'consumed lines are dropped');
    groupMemory._test.setClock(null);
});

test('notes: DMs (no groupJid) record nothing; an error reply records nothing; clear/clearGroup wipe', async () => {
    reset();
    handler = () => ok('ok [[mood:neutral rel:0 sticker:no]]');
    await chat('hello', { groupJid: '' }); await chat('again', { groupJid: '' });
    assert.equal(groupMemory.describe('nyra', '').exchanges, 0);
    assert.equal(bodies.filter(isSummary).length, 0);
    groupMemory.record('nyra', G, { speaker: 'A', said: 'x', reply: 'y' });
    groupMemory.record('nyra', G, { speaker: 'A', said: 'x', reply: 'y' });
    assert.equal(groupMemory.clear('nyra', G), true);
    assert.equal(groupMemory.clear('nyra', G), false);
    groupMemory.record('other', G, { speaker: 'A', said: 'x', reply: 'y' });
    assert.equal(groupMemory.clearGroup(G), 1);
});

test('notes: CHATBOT_GROUP_NOTES=0 switches it off, and notes survive a restart', async () => {
    reset();
    groupMemory.record('maomao', G, { speaker: 'A', said: 'x', reply: 'y' });
    const job = groupMemory.take('maomao', G);
    groupMemory.commit('maomao', G, job, 'A likes tea.');
    groupMemory._test.flush();
    const saved = JSON.parse(fs.readFileSync(process.env.CHATBOT_GROUP_MEMORY_FILE, 'utf8'));
    assert.equal(saved[`maomao|${G}`].notes, 'A likes tea.');
    process.env.CHATBOT_GROUP_NOTES = '0';
    assert.equal(groupMemory.getNotes('maomao', G), '');
    assert.equal(groupMemory.record('maomao', G, { speaker: 'A', said: 'x', reply: 'y' }), false);
    delete process.env.CHATBOT_GROUP_NOTES;
    assert.equal(groupMemory.getNotes('maomao', G), 'A likes tea.');
});

test('notes: cleanNotes caps length at a sentence and strips markup', () => {
    const long = Array.from({ length: 40 }, (_, i) => `Item number ${i} is a thing.`).join(' ');
    const c = groupMemory.cleanNotes(long);
    assert.ok(c.length <= groupMemory.MAX_NOTES && c.endsWith('.'));
    assert.equal(groupMemory.cleanNotes('**Summary:**\n- A is funny\n- B is late'), 'A is funny B is late');
});

test('chat context: the persona sees what the group said lately (not the message she answers), and may use it', async () => {
    reset();
    handler = () => ok('he said someone broke his heart [[mood:sad rel:0 sticker:no]]');
    groupChat.observe(G, 'Francois', 'someone broke my heart');
    groupChat.observe(G, 'Ada', 'lol rip');
    const seq = groupChat.observe(G, 'Tobi', 'nyra do you know francois');
    await chat('nyra do you know francois', { groupSeq: seq });
    const turn = bodies.at(-1).messages.at(-1).content;
    assert.match(turn, /\[Recent group chat, oldest first.*Francois: someone broke my heart \| Ada: lol rip\]/);
    assert.doesNotMatch(turn.split('[Recent group chat')[1].split(']')[0], /do you know francois/, 'the current message is not repeated inside the context');
    assert.match(turn, /the recent group chat when it really fits/);
    assert.match(turn, /If you do not know a person or thing, say so/);
    assert.doesNotMatch(bodies.at(-1).messages[0].content, /Francois/, 'the cached persona prompt never changes');
    assert.match(groupChat.recent(G).at(-1), /^Nyra: he said someone broke his heart/, 'her reply joins the chat');
});

test('chat context: DMs and the off switch show nothing; the notes summariser prefers the whole chat when there is enough', async () => {
    reset();
    handler = () => ok('ok [[mood:neutral rel:0 sticker:no]]');
    groupChat.observe(G, 'Ada', 'secret group talk');
    await chat('hello', { groupJid: '' });
    assert.doesNotMatch(bodies.at(-1).messages.at(-1).content, /Recent group chat/);
    process.env.CHATBOT_GROUP_LISTEN = '0';
    await chat('hello again');
    delete process.env.CHATBOT_GROUP_LISTEN;
    assert.doesNotMatch(bodies.at(-1).messages.at(-1).content, /Recent group chat/);

    reset();
    for (const l of ['Ada: we always blame Femi', 'Tobi: femi is late again', 'Ada: classic femi', 'Tobi: he owes us jollof', 'Ada: the jollof debt', 'Tobi: grows daily']) {
        const [who, text] = l.split(': '); groupChat.observe(G, who, text);
    }
    handler = b => ok(isSummary(b) ? 'Femi is always late and owes the group jollof.' : 'ok [[mood:neutral rel:0 sticker:no]]');
    await chat('one'); await chat('two'); await settle();
    const sum = bodies.find(isSummary);
    assert.match(sum.messages[1].content, /Ada: we always blame Femi/, 'the summary is written from everyone\'s messages, not only the ones to her');
    assert.match(groupMemory.getNotes('nyra', G), /Femi is always late/);
});

test('voice hints: a voice note or a spoken-reply request tells the model, so it stops pretending', async () => {
    reset();
    handler = () => ok('ok [[mood:neutral rel:0 sticker:no]]');
    const lastTurn = () => bodies.filter(b => !isSummary(b)).at(-1).messages.at(-1).content;     // (not the background notes update)
    await chat('say hi', { viaVoice: 'asked' });
    assert.match(lastTurn(), /They asked for a voice note.*Never say you are sending or recording one/);
    await chat('(voice note) hello', { viaVoice: 'heard' });
    assert.match(lastTurn(), /Their message was a voice note/);
    await chat('plain text');
    assert.doesNotMatch(lastTurn(), /voice note/);
});
