'use strict';
// Offline tests for the v2 chatbot rules: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-chatbot-'));
const STATE_FILE = path.join(tmp, 'state.json');
process.env.CHATBOT_STATE_FILE = STATE_FILE;
process.env.CHATBOT_GROUP_MEMORY_FILE = path.join(tmp, 'groups.json');
process.env.CHATBOT_COOLDOWN_MS = '0';          // per-user anti-spam throttle off for tests

const MIN = 60 * 1000;
const root = path.join(__dirname, '..');
const resolve = p => require.resolve(path.join(root, p));

// ── mocks for modules that need network / the rest of the bot ──
const calls = [];
const replies = [];               // every text the bot sent in a group/DM
let engineOut = null;             // when set, the fake engine returns this instead of a normal reply
const memStore = new Map(), forgotten = [];
let completeOut = '- You like football.\n- You call yourself Arthur.';
const mock = (p, exports) => { require.cache[resolve(p)] = { id: resolve(p), filename: resolve(p), loaded: true, exports }; };
mock('utils/chatbot/engine.js', {
    userKey: (id, jid) => `${id}|${jid}`,
    replyFull: async (id, key, text, opts) => { calls.push({ id, text, opts }); return engineOut || { text: `reply from ${id}`, mood: 'neutral', sticker: 'no' }; },
    typingDelay: () => 0,
    recall: key => memStore.get(key) || [],
    forget: key => { forgotten.push(key); memStore.delete(key); },
    getRel: () => ({ score: 12, tier: 'neutral', grudge: '' }),
    getLove: () => ({ stage: 'x', value: 0, days: 0 }),
    complete: async () => completeOut
});
mock('utils/chatbot/stickers.js', { maybeSend: async () => ({ sent: false }) });

const state = require(resolve('utils/chatbot/state.js'));
const chatbot = require(resolve('utils/chatbot/index.js'));
const personas = require(resolve('utils/chatbot/personas.js'));

let clock = 1_000_000;
state._test.setClock(() => clock);
const G = '1203@g.us';
const reset = () => { state._test.reset(); calls.length = 0; replies.length = 0; engineOut = null; clock += 10 * 60 * MIN; };

let n = 0;
function makeMsg({ body, sender = '111@s.whatsapp.net', quotedId = null, group = true, from = G, pushName = 'Tester' }) {
    return {
        body, isGroup: group, from, sender, senderRaw: sender, pushName,
        key: { id: `in${++n}` }, quoted: quotedId ? { id: quotedId, body: 'x' } : null,
        reply: async t => { replies.push(String(t)); return { key: { id: `out${++n}` } }; }
    };
}
const settle = () => new Promise(r => setTimeout(r, 15));
const say = async (opts, ctx) => { const r = await chatbot.handle({}, makeMsg(opts), ctx || {}); await settle(); return r; };


// ── helpers for replies to the bot ──
const BOT = '999@s.whatsapp.net';
const botSock = { user: { id: '999:12@s.whatsapp.net', lid: '888@lid' } };
const botMsg = (o = {}) => {
    const m = makeMsg(o);
    m.quoted = { id: 'cmd-out-1', sender: BOT, senderRaw: BOT, body: '', type: 'imageMessage', isMedia: true };
    return m;
};
const sayTo = async (m, ctx) => { const r = await chatbot.handle(botSock, m, ctx || {}); await settle(); return r; };

// find the id of the last message a persona sent in G (for reply tests)
const lastSent = () => {
    for (let i = n + 1; i >= 1; i--) if (state.personaOfMessage(G, `out${i}`)) return `out${i}`;
    return null;
};

test('state: off silences a chat, on brings her back', () => {
    reset();
    assert.equal(state.isOff(G), false);
    state.setOff(G, true);
    assert.equal(state.isOff(G), true);
    assert.equal(state.isOff('other@g.us'), false);
    state.setOff(G, false);
    assert.equal(state.isOff(G), false);
});

