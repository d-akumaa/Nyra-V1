'use strict';
/**
 * Client for yt-worker (see yt-worker/server.js): lets the bot do its YouTube downloading on another machine
 * whose IP YouTube still accepts.
 *
 *   YT_WORKER_URL   e.g. https://nyra-yt.example.com   (no trailing slash needed)
 *   YT_WORKER_KEY   the worker's WORKER_KEY
 *   YT_WORKER_MODE  first (default): worker first, then this machine's own yt-dlp
 *                   fallback:        this machine first, the worker only when that fails
 *                   only:            never use this machine's yt-dlp
 *
 * Errors carry the same `kind` as utils/ytdlp.js so plugins react identically. kind 'unavailable' (private /
 * removed video) and 'toolarge' are final answers; anything else lets the caller fall back. A worker that is
 * unreachable or erroring is skipped for a minute so a dead worker never slows every request.
 */
const DOWN_MS = 60 * 1000;
let downUntil = 0;
let now = () => Date.now();
let client = null;                                   // the shared axios client, loaded on first use
const getClient = () => client || (client = require('./http'));

const url = (env = process.env) => String(env.YT_WORKER_URL || '').trim().replace(/\/+$/, '');
const configured = (env = process.env) => !!url(env) && !!String(env.YT_WORKER_KEY || '').trim();
const mode = (env = process.env) => {
    const m = String(env.YT_WORKER_MODE || 'first').trim().toLowerCase();
    return ['first', 'fallback', 'only'].includes(m) ? m : 'first';
};
const usable = (env = process.env) => configured(env) && downUntil <= now();
const markDown = () => { downUntil = now() + DOWN_MS; };

function toError(e) {
    // worker answered with { kind, message }
    const body = e?.response?.data;
    let parsed = null;
    try { parsed = Buffer.isBuffer(body) || body instanceof ArrayBuffer ? JSON.parse(Buffer.from(body).toString('utf8')) : (typeof body === 'object' ? body : null); } catch { /* not JSON */ }
    const status = e?.response?.status;
    if (status === 401 || parsed?.kind === 'auth') return Object.assign(new Error('worker: wrong YT_WORKER_KEY'), { kind: 'other', fromWorker: true, auth: true });
    if (parsed?.kind) return Object.assign(new Error(`worker: ${parsed.message || parsed.kind}`), { kind: parsed.kind, fromWorker: true });
    return Object.assign(new Error(`worker unreachable: ${e?.code || e?.message || 'error'}`), { kind: 'other', unreachable: true });
}

async function call(path, params, { timeout, binary }, env = process.env) {
    try {
        const r = await getClient().get(`${url(env)}${path}`, {
            params, timeout, responseType: binary ? 'arraybuffer' : 'json',
            headers: { 'x-api-key': String(env.YT_WORKER_KEY).trim() },
            maxContentLength: 120 * 1024 * 1024, maxBodyLength: 120 * 1024 * 1024
        });
        return r;
    } catch (e) {
        const err = toError(e);
        // answers about the video itself, or "busy", say nothing about the worker's health; everything else rests it
        if (!['unavailable', 'toolarge', 'busy'].includes(err.kind)) markDown();
        throw err;
    }
}

const titleOf = r => { try { return decodeURIComponent(r.headers['x-title'] || '') || 'YouTube'; } catch { return 'YouTube'; } };

async function downloadAudio(videoUrl, { maxBytes } = {}, env = process.env) {
    const r = await call('/audio', { url: videoUrl, max: maxBytes }, { timeout: 4 * 60 * 1000, binary: true }, env);
    return { buffer: Buffer.from(r.data), title: titleOf(r), mimetype: r.headers['content-type'] || 'audio/mp4' };
}
async function downloadVideo(videoUrl, { maxBytes, maxHeight } = {}, env = process.env) {
    const r = await call('/video', { url: videoUrl, max: maxBytes, height: maxHeight }, { timeout: 5 * 60 * 1000, binary: true }, env);
    return { buffer: Buffer.from(r.data), title: titleOf(r), mimetype: r.headers['content-type'] || 'video/mp4' };
}
async function search(query, limit = 10, env = process.env) {
    const r = await call('/search', { q: query, limit }, { timeout: 30 * 1000 }, env);
    if (!Array.isArray(r.data)) throw Object.assign(new Error('worker: bad search reply'), { kind: 'other' });
    return r.data;
}

module.exports = {
    configured, usable, mode, downloadAudio, downloadVideo, search,
    _test: { reset: () => { downUntil = 0; }, setClock: fn => { now = fn || (() => Date.now()); }, setClient: c => { client = c || null; }, isDown: () => downUntil > now(), toError }
};
