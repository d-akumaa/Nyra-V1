const test = require('node:test');
const assert = require('node:assert');
const ts = require('../utils/tiktokSearch');

const reply = data => ({ get: async (url, o) => { reply.last = { url, get: true, o }; return { status: 200, data }; }, post: async (url, body, o) => { reply.last = { url, body: String(body), o }; return { status: 200, data }; } });
const sample = { code: 0, data: { videos: [
    { video_id: '1', title: '  funny   cat  ', play: '/video/media/play/1.mp4', hdplay: 'https://cdn/1hd.mp4', play_count: 1250000, digg_count: 3400, duration: 75, author: { unique_id: 'catguy' } },
    { video_id: '2', title: 'slideshow', images: ['a', 'b'], play: 'x' },
    { video_id: '3', title: 'no media' },
    { video_id: '4', title: 'ok', play: 'https://cdn/4.mp4', play_count: 12, duration: 9, author: { unique_id: 'b' } }] } };

test('search maps results, drops slideshows and broken rows, makes links absolute', async () => {
    ts._test.noGap();
    const r = await ts.search('funny cats', { http: reply(sample), env: {} });
    assert.deepStrictEqual(r.map(x => x.id), ['1', '4']);
    assert.equal(r[0].title, 'funny cat');
    assert.equal(r[0].url, 'https://www.tikwm.com/video/media/play/1.mp4');
    assert.equal(r[0].hd, 'https://cdn/1hd.mp4');
    assert.match(reply.last.body, /keywords=funny\+cats/);
    assert.equal(reply.last.url, 'https://www.tikwm.com/api/feed/search');
});

test('host can be overridden; rate limits and errors are labelled; empty query refused', async () => {
    ts._test.noGap();
    await ts.search('x', { http: reply(sample), env: { TIKTOK_SEARCH_BASE: 'https://mirror.example/' } });
    assert.equal(reply.last.url, 'https://mirror.example/api/feed/search');
    ts._test.noGap();
    await assert.rejects(ts.search('x', { http: reply({ code: -1, msg: 'Free Api Limit: 1 request/second.' }), env: {} }), e => e.kind === 'ratelimit');
    ts._test.noGap();
    await assert.rejects(ts.search('x', { http: reply({ code: -1, msg: 'boom' }), env: {} }), e => e.kind === 'other');
    await assert.rejects(ts.search('  ', { http: reply(sample) }), /empty/);
});

test('format shows numbered rows with counts and the pick hint; pick list expires', () => {
    const rows = [{ title: 'funny cat', author: 'catguy', plays: 1250000, likes: 3400, seconds: 75 }, { title: '', author: 'b', plays: 12, likes: 0, seconds: 9 }];
    const t = ts.format('cats', rows, '.');
    assert.match(t, /\*1\.\* funny cat/); assert.match(t, /▶ 1\.3M · ❤ 3\.4K · 1:15/); assert.match(t, /\(no caption\)/); assert.match(t, /Reply to this message with a number/);
    let clock = 1000; ts._test.setClock(() => clock);
    ts.remember('k', rows);
    assert.equal(ts.recall('k', 2).author, 'b'); assert.equal(ts.recall('k', 3), null); assert.equal(ts.recall('nope', 1), null);
    clock += 11 * 60 * 1000;
    assert.equal(ts.recall('k', 1), null);
});

test('a 403 on the main host falls through to GET, then to a mirror; total failure reports status and host', async () => {
    const calls = [];
    const http = {
        post: async (u) => { calls.push('POST ' + u); return { status: 403, data: '<html>Just a moment...</html>' }; },
        get: async (u) => { calls.push('GET ' + u); return u.includes('mirror') ? { status: 200, data: sample } : { status: 403, data: 'blocked' }; }
    };
    ts._test.noGap();
    const r = await ts.search('x', { http, env: { TIKTOK_SEARCH_FALLBACKS: 'https://mirror.example' } });
    assert.equal(r.length, 2);
    assert.deepStrictEqual(calls.map(c => c.split(' ')[0]), ['POST', 'GET', 'POST', 'GET'].slice(0, calls.length));
    assert.ok(calls.some(c => c.includes('mirror.example')));
    ts._test.noGap();
    await assert.rejects(ts.search('x', { http: { post: async () => ({ status: 403, data: 'nope' }), get: async () => ({ status: 403, data: 'nope' }) }, env: {} }), /HTTP 403\) at https:\/\/www\.tikwm\.com/);
});

test('with a relay host: tikwm links are rewritten to it and the key is sent on search and download', async () => {
    const env = { TIKTOK_SEARCH_BASE: 'https://relay.example.workers.dev', TIKTOK_SEARCH_KEY: 'sekret' };
    let seen;
    const http = { post: async (u, b, o) => { seen = o.headers; return { status: 200, data: { code: 0, data: { videos: [
        { video_id: '1', play: 'https://www.tikwm.com/video/media/play/1.mp4', hdplay: 'https://cdn.other/1.mp4', author: { unique_id: 'a' } }] } } }; } };
    ts._test.noGap();
    const [r] = await ts.search('x', { http, env });
    assert.equal(seen['x-key'], 'sekret');
    assert.equal(r.url, 'https://relay.example.workers.dev/video/media/play/1.mp4');
    assert.equal(r.hd, 'https://cdn.other/1.mp4');
    assert.equal(ts.downloadHeaders(r.url, env)['x-key'], 'sekret');
    assert.equal(ts.downloadHeaders(r.hd, env)['x-key'], undefined, 'the key must not leak to other hosts');
});