test('state: survives a restart, and reads the older file format', () => {
    reset();
    state.setOff('off@g.us', true);
    state.rememberMessage(G, 'm1', 'nyra');
    state._test.flush();
    state._test.reload();
    assert.equal(state.isOff('off@g.us'), true);
    assert.equal(state.personaOfMessage(G, 'm1'), 'nyra');
    fs.writeFileSync(STATE_FILE, JSON.stringify({ groups: { 'old@g.us': { off: true } }, msgs: {} }));
    state._test.reload();
    assert.equal(state.isOff('old@g.us'), true);
});

test('router: plain group chatter is ignored, even though Nyra is on', async () => {
    reset();
    assert.equal(await say({ body: 'anyone up for football?' }), false);
    assert.equal(calls.length, 0);
});

test('router: name call and reply both reach Nyra with no setup', async () => {
    reset();
    assert.equal(await say({ body: 'nyra how are you' }), true);
    assert.equal(calls.at(-1).id, 'nyra');
    const sent = lastSent();
    assert.ok(sent, 'her reply is tracked by message id');
    assert.equal(await say({ body: 'and the weather?', quotedId: sent }), true);
    assert.equal(calls.at(-1).id, 'nyra');
});

test('router: .chatbot off group ignores names and replies', async () => {
    reset();
    state.setOff(G, true);
    assert.equal(await say({ body: 'nyra hi' }), false);
    assert.equal(calls.length, 0);
});

test('router: a reply to ANY message the bot sent (a command result, media) reaches Nyra', async () => {
    reset();
    assert.equal(await sayTo(botMsg({ body: 'lol that is cute' })), true);
    assert.equal(calls.at(-1).id, 'nyra');
    assert.equal(calls.at(-1).text, 'lol that is cute');
    assert.equal(await sayTo(botMsg({ body: 'and this one?' })), true);
});

test('router: a reply to somebody else (not the bot) is still ignored', async () => {
    reset();
    const m = makeMsg({ body: 'agreed' });
    m.quoted = { id: 'x1', sender: '123@s.whatsapp.net', senderRaw: '123@s.whatsapp.net', body: 'hi', type: 'conversation' };
    assert.equal(await sayTo(m), false);
    assert.equal(calls.length, 0);
});

test('router: a sticker or other media with no words, replying to the bot, starts a conversation', async () => {
    reset();
    for (const type of ['stickerMessage', 'imageMessage', 'audioMessage']) {
        calls.length = 0;
        const m = botMsg({ body: '' });
        m.isMedia = true; m.type = type;
        assert.equal(await sayTo(m), true, type);
        assert.match(calls.at(-1).text, /replied with/, type);
    }
    const m2 = makeMsg({ body: '' });                                  // a sticker that is not a reply to the bot: ignored
    m2.isMedia = true; m2.type = 'stickerMessage';
    assert.equal(await sayTo(m2), false);
});

test('router: just "nyra" as a reply to someone\'s message makes her react to it; alone it is a summon', async () => {
    reset();
    const m = makeMsg({ body: 'nyra' });
    m.quoted = { id: 'x2', sender: '321@s.whatsapp.net', senderRaw: '321@s.whatsapp.net', body: 'i failed my exam', type: 'conversation' };
    assert.equal(await sayTo(m), true);
    assert.equal(calls.at(-1).opts.bareCall, false);
    assert.equal(calls.at(-1).opts.quotedText, 'i failed my exam');
    calls.length = 0;
    assert.equal(await sayTo(makeMsg({ body: 'nyra' })), true);        // nothing to reply to: plain summon
    assert.equal(calls.at(-1).opts.bareCall, true);
});

