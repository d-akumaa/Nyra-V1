'use strict';
/**
 * Extra "give me a direct audio link" sources for .play, tried after yt-dlp fails (ideas from a friend's bot).
 * Each finder returns a URL string or null and never throws; plugins/play.js downloads and validates the file.
 *
 *   Piped      open-source YouTube front end; PIPED_INSTANCES=a,b,c overrides the list, PLAY_PIPED=off disables
 *   RapidAPI   "YouTube MP3" (youtube-mp36): set RAPIDAPI_KEY (free plan ~500 songs/month), RAPIDAPI_HOST optional
 *   Custom     PLAY_API_URL=https://host/path?url={url}&q={query}  (JSON with a link in url/download/result)
 */
const http = require('./http');

const H = { 'User-Agent': 'Mozilla/5.0' };
const DEFAULT_PIPED = ['https://pipedapi.kavin.rocks', 'https://pipedapi.adminforge.de', 'https://api.piped.private.coffee', 'https://pipedapi.r4fo.com'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The first promise factory to resolve with a truthy value; null when all fail or come back empty. */
function firstTruthy(tasks) {
    return new Promise(resolve => {
        let left = tasks.length, done = false;
        if (!left) return resolve(null);
        const miss = () => { if (!done && --left === 0) resolve(null); };
        for (const t of tasks) {
            Promise.resolve().then(t).then(v => { if (!done && v) { done = true; resolve(v); } else miss(); }, miss);
        }
    });
}

/** Best audio-only stream from a Piped /streams reply (m4a first, then highest bitrate). */
function bestPipedStream(data) {
    const list = (data?.audioStreams || []).filter(x => x?.url && /audio\/(mp4|mpeg|webm)/i.test(x.mimeType || ''));
    list.sort((x, y) => (/mp4/i.test(y.mimeType) - /mp4/i.test(x.mimeType)) || ((y.bitrate || 0) - (x.bitrate || 0)));
    return list[0]?.url || null;
}

async function piped(videoId, env = process.env) {
    if (!videoId || String(env.PLAY_PIPED || 'on').toLowerCase() === 'off') return null;
    const bases = String(env.PIPED_INSTANCES || '').split(',').map(x => x.trim()).filter(Boolean);
    return firstTruthy((bases.length ? bases : DEFAULT_PIPED).map(base => async () => {
        const r = await http.get(`${base.replace(/\/$/, '')}/streams/${videoId}`, { timeout: 10000, validateStatus: () => true, headers: H });
        return bestPipedStream(r.data);
    }));
}

async function rapid(videoId, env = process.env) {
    if (!env.RAPIDAPI_KEY || !videoId) return null;
    const host = env.RAPIDAPI_HOST || 'youtube-mp36.p.rapidapi.com';
    try {
        for (let i = 0; i < 6; i++) {
            const r = await http.get(`https://${host}/dl`, { params: { id: videoId }, timeout: 20000, validateStatus: () => true,
                headers: { 'x-rapidapi-key': env.RAPIDAPI_KEY, 'x-rapidapi-host': host } });
            if (r.data?.link) return r.data.link;
            if (r.data?.status !== 'processing') { console.log(`[PLAY] rapidapi: ${r.data?.status || r.status} ${r.data?.msg || ''}`); return null; }
            await sleep(2500);
        }
    } catch (e) { console.log(`[PLAY] rapidapi failed: ${e.message}`); }
    return null;
}

async function custom(url, query, env = process.env) {
    if (!env.PLAY_API_URL) return null;
    try {
        const u = env.PLAY_API_URL.replace('{url}', encodeURIComponent(url)).replace('{query}', encodeURIComponent(query || ''));
        const d = (await http.get(u, { timeout: 20000, validateStatus: () => true, headers: H })).data;
        const l = d?.url || d?.download || d?.link || d?.data?.url || d?.data?.download || d?.result?.url || d?.result?.download || (typeof d?.result === 'string' ? d.result : null);
        return typeof l === 'string' && /^https?:/.test(l) ? l : null;
    } catch (e) { console.log(`[PLAY] custom api failed: ${e.message}`); return null; }
}

/** All extra sources at once -> [{ api, link, key }] for the ones that produced a link. */
async function extraLinks({ videoId, url, query }, env = process.env) {
    const found = await Promise.all([
        ['custom', () => custom(url, query, env)],
        ['rapidapi', () => rapid(videoId, env)],
        ['piped', () => piped(videoId, env)]
    ].map(async ([name, fn]) => {
        try { const link = await fn(); return link ? { api: `extra://${name}`, link, key: `extra:${name}` } : null; } catch { return null; }
    }));
    return found.filter(Boolean);
}

module.exports = { extraLinks, piped, rapid, custom, firstTruthy, bestPipedStream };
