'use strict';
// Engine <-> key pool integration, with a scripted fake HTTP layer (no network): node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-engine-'));
process.env.CHATBOT_MEMORY_FILE = path.join(tmp, 'memory.json');
process.env.GROQ_API_KEYS = 'keyA,keyB';
process.env.GROQ_MODELS = 'm1,m2';
delete process.env.GROQ_API_KEY;
delete process.env.OPENROUTER_API_KEY;
delete process.env.CHATBOT_KEYLESS;

const root = path.join(__dirname, '..');
const resolve = p => require.resolve(path.join(root, p));

// ── fake HTTP ──
const calls = [];
let handler = () => { throw new Error('no handler'); };
require.cache[resolve('utils/http.js')] = {
    id: resolve('utils/http.js'), filename: resolve('utils/http.js'), loaded: true,
    exports: {
        post: async (url, body, cfg) => {
            const c = { url, model: body.model, key: String(cfg.headers.Authorization || '').replace('Bearer ', ''), n: calls.length };
            calls.push(c);
            return handler(c, body);
        }
    }
};
const ok = text => ({ data: { choices: [{ message: { content: text } }] } });
const fail = (status, headers = {}, message = 'nope') => {
    const e = new Error('http ' + status);
    e.response = { status, headers, data: { error: { message } } };
    return e;
};

const personas = require(resolve('utils/chatbot/personas.js'));
/** A fresh engine (and a fresh key pool) per test. */
function freshEngine() {
    delete require.cache[resolve('utils/chatbot/engine.js')];
    delete require.cache[resolve('utils/chatbot/keypool.js')];
    calls.length = 0;
    return require(resolve('utils/chatbot/engine.js'));
}
let u = 0;
const ask = (engine, persona = 'nyra', text = 'hi') => engine.replyFull(persona, engine.userKey(persona, `user${++u}@s.whatsapp.net`), text, {});

test('requests rotate across Groq keys: A, B, A', async () => {
    const engine = freshEngine();
    handler = () => ok('hey there');
    for (let i = 0; i < 3; i++) assert.equal((await ask(engine)).error, undefined);
    assert.deepEqual(calls.map(c => `${c.key}/${c.model}`), ['keyA/m1', 'keyB/m1', 'keyA/m1']);
    assert.ok(calls.every(c => c.url.includes('groq')));
});

test('a rate-limited key falls over to the other one, then rests and is left alone', async () => {
    const engine = freshEngine();
    handler = c => (c.key === 'keyA' && c.model === 'm1') ? (() => { throw fail(429, { 'retry-after': '120' }); })() : ok('hey there');
    for (let i = 0; i < 4; i++) {
        const out = await ask(engine);
        assert.equal(out.error, undefined, `request ${i + 1} should still be answered`);
    }
    assert.equal(calls.filter(c => c.key === 'keyA' && c.model === 'm1').length, 1, 'keyA/m1 tried once, then rested');
    assert.ok(calls.every(c => !(c.key === 'keyA' && c.model === 'm2') || false), 'keyA/m2 is never needed while keyB/m1 works');
});

test('a rejected key (401) is dropped, the other key keeps answering', async () => {
    const engine = freshEngine();
    handler = c => { if (c.key === 'keyA') throw fail(401, {}, 'invalid api key'); return ok('hey there'); };
    for (let i = 0; i < 4; i++) assert.equal((await ask(engine)).error, undefined);
    assert.equal(calls.filter(c => c.key === 'keyA').length, 1, 'keyA tried once, then skipped');
});