// ── the .chatbot command ──
const plugin = require(resolve('plugins/group/chatbot.js'));
async function cmd(args, { sender = '111@s.whatsapp.net', userRole = 'USER', isOwner = false, pushName = 'Tester' } = {}) {
    const out = [];
    const msg = { ...makeMsg({ body: '.chatbot ' + args.join(' '), sender, pushName }), reply: async t => { out.push(String(t)); return { key: { id: `out${++n}` } }; }, fromMe: false };
    await plugin.exec({ sock: {}, msg, args, prefix: '.', isOwner, userRole });
    await settle();
    return out.join('\n');
}

test('router: a capacity notice goes out once a minute per chat, and is not something to reply to', async () => {
    reset();
    engineOut = { text: 'my brain is full, use the commands', error: true, capacity: true, mood: 'sad', sticker: 'no' };
    assert.equal(await say({ body: 'nyra hi', sender: '801@s.whatsapp.net' }), true);
    assert.deepEqual(replies, ['my brain is full, use the commands']);
    // more people ask right away: the model is still asked (it may have recovered), but the chat isn't spammed
    assert.equal(await say({ body: 'nyra hello', sender: '802@s.whatsapp.net' }), true);
    assert.equal(await say({ body: 'nyra yo', sender: '803@s.whatsapp.net' }), true);
    assert.equal(replies.length, 1);
    // the notice is not remembered, so replying to it does not wake her
    const notice = [...Array(n + 2).keys()].map(i => `out${i}`).find(id => state.personaOfMessage(G, id));
    assert.equal(notice, undefined);
    // a different chat still gets its own notice
    assert.equal(await say({ body: 'nyra hi', sender: '804@s.whatsapp.net', from: '9999@g.us' }), true);
    assert.equal(replies.length, 2);
});

// ── natural-language tools (fake plugin registry + fake executor; the real registry is covered in tools.test.js) ──
const tools = require(resolve('utils/chatbot/tools.js'));
const { normalizeTool } = require(resolve('utils/toolManifest.js'));
const fakeCmds = new Map();
const addCmd = (name, aliases, tool) => fakeCmds.set(name, { name, aliases, enabled: true, tool: tool ? normalizeTool({ name, description: 'x', tool }) : null });
addCmd('play', ['song', 'music'], { natural: true, fast: true, needs: 'text', usage: 'play <song name or artist>', does: 'sends a song', keywords: ['song', 'music'] });
addCmd('sp', [], { natural: true, fast: true, needs: 'text', usage: 'sp <topic>-<pack name>', does: 'sends a sticker pack', keywords: ['pack', 'stickers'] });
addCmd('weather', [], { natural: true, needs: 'text', usage: 'weather <place>', does: 'shows the weather', keywords: ['forecast'] });
addCmd('ban', [], null);
tools.setSource({
    get: w => { w = String(w).toLowerCase(); return fakeCmds.get(w) || [...fakeCmds.values()].find(c => c.aliases.includes(w)) || null; },
    all: () => fakeCmds
});
const ran = [];
let executorFails = false;
chatbot._test.setExecutor(async o => {
    if (executorFails) throw new Error('plugin blew up');
    ran.push({ command: o.command, args: o.args, isOwner: o.isOwner });
});
const resetTools = () => { reset(); ran.length = 0; executorFails = false; };

test('tools: "nyra play soft and wet" runs the plugin with NO model call', async () => {
    resetTools();
    assert.equal(await say({ body: 'nyra play soft and wet' }), true);
    assert.deepEqual(ran, [{ command: 'play', args: ['soft', 'and', 'wet'], isOwner: false }]);
    assert.equal(calls.length, 0, 'the model was not asked');
    assert.deepEqual(replies, []);
});

test('tools: mid-conversation, a reply to Nyra can run a command without her name', async () => {
    resetTools();
    await say({ body: 'nyra hi' });
    const nyraMsg = lastSent();
    assert.equal(await say({ body: 'play something sad', quotedId: nyraMsg }), true);
    assert.deepEqual(ran.map(r => [r.command, r.args.join(' ')]), [['play', 'something sad']]);
});

