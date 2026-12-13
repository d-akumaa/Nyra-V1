'use strict';
/**
 * yt-worker: a tiny HTTP service that does the YouTube downloading for the bot.
 *
 * Why: the machine running the bot is a datacenter IP that YouTube keeps blocking. Run this worker somewhere
 * YouTube tolerates (a home PC / phone / Raspberry Pi behind a Cloudflare Tunnel, a small VPS, a container host)
 * and point the bot at it with YT_WORKER_URL + YT_WORKER_KEY. The bot then tries the worker first and falls
 * back to its own yt-dlp. All the hard parts (yt-dlp binary, cookies, JS runtime, WARP, client chain) are the
 * bot's own utils/ytdlp.js, reused untouched, so the worker behaves exactly like the bot did when it worked.
 *
 *   GET /health                      -> { ok }   (no key needed)
 *   GET /status                      -> { ok, blocked, busy }
 *   GET /search?q=<text>&limit=<n>   -> JSON array (yt-search shaped)
 *   GET /audio?url=<youtube url>&max=<bytes>
 *   GET /video?url=<youtube url>&max=<bytes>&height=<px>
 *        -> the file as the body; the title is in the X-Title header (URI-encoded)
 *   Errors: JSON { kind, message } with kind = unavailable | toolarge | bot | ratelimit | busy | other
 *
 * Every request needs the header  x-api-key: <WORKER_KEY>.  Environment:
 *   WORKER_KEY       required (the server refuses to start without it unless ALLOW_NO_KEY=1, for local tests)
 *   PORT             default 8787 (hosts like Render set it themselves)
 *   MAX_CONCURRENT   downloads at once, default 2 (the rest get 429 "busy" and the bot falls back)
 *   plus everything utils/ytdlp.js reads: YTDLP_COOKIES, YTDLP_PROXY, YTDLP_WARP, ...
 */
const http = require('http');
const crypto = require('crypto');

const MAX_AUDIO = 40 * 1024 * 1024;
const MAX_VIDEO = 100 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
// only YouTube links are accepted: the worker is not an open downloader for any site
const HOSTS = /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com)$|^youtu\.be$/i;

const STATUS = { unavailable: 404, toolarge: 413, bot: 503, ratelimit: 429, busy: 429, bad: 400, auth: 401, other: 502 };

function sameKey(given, key) {
    const a = crypto.createHash('sha256').update(String(given || '')).digest();
    const b = crypto.createHash('sha256').update(String(key)).digest();
    return crypto.timingSafeEqual(a, b);
}

/** A YouTube watch/short/music URL, or null. */
function cleanUrl(raw) {
    try {
        const u = new URL(String(raw || ''));
        if (!/^https?:$/.test(u.protocol) || !HOSTS.test(u.hostname)) return null;
        return u.toString();
    } catch { return null; }
}

const int = (v, d, lo, hi) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

function createServer({ ytdlp, key, maxConcurrent = 2, log = console.log } = {}) {
    if (!ytdlp) throw new Error('createServer needs ytdlp');
    if (!key) throw new Error('WORKER_KEY is not set');
    let running = 0;

    const send = (res, status, body, headers = {}) => {
        const isBuf = Buffer.isBuffer(body);
        res.writeHead(status, { 'content-type': isBuf ? 'application/octet-stream' : 'application/json', 'content-length': isBuf ? body.length : Buffer.byteLength(JSON.stringify(body)), 'cache-control': 'no-store', ...headers });
        res.end(isBuf ? body : JSON.stringify(body));
    };
    const fail = (res, kind, message) => send(res, STATUS[kind] || 502, { kind, message: String(message || kind).slice(0, 300) });

    const server = http.createServer(async (req, res) => {
        req.setTimeout(REQUEST_TIMEOUT_MS); res.setTimeout(REQUEST_TIMEOUT_MS);
        let u;
        try { u = new URL(req.url, 'http://x'); } catch { return fail(res, 'bad', 'bad url'); }
        if (req.method !== 'GET') return fail(res, 'bad', 'GET only');
        // /health is open (hosts poll it without headers) and says nothing beyond "up"; /status needs the key
        if (u.pathname === '/health') return send(res, 200, { ok: true });
        if (!sameKey(req.headers['x-api-key'], key)) return fail(res, 'auth', 'bad or missing x-api-key');
        if (u.pathname === '/status') return send(res, 200, { ok: true, blocked: !!ytdlp.isBlocked?.(), busy: running });

        try {
            if (u.pathname === '/search') {
                const q = String(u.searchParams.get('q') || '').trim().slice(0, 200);
                if (!q) return fail(res, 'bad', 'q is required');
                const limit = int(u.searchParams.get('limit'), 5, 1, 15);
                return send(res, 200, await ytdlp.search(q, limit));
            }
            if (u.pathname === '/audio' || u.pathname === '/video') {
                const url = cleanUrl(u.searchParams.get('url'));
                if (!url) return fail(res, 'bad', 'only YouTube links are accepted');
                if (running >= maxConcurrent) return fail(res, 'busy', 'worker is busy, try again shortly');
                running++;
                try {
                    const audio = u.pathname === '/audio';
                    const cap = audio ? MAX_AUDIO : MAX_VIDEO;
                    const maxBytes = int(u.searchParams.get('max'), cap, 1024 * 1024, cap);
                    const r = audio
                        ? await ytdlp.downloadAudio(url, { maxBytes })
                        : await ytdlp.downloadVideo(url, { maxBytes, maxHeight: int(u.searchParams.get('height'), 720, 144, 1080) });
                    log(`[yt-worker] ${audio ? 'audio' : 'video'} ok ${(r.buffer.length / 1048576).toFixed(1)} MB`);
                    return send(res, 200, r.buffer, { 'content-type': r.mimetype || (audio ? 'audio/mp4' : 'video/mp4'), 'x-title': encodeURIComponent(r.title || 'YouTube') });
                } finally { running--; }
            }
            return fail(res, 'bad', 'unknown endpoint');
        } catch (e) {
            const kind = ['unavailable', 'toolarge', 'bot', 'ratelimit'].includes(e.kind) ? e.kind : 'other';
            log(`[yt-worker] ${req.url.split('?')[0]} failed (${kind}): ${String(e.message).slice(0, 200)}`);
            return fail(res, kind, e.message);
        }
    });
    return server;
}

module.exports = { createServer, cleanUrl, sameKey, STATUS };

if (require.main === module) {
    const key = process.env.WORKER_KEY || (process.env.ALLOW_NO_KEY === '1' ? 'dev' : '');
    if (!key) { console.error('[yt-worker] set WORKER_KEY (a long random string) first.'); process.exit(1); }
    const ytdlp = require('../utils/ytdlp');
    const port = parseInt(process.env.PORT, 10) || 8787;
    createServer({ ytdlp, key, maxConcurrent: int(process.env.MAX_CONCURRENT, 2, 1, 10) }).listen(port, '0.0.0.0', () => console.log(`[yt-worker] listening on :${port}`));
    process.on('unhandledRejection', e => console.error('[yt-worker] unhandled:', e?.message || e));
}
