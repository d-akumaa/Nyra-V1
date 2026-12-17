const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const path = require('path');

// utils/http.js pulls in axios, which isn't installed in every checkout: stub it with a scripted client.
const httpPath = path.join(__dirname, '..', 'utils', 'http.js');
let script = async () => ({ data: {}, status: 200 });
require.cache[httpPath] = { id: httpPath, filename: httpPath, loaded: true, exports: { get: (...a) => script(...a) } };
const pl = require('../utils/playLinks');

test('bestPipedStream prefers m4a, then bitrate, ignores video-only', () => {
    const data = { audioStreams: [
        { url: 'a', mimeType: 'audio/webm', bitrate: 160000 },
        { url: 'b', mimeType: 'audio/mp4', bitrate: 48000 },
        { url: 'c', mimeType: 'audio/mp4', bitrate: 128000 },
        { url: 'd', mimeType: 'video/mp4', bitrate: 999999 }, { mimeType: 'audio/mp4' }] };
    assert.equal(pl.bestPipedStream(data), 'c');
    assert.equal(pl.bestPipedStream({}), null);
});

test('firstTruthy returns the first real answer and null when all miss', async () => {
    assert.equal(await pl.firstTruthy([async () => { throw new Error('x'); }, async () => null, async () => 'ok']), 'ok');
    assert.equal(await pl.firstTruthy([async () => null, async () => { throw new Error('x'); }]), null);
    assert.equal(await pl.firstTruthy([]), null);
});

test('piped uses the first instance that answers; off switch and missing id give null', async () => {
    script = async url => url.startsWith('https://dead') ? { data: {}, status: 500 } : { data: { audioStreams: [{ url: 'https://s/a.m4a', mimeType: 'audio/mp4', bitrate: 1 }] } };
    assert.equal(await pl.piped('abc', { PIPED_INSTANCES: 'https://dead.example, https://live.example' }), 'https://s/a.m4a');
    assert.equal(await pl.piped('abc', { PLAY_PIPED: 'off' }), null);
    assert.equal(await pl.piped('', {}), null);
});

test('rapid needs a key; custom fills {url} and {query} and reads a link', async () => {
    assert.equal(await pl.rapid('abc', {}), null);
    script = async () => ({ data: { link: 'https://dl/x.mp3' } });
    assert.equal(await pl.rapid('abc', { RAPIDAPI_KEY: 'k' }), 'https://dl/x.mp3');
    let seen;
    script = async u => { seen = u; return { data: { result: { download: 'https://dl/y.mp3' } } }; };
    assert.equal(await pl.custom('https://youtu.be/abc', 'faded', { PLAY_API_URL: 'https://h/p?url={url}&q={query}' }), 'https://dl/y.mp3');
    assert.ok(seen.includes(encodeURIComponent('https://youtu.be/abc')) && seen.includes('q=faded'));
    assert.equal(await pl.custom('u', 'q', {}), null);
});

test('extraLinks collects only sources that produced a link and never throws', async () => {
    script = async u => { if (u.includes('piped')) return { data: { audioStreams: [{ url: 'https://s/p.m4a', mimeType: 'audio/mp4' }] } }; throw new Error('down'); };
    const r = await pl.extraLinks({ videoId: 'abc', url: 'u', query: 'q' }, { PIPED_INSTANCES: 'https://piped.example', RAPIDAPI_KEY: 'k' });
    assert.deepStrictEqual(r.map(x => x.api), ['extra://piped']);
});