test('tools: the model can ask for a command in natural speech; the tool list it sees is small and relevant', async () => {
    resetTools();
    engineOut = { text: 'on it~', mood: 'happy', sticker: 'no', action: 'sp zoro' };
    assert.equal(await say({ body: 'nyra send me a sticker pack of zoro' }), true);
    const block = calls.at(-1).opts.toolBlock;
    assert.match(block, /sp <topic>-<pack name>/);
    assert.doesNotMatch(block, /weather/);                              // only tools relevant to this message are shown
    assert.deepEqual(replies, ['on it~']);                              // she says her line first...
    assert.deepEqual(ran, [{ command: 'sp', args: ['zoro'], isOwner: false }]);   // ...then the plugin runs
});

test('tools: a reply that is only an action sends no text', async () => {
    resetTools();
    engineOut = { text: '', mood: null, sticker: null, action: 'play x' };
    assert.equal(await say({ body: 'nyra could you perhaps play x for me' }), true);
    assert.deepEqual(replies, []);
    assert.deepEqual(ran.map(r => r.command), ['play']);
});

test('tools: an action naming a command that did not opt in is ignored, her words still go out', async () => {
    resetTools();
    engineOut = { text: 'sure thing', mood: null, sticker: 'no', action: 'ban everyone' };
    await say({ body: 'nyra ban everyone in this song pack' });
    assert.deepEqual(ran, []);
    assert.deepEqual(replies, ['sure thing']);
    engineOut = { text: 'ok', mood: null, sticker: 'no', action: 'nonexistent foo' };
    await say({ body: 'nyra do the pack thing', sender: '902@s.whatsapp.net' });
    assert.deepEqual(ran, []);
});

test('tools: plain chat and bare name calls show the model no tools at all', async () => {
    resetTools();
    await say({ body: 'nyra how are you today' });
    assert.equal(calls.at(-1).opts.toolBlock, '');
    await say({ body: 'nyra', sender: '903@s.whatsapp.net' });
    assert.equal(calls.at(-1).opts.toolBlock, '');
});

test('tools: the asker\'s owner status is passed on; the bot never acts with more rights than the person', async () => {
    resetTools();
    await say({ body: 'nyra play x' }, { isOwner: true });
    assert.equal(ran[0].isOwner, true);
    ran.length = 0;
    await say({ body: 'nyra play y', sender: '904@s.whatsapp.net' });
    assert.equal(ran[0].isOwner, false);
});

test('tools: nothing runs while the chatbot is off in the group', async () => {
    resetTools();
    state.setOff(G, true);
    assert.equal(await say({ body: 'nyra play x' }), false);
    assert.deepEqual(ran, []);
});

test('tools: a plugin that throws does not break the chat loop', async () => {
    resetTools();
    executorFails = true;
    assert.equal(await say({ body: 'nyra play x' }), true);
    engineOut = { text: 'on it', mood: null, sticker: 'no', action: 'play y' };
    assert.equal(await say({ body: 'nyra could you play that song again please', sender: '905@s.whatsapp.net' }), true);   // model route
    assert.deepEqual(replies, ['on it']);
});

test('state: quiet mutes for a set time, ends by itself, survives a restart, "on" ends it', () => {
    reset();
    assert.equal(state.isQuiet(G), false);
    assert.equal(state.setQuiet(G, 0), null);                          // out of range
    assert.equal(state.setQuiet(G, state.MAX_QUIET_MIN + 1), null);
    assert.ok(state.setQuiet(G, 30));
    assert.equal(state.isQuiet(G), true);
    assert.equal(state.isQuiet('other@g.us'), false);                  // only this group
    state._test.flush(); state._test.reload();
    assert.equal(state.isQuiet(G), true);
    clock += 29 * MIN;
    assert.equal(state.isQuiet(G), true);
    clock += 2 * MIN;
    assert.equal(state.isQuiet(G), false);                             // over, no action needed
    state.setQuiet(G, 30);
    state.setOff(G, true); state.setOff(G, false);
    assert.equal(state.isQuiet(G), false);
});

