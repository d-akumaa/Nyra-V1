const test = require('node:test');
const assert = require('node:assert');
const rev = require('../utils/reverseImage');
const song = require('../utils/songId');
const up = require('../utils/publicUpload');
const mi = require('../utils/mediaIn');

const fakeHttp = routes => ({
    get: async (url, o) => { const k = Object.keys(routes).find(x => url.includes(x)); if (!k) throw new Error('no route ' + url); return routes[k](o); },
    post: async (url, body, o) => { const k = Object.keys(routes).find(x => url.includes(x)); if (!k) throw new Error('no route ' + url); return routes[k](o, body); }
});
const ok = data => async () => ({ status: 200, data });

test('lens: SerpAPI web matches + best guess, formatted for WhatsApp', async () => {
    const http = fakeHttp({
        'serpapi.com': async o => { assert.equal(o.params.engine, 'google_lens'); return { status: 200, data: { knowledge_graph: [{ title: 'Eiffel Tower' }],
            visual_matches: [{ title: 'Eiffel Tower - Wikipedia', source: 'Wikipedia', link: 'https://w/x' }, { title: 'no link' }] } }; },
        'api.trace.moe': ok({ result: [] })
    });
    const r = await rev.find('https://img/u.jpg', { http, env: { SERPAPI_KEY: 'k' } });
    assert.equal(r.best, 'Eiffel Tower'); assert.equal(r.web.length, 1);
    const t = rev.format(r);
    assert.match(t, /Looks like:\* Eiffel Tower/); assert.match(t, /https:\/\/w\/x/);
});

test('lens: anime scene needs high similarity; SauceNAO ignores weak matches; no keys still runs trace.moe', async () => {
    const http = fakeHttp({
        'api.trace.moe': ok({ result: [{ similarity: 0.97, episode: 5, from: 125, anilist: { id: 9, title: { english: 'Frieren' } } }] }),
        'saucenao.com': ok({ results: [{ header: { similarity: '91.2' }, data: { title: 'Cool art', ext_urls: ['https://pixiv/1'] } }, { header: { similarity: '40' }, data: { title: 'weak' } }] })
    });
    const r = await rev.find('u', { http, env: { SAUCENAO_KEY: 'k' } });
    assert.equal(r.anime.title, 'Frieren'); assert.equal(r.anime.at, '2:05'); assert.equal(r.art.length, 1);
    const none = await rev.find('u', { http: fakeHttp({ 'api.trace.moe': ok({ result: [{ similarity: 0.5 }] }) }), env: {} });
    assert.equal(rev.format(none), ''); assert.equal(none.used.length, 0);
});

test('lens: a failing provider is recorded, not thrown', async () => {
    const http = fakeHttp({ 'serpapi.com': async () => ({ status: 429, data: { error: 'limit' } }), 'api.trace.moe': ok({ result: [] }) });
    const r = await rev.find('u', { http, env: { SERPAPI_KEY: 'k' } });
    assert.ok(r.errors.some(e => /google lens/.test(e)));
});

test('shazam: needs a token, maps AudD result, returns null for no match', async () => {
    await assert.rejects(song.identify(Buffer.from('x'), { env: {} }), /AUDD_API_TOKEN/);
    const hit = fakeHttp({ 'audd.io': ok({ status: 'success', result: { title: 'Faded', artist: 'Alan Walker', album: 'Different World', release_date: '2018-12-14',
        spotify: { external_urls: { spotify: 'https://open.spotify.com/t/1' } } } }) });
    const s = await song.identify(Buffer.from('x'), { http: hit, env: { AUDD_API_TOKEN: 't' } });
    assert.deepStrictEqual([s.title, s.artist, s.year, s.links[0]], ['Faded', 'Alan Walker', '2018', 'https://open.spotify.com/t/1']);
    assert.equal(await song.identify(Buffer.from('x'), { http: fakeHttp({ 'audd.io': ok({ status: 'success', result: null }) }), env: { AUDD_API_TOKEN: 't' } }), null);
    await assert.rejects(song.identify(Buffer.from('x'), { http: fakeHttp({ 'audd.io': ok({ status: 'error', error: { error_message: 'bad token' } }) }), env: { AUDD_API_TOKEN: 't' } }), /bad token/);
});

test('upload: falls through hosts until one gives a URL', async () => {
    const hosts = [{ name: 'a', run: async () => { throw new Error('down'); } }, { name: 'b', run: async () => 'not a url' }, { name: 'c', run: async () => 'https://c/x.jpg' }];
    assert.equal(await up.upload(Buffer.from('x'), {}, { http: {}, hosts }), 'https://c/x.jpg');
    await assert.rejects(up.upload(Buffer.from('x'), {}, { http: {}, hosts: [hosts[0]] }), /no upload host/);
});

test('findMedia looks at the message first, then what it replies to', () => {
    const quoted = { message: { imageMessage: { id: 1 } } };
    assert.equal(mi.findMedia({ message: {}, quoted }, ['image', 'video']).kind, 'image');
    assert.equal(mi.findMedia({ message: { videoMessage: {} }, quoted }, ['image', 'video']).kind, 'image' === 'x' ? '' : 'video');
    assert.equal(mi.findMedia({ message: { conversation: 'hi' } }, ['image']), null);
});
