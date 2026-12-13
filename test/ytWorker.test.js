'use strict';
// yt-worker server + client + the ytdlp.js hook, over a real local socket with a stubbed yt-dlp (no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const nodeHttp = require('http');
const path = require('path');

const root = path.join(__dirname, '..');
// utils/ytdlp.js pulls in axios through ./http; stub it so these tests run without node_modules
const httpPath = require.resolve(path.join(root, 'utils/http.js'));
require.cache[httpPath] = { id: httpPath, filename: httpPath, loaded: true, exports: { get: async () => { throw new Error('no network in tests'); }, post: async () => { throw new Error('no network in tests'); } } };

const { createServer, cleanUrl, sameKey } = require('../yt-worker/server');
const client = require('../utils/ytWorker');

const KEY = 'secret-key-123';
const calls = [];
let next = null;                                  // what the stub yt-dlp does next
const stub = {
    isBlocked: () => false,
    downloadAudio: async (url, o) => { calls.push(['audio', url, o]); if (next) throw next; return { buffer: Buffer.alloc(20000, 1), title: 'Song ♪ Title', mimetype: 'audio/mp4' }; },
    downloadVideo: async (url, o) => { calls.push(['video', url, o]); if (next) throw next; return { buffer: Buffer.alloc(30000, 2), title: 'Clip', mimetype: 'video/mp4' }; },
    search: async (q, n) => { calls.push(['search', q, n]); if (next) throw next; return [{ videoId: 'abcdefghijk', title: 'T', url: 'https://www.youtube.com/watch?v=abcdefghijk', author: { name: 'A' } }]; }
};

// a tiny axios-shaped GET over node's http (the real client uses axios)
const nodeGet = (url, { params = {}, headers = {}, responseType }) => new Promise((resolve, reject) => {
    const u = new URL(url);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
    nodeHttp.get(u, { headers }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
            const raw = Buffer.concat(chunks);
            const wantJson = responseType !== 'arraybuffer' && /json/.test(res.headers['content-type'] || '');
            const data = wantJson ? JSON.parse(raw.toString()) : raw;
            if (res.statusCode >= 400) return reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { response: { status: res.statusCode, data, headers: res.headers } }));
            resolve({ status: res.statusCode, data, headers: res.headers });
        });
    }).on('error', e => reject(Object.assign(e, { code: e.code || 'ECONNREFUSED' })));
});

let server, base;
test.before(async () => {
    server = createServer({ ytdlp: stub, key: KEY, maxConcurrent: 1, log: () => {} });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
    client._test.setClient({ get: nodeGet });
});
test.after(() => server.close());
const env = () => ({ YT_WORKER_URL: base + '/', YT_WORKER_KEY: KEY });
const reset = () => { calls.length = 0; next = null; client._test.reset(); };

test('cleanUrl: only YouTube links', () => {
    assert.ok(cleanUrl('https://www.youtube.com/watch?v=abcdefghijk'));
    assert.ok(cleanUrl('https://youtu.be/abcdefghijk'));
    assert.ok(cleanUrl('https://music.youtube.com/watch?v=abcdefghijk'));
    assert.equal(cleanUrl('https://evil.com/watch?v=abc'), null);
    assert.equal(cleanUrl('https://youtube.com.evil.com/x'), null);
    assert.equal(cleanUrl('file:///etc/passwd'), null);
    assert.equal(cleanUrl('not a url'), null);
    assert.equal(sameKey('a', 'a'), true);
    assert.equal(sameKey('a', 'b'), false);
    assert.equal(sameKey(undefined, 'b'), false);
});

test('server: /health is open, everything else needs the key', async () => {
    reset();
    assert.equal((await nodeGet(base + '/health', {})).data.ok, true);
    await assert.rejects(nodeGet(base + '/status', {}), e => e.response.status === 401);
    await assert.rejects(nodeGet(base + '/audio?url=x', { headers: { 'x-api-key': 'wrong' } }), e => e.response.status === 401);
    const ok = await nodeGet(base + '/status', { headers: { 'x-api-key': KEY } });
    assert.equal(ok.data.ok, true);
    assert.equal(calls.length, 0);
});

test('client -> server: audio, video and search round trip', async () => {
    reset();
    const a = await client.downloadAudio('https://youtu.be/abcdefghijk', { maxBytes: 5 * 1024 * 1024 }, env());
    assert.equal(a.buffer.length, 20000);
    assert.equal(a.title, 'Song ♪ Title');
    assert.equal(a.mimetype, 'audio/mp4');
    assert.equal(calls[0][2].maxBytes, 5 * 1024 * 1024);
    const v = await client.downloadVideo('https://youtu.be/abcdefghijk', { maxBytes: 50 * 1024 * 1024, maxHeight: 480 }, env());
    assert.equal(v.buffer.length, 30000);
    assert.equal(calls[1][2].maxHeight, 480);
    const s = await client.search('lofi', 3, env());
    assert.equal(s[0].videoId, 'abcdefghijk');
    assert.deepEqual(calls[2], ['search', 'lofi', 3]);
});

test('errors keep their kind across the wire; only real failures rest the worker', async () => {
    reset();
    next = Object.assign(new Error('Video unavailable'), { kind: 'unavailable' });
    await assert.rejects(client.downloadAudio('https://youtu.be/abcdefghijk', {}, env()), e => e.kind === 'unavailable');
    assert.equal(client._test.isDown(), false, 'a private video says nothing about the worker');
    next = Object.assign(new Error('too big'), { kind: 'toolarge' });
    await assert.rejects(client.downloadAudio('https://youtu.be/abcdefghijk', {}, env()), e => e.kind === 'toolarge');
    next = Object.assign(new Error('Sign in to confirm'), { kind: 'bot' });
    await assert.rejects(client.downloadAudio('https://youtu.be/abcdefghijk', {}, env()), e => e.kind === 'bot');
    assert.equal(client._test.isDown(), true, 'bot-blocked worker rests');
    assert.equal(client.usable(env()), false);
});