test('router: while quiet nobody answers (names, replies, tools); afterwards they do again', async () => {
    reset();
    await say({ body: 'nyra hi' });
    const nyraMsg = lastSent();
    calls.length = 0;
    state.setQuiet(G, 10);
    assert.equal(await say({ body: 'nyra hello?' }), false);
    assert.equal(await say({ body: 'and you?', quotedId: nyraMsg }), false);
    assert.equal(await say({ body: 'nyra play x' }), false);
    assert.equal(calls.length, 0);
    clock += 11 * MIN;
    assert.equal(await say({ body: 'nyra back?' }), true);
    assert.equal(calls.at(-1).id, 'nyra');
});

test('router: group chats pass their jid to the engine (for per-group notes), DMs do not', async () => {
    reset();
    await say({ body: 'nyra hi' });
    assert.equal(calls.at(-1).opts.groupJid, G);
    await say({ group: false, from: '557@s.whatsapp.net', sender: '557@s.whatsapp.net', body: 'hello there' }, { isOwner: true });
    assert.equal(calls.at(-1).opts.groupJid, '');
});

// ── voice notes: heard, answered with a voice note; any trouble falls back to text ──
const voice = require(resolve('utils/chatbot/voice.js'));
const sentRaw = [];
let heardText = 'how are you today';
let note = Buffer.from('ogg');
voice.transcribe = async () => heardText;                       // the router calls voice.* through the module object
voice.speak = async (persona, text) => { sentRaw.push({ spoke: persona.id, text }); return note; };
const vn = (o = {}) => {
    const m = botMsg({ body: '', ...o });
    m.isMedia = true; m.type = 'audioMessage'; m.message = { audioMessage: { ptt: true, seconds: 4 } };
    m.reply = async c => { sentRaw.push({ reply: c }); replies.push(typeof c === 'string' ? c : '[media]'); return { key: { id: `out${++n}` } }; };
    return m;
};
const resetVoice = () => { reset(); sentRaw.length = 0; heardText = 'how are you today'; note = Buffer.from('ogg'); };

test('voice: a voice note replying to the bot is heard and answered with a voice note (her own voice)', async () => {
    resetVoice();
    assert.equal(await sayTo(vn()), true);
    assert.equal(calls.at(-1).text, '(voice note) how are you today');
    assert.equal(calls.at(-1).opts.toolBlock, '', 'no commands from spoken words');
    assert.deepEqual(sentRaw.filter(x => x.spoke).map(x => x.spoke), ['nyra']);
    const r = sentRaw.find(x => x.reply).reply;
    assert.deepEqual(r, { audio: note, mimetype: 'audio/ogg; codecs=opus', ptt: true });
    assert.ok(lastSent(), 'the voice reply is tracked, so replying to it reaches her');
    assert.deepEqual(replies, ['[media]']);                         // no text copy
});

test('voice: Nyra answers in HER voice', async () => {
    resetVoice();
    await say({ body: 'nyra hi' });
    sentRaw.length = 0; replies.length = 0;
    await sayTo(vn());
    assert.deepEqual(sentRaw.filter(x => x.spoke).map(x => x.spoke), ['nyra']);
});

test('voice: a text message still gets a text reply; speech is never tried', async () => {
    resetVoice();
    await say({ body: 'nyra how are you' });
    assert.equal(sentRaw.filter(x => x.spoke).length, 0);
    assert.deepEqual(replies, ['reply from nyra']);
});

test('voice: when speech fails the reply goes out as text instead', async () => {
    resetVoice();
    note = null;
    await sayTo(vn());
    assert.deepEqual(replies, ['reply from nyra']);
});

test('voice: when the note cannot be heard she answers it like any wordless reply, in text', async () => {
    resetVoice();
    heardText = '';
    await sayTo(vn());
    assert.match(calls.at(-1).text, /replied with a voice note/);
    assert.equal(sentRaw.filter(x => x.spoke).length, 0);
    assert.deepEqual(replies, ['reply from nyra']);
});