test('everything rate limited: themed brain-capacity line, no keyless fallback, no hammering', async () => {
    const engine = freshEngine();
    handler = () => { throw fail(429, { 'retry-after': '30' }); };
    const out = await ask(engine, 'nyra');
    assert.equal(out.error, true);
    assert.equal(out.capacity, true);
    assert.ok(personas.CAPACITY.nyra.includes(out.text), 'uses Nyra\'s own line');
    assert.equal(calls.length, 4, 'two keys x two models, each tried once');
    assert.ok(calls.every(c => c.url.includes('groq')), 'Pollinations is not used when keys are configured');

    const before = calls.length;
    const again = await ask(engine, 'nyra');
    assert.equal(again.capacity, true);
    assert.ok(personas.CAPACITY.nyra.includes(again.text));
    assert.equal(calls.length, before, 'while every key rests, no requests are sent at all');
});

test('a plain outage is NOT dressed up as "brain capacity"', async () => {
    const engine = freshEngine();
    handler = () => { throw fail(503, {}, 'service unavailable'); };
    const out = await ask(engine);
    assert.equal(out.error, true);
    assert.equal(out.capacity, undefined);
    assert.equal(out.text, engine.SOFT_ERROR);
});

test('a profane draft whose rewrite fails is masked, never sent as written', async () => {
    const engine = freshEngine();
    handler = c => { if (c.n === 0) return ok('this is shit honestly'); throw fail(429, { 'retry-after': '30' }); };
    const out = await ask(engine);
    assert.equal(out.error, undefined);
    assert.doesNotMatch(out.text, /shit/i);
    assert.ok(out.text.length > 0);
});

test('a draft that invented shared history, when its rewrite fails, is dropped', async () => {
    const engine = freshEngine();
    handler = c => { if (c.n === 0) return ok('at the inn we talked about it all night'); throw fail(429, { 'retry-after': '30' }); };
    const out = await ask(engine);
    assert.equal(out.error, true);
    assert.equal(out.capacity, true);
    assert.doesNotMatch(out.text, /inn/i);
});

test('no keys at all: the keyless fallback still answers (zero-config start)', async () => {
    const saved = process.env.GROQ_API_KEYS;
    delete process.env.GROQ_API_KEYS;
    try {
        const engine = freshEngine();
        handler = () => ok('hello from the free one');
        const out = await ask(engine);
        assert.equal(out.error, undefined);
        assert.ok(calls.length === 1 && calls[0].url.includes('pollinations'));
    } finally { process.env.GROQ_API_KEYS = saved; }
});

// ── tool requests ([[do: ...]]) ──
test('a [[do: ...]] request comes back as out.action; the tool list goes in the prompt but never into memory', async () => {
    const engine = freshEngine();
    let lastBody;
    handler = (c, body) => { lastBody = body; return ok('on it~ [[mood:happy do: play soft and wet]]'); };
    const key = engine.userKey('nyra', 'tooluser@s.whatsapp.net');
    const out = await engine.replyFull('nyra', key, 'play soft and wet', { toolBlock: '[TOOLBLOCK-MARK]' });
    assert.equal(out.error, undefined);
    assert.equal(out.text, 'on it~');
    assert.equal(out.action, 'play soft and wet');
    assert.match(lastBody.messages.at(-1).content, /TOOLBLOCK-MARK/);
    assert.ok(engine.recall(key).every(m => !m.content.includes('TOOLBLOCK-MARK')), 'the tool list is not remembered');

    await engine.replyFull('nyra', engine.userKey('nyra', 'plain@s.whatsapp.net'), 'hello there', {});
    assert.doesNotMatch(lastBody.messages.at(-1).content, /TOOLBLOCK-MARK/);
});

test('a reply that is only an action is not an error', async () => {
    const engine = freshEngine();
    handler = () => ok('[[do: play x]]');
    const out = await ask(engine);
    assert.equal(out.error, undefined);
    assert.equal(out.text, '');
    assert.equal(out.action, 'play x');
});

test('an action that came with a flagged draft is dropped when the rewrite fails', async () => {
    const engine = freshEngine();
    handler = c => { if (c.n === 0) return ok('this is shit [[do: play x]]'); throw fail(429, { 'retry-after': '30' }); };
    const out = await ask(engine);
    assert.equal(out.action, null);
    assert.doesNotMatch(out.text, /shit/i);
});