test('server: refuses non-YouTube links, wrong key (client side), and answers busy when full', async () => {
    reset();
    await assert.rejects(nodeGet(base + '/audio?url=' + encodeURIComponent('https://evil.com/x'), { headers: { 'x-api-key': KEY } }), e => e.response.status === 400);
    assert.equal(calls.length, 0);
    await assert.rejects(client.downloadAudio('https://youtu.be/abcdefghijk', {}, { YT_WORKER_URL: base, YT_WORKER_KEY: 'nope' }), e => e.auth === true);
    // busy: hold the only slot
    reset();
    let release; const hold = new Promise(r => { release = r; });
    const realAudio = stub.downloadAudio;
    stub.downloadAudio = async () => { await hold; return { buffer: Buffer.alloc(20000), title: 't', mimetype: 'audio/mp4' }; };
    try {
        const first = client.downloadAudio('https://youtu.be/abcdefghijk', {}, env());
        await new Promise(r => setTimeout(r, 50));
        await assert.rejects(client.downloadAudio('https://youtu.be/abcdefghijk', {}, env()), e => e.kind === 'busy');
        assert.equal(client._test.isDown(), false, 'busy is not a health problem');
        release();
        assert.equal((await first).buffer.length, 20000);
    } finally { stub.downloadAudio = realAudio; }
});

test('an unreachable worker rests for a minute, then is retried', async () => {
    reset();
    let t = 1_000_000; client._test.setClock(() => t);
    const dead = { YT_WORKER_URL: 'http://127.0.0.1:1', YT_WORKER_KEY: KEY };
    await assert.rejects(client.downloadAudio('https://youtu.be/abcdefghijk', {}, dead), e => e.unreachable === true);
    assert.equal(client.usable(dead), false);
    t += 61_000;
    assert.equal(client.usable(dead), true);
    client._test.setClock(null);
});

test('config: needs both URL and key; mode defaults to first', () => {
    assert.equal(client.configured({}), false);
    assert.equal(client.configured({ YT_WORKER_URL: 'http://x' }), false);
    assert.equal(client.configured({ YT_WORKER_URL: 'http://x', YT_WORKER_KEY: 'k' }), true);
    assert.equal(client.mode({}), 'first');
    assert.equal(client.mode({ YT_WORKER_MODE: 'ONLY' }), 'only');
    assert.equal(client.mode({ YT_WORKER_MODE: 'weird' }), 'first');
});

// ── the ytdlp.js hook ──
test('ytdlp.withWorker: worker first, local fallback, final errors never retried, no worker = local only', async () => {
    const ytdlp = require('../utils/ytdlp');
    const { withWorker } = ytdlp._internals;
    const saved = { u: process.env.YT_WORKER_URL, k: process.env.YT_WORKER_KEY, m: process.env.YT_WORKER_MODE };
    const trace = [];
    const W = (r, e) => async () => { trace.push('w'); if (e) throw e; return r; };
    const L = (r, e) => async () => { trace.push('l'); if (e) throw e; return r; };
    try {
        delete process.env.YT_WORKER_URL; delete process.env.YT_WORKER_KEY; delete process.env.YT_WORKER_MODE;
        assert.equal(await withWorker(W('w'), L('l')), 'l');
        assert.deepEqual(trace.splice(0), ['l'], 'no worker configured: local only');

        process.env.YT_WORKER_URL = base; process.env.YT_WORKER_KEY = KEY; client._test.reset();
        assert.equal(await withWorker(W('w'), L('l')), 'w');
        assert.deepEqual(trace.splice(0), ['w']);
        assert.equal(await withWorker(W(null, Object.assign(new Error('x'), { kind: 'other' })), L('l')), 'l');
        assert.deepEqual(trace.splice(0), ['w', 'l'], 'worker failed, local answers');
        await assert.rejects(withWorker(W(null, Object.assign(new Error('private'), { kind: 'unavailable' })), L('l')), e => e.kind === 'unavailable');
        assert.deepEqual(trace.splice(0), ['w'], 'a private video is final, local is not asked');

        process.env.YT_WORKER_MODE = 'only';
        await assert.rejects(withWorker(W(null, Object.assign(new Error('down'), { kind: 'other' })), L('l')), /down/);
        assert.deepEqual(trace.splice(0), ['w']);

        process.env.YT_WORKER_MODE = 'fallback'; client._test.reset();
        assert.equal(await withWorker(W('w'), L('l')), 'l');
        assert.deepEqual(trace.splice(0), ['l']);
        assert.equal(await withWorker(W('w'), L(null, Object.assign(new Error('blocked'), { kind: 'bot' }))), 'w');
        assert.deepEqual(trace.splice(0), ['l', 'w'], 'local blocked, worker answers');
        await assert.rejects(withWorker(W('w'), L(null, Object.assign(new Error('private'), { kind: 'unavailable' }))), e => e.kind === 'unavailable');
        assert.deepEqual(trace.splice(0), ['l']);
    } finally {
        for (const [k, v] of [['YT_WORKER_URL', saved.u], ['YT_WORKER_KEY', saved.k], ['YT_WORKER_MODE', saved.m]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        client._test.reset();
    }
});