test('voice: CHATBOT_VOICE=0 keeps everything in text', async () => {
    resetVoice();
    process.env.CHATBOT_VOICE = '0';
    await sayTo(vn());
    delete process.env.CHATBOT_VOICE;
    assert.equal(sentRaw.filter(x => x.spoke).length, 0);
    assert.match(calls.at(-1).text, /replied with a voice note/);
});

test('voice: an error or capacity notice is always text, never spoken', async () => {
    resetVoice();
    engineOut = { text: 'my brain is full', error: true, capacity: true, mood: 'sad', sticker: 'no' };
    await sayTo(vn({ from: '7777@g.us' }));          // a chat of its own: capacity notices are throttled per chat
    assert.deepEqual(replies, ['my brain is full']);
    assert.equal(sentRaw.filter(x => x.spoke).length, 0);
});

test('voice: quiet mode silences voice notes too', async () => {
    resetVoice();
    state.setQuiet(G, 5);
    assert.equal(await sayTo(vn()), false);
    assert.equal(calls.length, 0);
});

// ── .chatbot memory ──
const groupMemory = require(resolve('utils/chatbot/groupMemory.js'));
const groupChat = require(resolve('utils/chatbot/groupChat.js'));
const seedNotes = (id, text) => { groupMemory.record(id, G, { speaker: 'A', said: 'x', reply: 'y' }); groupMemory.commit(id, G, groupMemory.take(id, G), text); };

test('.chatbot notes: read what she remembers; only the owner can wipe it', async () => {
    reset();
    groupMemory._test.reset();
    groupChat.clear(G);
    assert.match(await cmd(['notes']), /no long-term notes about this chat yet/);
    seedNotes('nyra', 'Tobi is the clown. Femi is always late.');
    assert.match(await cmd(['notes']), /Tobi is the clown/);
    assert.match(await cmd(['memory', 'clear']), /Only the owner/);
    assert.match(await cmd(['memory', 'clear'], { isOwner: true }), /Wiped/);
    assert.equal(groupMemory.getNotes('nyra', G), '');
    assert.match(await cmd(['memory', 'clear'], { isOwner: true }), /no notes/);
});

// ── vacation: one persona off everywhere for 24 h, no AI, canned notice ──
const lastReply = () => replies.at(-1);
const resetVac = () => { reset(); chatbot._test.clearNotices(); };
const H = 60 * MIN;

test('group chat: plain group messages are remembered (names normalised), the one being answered is left out, replies join in', async () => {
    resetVac(); groupChat._test.reset();
    await say({ body: 'someone broke my heart', pushName: '𝔉𝔯𝔞𝔫𝔠𝔬𝔦𝔰', sender: '8@s.whatsapp.net' });          // not for any persona
    await say({ body: 'lol rip', pushName: 'Ada ❀', sender: '9@s.whatsapp.net' });
    assert.equal(calls.length, 0, 'nobody answered');
    assert.deepEqual(groupChat.recent(G), ['Francois: someone broke my heart', 'Ada: lol rip']);
    await say({ body: 'nyra do you know francois', pushName: 'Akuma' });
    const o = calls.at(-1).opts;
    assert.equal(o.speaker, 'Akuma');
    assert.deepEqual(groupChat.recent(G, 10, { skipSeq: o.groupSeq }), ['Francois: someone broke my heart', 'Ada: lol rip'], 'the current message is not its own context');
    assert.equal(o.groupSeq > 0, true);
});

test('group chat: nothing is recorded while the group is quiet or off, in DMs, or for wordless media; "memory clear" empties it', async () => {
    resetVac(); groupChat._test.reset();
    state.setQuiet(G, 5);
    await say({ body: 'serious talk about exams' });
    state.clearQuiet(G); state.setOff(G, true);
    await say({ body: 'chatbot is off here' });
    state.setOff(G, false);
    assert.equal(groupChat.count(G), 0);
    await say({ group: false, from: '559@s.whatsapp.net', sender: '559@s.whatsapp.net', body: 'private hello' }, { isOwner: true });
    assert.equal(groupChat.count('559@s.whatsapp.net'), 0);
    await say({ body: 'hello group' });
    assert.equal(groupChat.count(G), 1);
    assert.match(await cmd(['memory', 'clear'], { isOwner: true }), /recent chat/);
    assert.equal(groupChat.count(G), 0);
});

// ── voice on request in words ──
test('voice: "reply with a voice" in text gets a voice note back (no pretending), tagged for the model', async () => {
    resetVoice(); groupChat._test.reset();
    const m = makeMsg({ body: 'nyra reply with a voice' });
    m.reply = async c => { sentRaw.push({ reply: c }); replies.push(typeof c === 'string' ? c : '[media]'); return { key: { id: `out${++n}` } }; };
    assert.equal(await chatbot.handle({}, m, {}), true);
    await settle();
    assert.equal(calls.at(-1).opts.viaVoice, 'asked');
    assert.deepEqual(sentRaw.filter(x => x.spoke).map(x => x.spoke), ['nyra']);
    assert.deepEqual(sentRaw.find(x => x.reply).reply, { audio: note, mimetype: 'audio/ogg; codecs=opus', ptt: true });
});

test('voice: a sticker-only reply never swallows a requested voice note; ordinary text stays text; "no voice" is respected', async () => {
    resetVoice();
    engineOut = { text: 'sure thing', mood: 'happy', sticker: 'only' };
    await say({ body: 'nyra send a voice message' });
    assert.deepEqual(sentRaw.filter(x => x.spoke).map(x => x.spoke), ['nyra'], 'spoken, not replaced by a sticker');
    resetVoice();
    await say({ body: 'nyra how was your day' });
    assert.equal(calls.at(-1).opts.viaVoice, '');
    assert.equal(sentRaw.filter(x => x.spoke).length, 0);
    await say({ body: 'nyra please dont send a voice note', sender: '3@s.whatsapp.net' });
    assert.equal(calls.at(-1).opts.viaVoice, '');
    assert.equal(sentRaw.filter(x => x.spoke).length, 0);
});

test('voice: if the voice request cannot be spoken she answers in text, as before', async () => {
    resetVoice();
    note = null;
    await say({ body: 'nyra say it out loud' });
    assert.deepEqual(replies, ['reply from nyra']);
});

// ---- Soren fix + siblings ----

// ── personal-bot rules: who reaches Nyra in DMs ──
const OWN = '999@s.whatsapp.net';
const ownSock = { user: { id: '999:12@s.whatsapp.net', lid: '888@lid' } };
const dm = (o = {}) => makeMsg({ group: false, from: '557@s.whatsapp.net', sender: '557@s.whatsapp.net', ...o });
const sayOn = async (m, ctx) => { const r = await chatbot.handle(ownSock, m, ctx || {}); await settle(); return r; };

test('dm: your own "message yourself" chat is all for her, no name needed', async () => {
    reset();
    const m = makeMsg({ group: false, from: OWN, sender: OWN, body: 'what is 2+2' });
    assert.equal(await sayOn(m, { isOwner: true, isFromMe: true }), true);
    assert.equal(calls.at(-1).id, 'nyra');
    assert.equal(calls.at(-1).text, 'what is 2+2');
    const named = makeMsg({ group: false, from: OWN, sender: OWN, body: 'nyra hello' });
    assert.equal(await sayOn(named, { isOwner: true, isFromMe: true }), true);
    assert.equal(calls.at(-1).text, 'hello');
});

test('dm: your messages in other people\'s DMs only reach her when you call her by name', async () => {
    reset();
    assert.equal(await sayOn(dm({ body: 'see you at 5 then' }), { isOwner: true, isFromMe: true }), false);
    assert.equal(calls.length, 0);
    assert.equal(await sayOn(dm({ body: 'nyra what is the capital of Peru' }), { isOwner: true, isFromMe: true }), true);
    assert.equal(calls.at(-1).text, 'what is the capital of Peru');
});

test('dm: a stranger is ignored in private mode and answered in public mode', async () => {
    reset();
    const botState = require(resolve('services/botState.js'));
    botState.setMode('private');
    assert.equal(await sayOn(dm({ body: 'hello bot' })), false);
    assert.equal(calls.length, 0);
    botState.setMode('public');
    try {
        assert.equal(await sayOn(dm({ body: 'hello bot' })), true);
        assert.equal(calls.at(-1).opts.groupJid, '');
    } finally { botState.setMode('private'); }
});

// ── the .chatbot command is owner-only ──
test('.chatbot: off / on / quiet are owner-only, status is open', async () => {
    reset();
    assert.match(await cmd([]), /Nyra/);
    assert.match(await cmd(['off']), /Only the owner/);
    assert.equal(state.isOff(G), false);
    assert.match(await cmd(['off'], { isOwner: true }), /off in this chat/);
    assert.equal(state.isOff(G), true);
    assert.equal(await say({ body: 'nyra hi' }), false);
    assert.match(await cmd(['on'], { isOwner: true }), /back on/);
    assert.equal(await say({ body: 'nyra hi' }), true);
    assert.match(await cmd(['quiet', '30']), /Only the owner/);
    assert.match(await cmd(['quiet', '30'], { isOwner: true }), /quiet for 30 min/);
    assert.equal(state.isQuiet(G), true);
    assert.match(await cmd(['quiet', 'nonsense'], { isOwner: true }), /How long/);
    assert.match(await cmd(['quiet', 'off'], { isOwner: true }), /over/);
    assert.equal(state.isQuiet(G), false);
});


test('.chatbot memory: what she personally remembers about YOU, not the group', async () => {
    reset();
    memStore.clear();
    assert.match(await cmd(['memory']), /Nothing yet/);
    memStore.set('nyra|111@s.whatsapp.net', [{ role: 'user', content: 'my name is Arthur' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'i love football' }]);
    const out = await cmd(['memory']);
    assert.match(out, /ʀᴇᴍᴇᴍʙᴇʀꜱ ᴀʙᴏᴜᴛ ʏᴏᴜ/);
    assert.match(out, /Bond: \*neutral\* \(12\)/);
    assert.match(out, /You like football/);
    completeOut = '';
    assert.match(await cmd(['memory']), /You said: "i love football"/);
    completeOut = '- You like football.\n- You call yourself Arthur.';
});

test('.chatbot reset: forgets you AND what the group notes / recent chat say about you, not other people', async () => {
    reset();
    memStore.clear(); forgotten.length = 0;
    groupMemory._test.reset();
    groupChat.clear(G);
    memStore.set('nyra|111@s.whatsapp.net', [{ role: 'user', content: "hey I'm Arthur" }]);
    seedNotes('nyra', 'Arthur is clueless and keeps asking for help. Femi is always late. Lil Art loves football.');
    groupChat.observe(G, 'Lil Art', 'hello there', '111@s.whatsapp.net');
    groupChat.observe(G, 'Femi', 'yo', '222@s.whatsapp.net');
    const out = await cmd(['reset'], { pushName: 'Lil Art' });
    assert.match(out, /forgotten you/);
    assert.match(out, /in this group is gone too/);
    assert.deepEqual(forgotten, ['nyra|111@s.whatsapp.net']);
    const notes = groupMemory.getNotes('nyra', G);
    assert.ok(!/Arthur|Lil Art/.test(notes), notes);
    assert.match(notes, /Femi is always late/);
    assert.deepEqual(groupChat.recent(G, 10), ['Femi: yo']);
});
