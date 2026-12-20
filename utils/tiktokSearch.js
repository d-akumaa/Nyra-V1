'use strict';
/**
 * TikTok keyword search through the free community endpoint (tikwm). Unofficial: it can be rate limited or
 * change without notice, so every call is defensive and the plugin says so plainly when it fails.
 *   TIKTOK_SEARCH_BASE   override the host (default https://www.tikwm.com)
 *
 *   search(query, { count, cursor }) -> [{ id, title, author, nickname, plays, likes, seconds, url, cover }]
 *   remember(key, results) / recall(key, n)   short-lived pick list per chat+user for ".ttsearch 3"
 */
const defaultHttp = () => require('./http');

const MIN_GAP_MS = 1200;               // the free endpoint allows roughly one request per second
const PICK_TTL_MS = 10 * 60 * 1000;
let lastCall = 0;
let now = () => Date.now();
const wait = ms => new Promise(r => setTimeout(r, ms));

const abs = (u, base) => !u ? '' : /^https?:/.test(u) ? u.replace(/^https?:\/\/(www\.)?tikwm\.com/i, base) : `${base}${u.startsWith('/') ? '' : '/'}${u}`;
/** Headers a video download needs (the relay's key when the link goes through it). */
const downloadHeaders = (url, env = process.env) => {
    const h = { 'User-Agent': 'Mozilla/5.0' };
    const base = (env.TIKTOK_SEARCH_BASE || '').replace(/\/$/, '');
    if (env.TIKTOK_SEARCH_KEY && base && String(url).startsWith(base)) h['x-key'] = env.TIKTOK_SEARCH_KEY;
    return h;
};
const compact = n => { n = Number(n) || 0; return n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K` : String(n); };

async function search(query, { count = 8, cursor = 0, http, env = process.env } = {}) {
    const q = String(query || '').trim();
    if (!q) throw new Error('empty search');
    const base = (env.TIKTOK_SEARCH_BASE || 'https://www.tikwm.com').replace(/\/$/, '');
    const h = http || defaultHttp();
    const gap = MIN_GAP_MS - (now() - lastCall);
    if (gap > 0) await wait(gap);
    lastCall = now();
    const params = { keywords: q, count: String(Math.min(20, count + 4)), cursor: String(cursor), HD: '1' };
    const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9', Origin: base, Referer: `${base}/` };
    if (env.TIKTOK_SEARCH_KEY) headers['x-key'] = env.TIKTOK_SEARCH_KEY;     // shared secret for the Cloudflare Worker relay
    // POST first, then the same call as GET: some edge rules only block one of them. Every host in the list is tried.
    const hosts = [base, ...String(env.TIKTOK_SEARCH_FALLBACKS || '').split(',').map(x => x.trim().replace(/\/$/, '')).filter(Boolean)];
    let d = null, last = null;
    for (const host of hosts) {
        const attempts = [
            () => h.post(`${host}/api/feed/search`, new URLSearchParams(params).toString(), { timeout: 25000, validateStatus: () => true, headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' } }),
            () => h.get(`${host}/api/feed/search`, { timeout: 25000, validateStatus: () => true, headers, params })
        ];
        for (const go of attempts) {
            try {
                const r = await go();
                if (r.status === 200 && r.data && r.data.code === 0) { d = r.data; break; }
                const body = typeof r.data === 'string' ? r.data : JSON.stringify(r.data || '');
                last = { status: r.status, msg: String(r.data?.msg || '') , snippet: body.replace(/\s+/g, ' ').slice(0, 160), host };
                if (r.status === 429 || /limit/i.test(last.msg)) throw Object.assign(new Error('rate limited'), { kind: 'ratelimit' });
            } catch (e) { if (e.kind === 'ratelimit') throw e; last = { status: 0, msg: e.message, snippet: '', host }; }
        }
        if (d) break;
    }
    if (!d) throw Object.assign(new Error(`search failed (HTTP ${last?.status}) at ${last?.host}: ${last?.msg || last?.snippet || 'no detail'}`), { kind: 'other', status: last?.status });
    return (d.data?.videos || []).filter(v => v && (v.hdplay || v.play) && !(v.images && v.images.length)).slice(0, count).map(v => ({
        id: String(v.video_id || v.aweme_id || ''), title: String(v.title || '').replace(/\s+/g, ' ').trim(),
        author: v.author?.unique_id || '', nickname: v.author?.nickname || '', plays: v.play_count || 0, likes: v.digg_count || 0,
        seconds: v.duration || 0, url: abs(v.play || v.hdplay, base), hd: abs(v.hdplay, base), cover: abs(v.cover, base)
    }));
}

const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
function format(query, results) {
    const rows = results.map((r, i) => `*${i + 1}.* ${r.title ? r.title.slice(0, 70) : '(no caption)'}\n   @${r.author || '?'} · ▶ ${compact(r.plays)} · ❤ ${compact(r.likes)} · ${mmss(r.seconds)}`);
    return `🎵 *TikTok: ${query}*\n\n${rows.join('\n\n')}\n\n↩️ Reply to this message with a number to download it.`;
}

const picks = new Map();
function remember(key, results) { picks.set(key, { at: now(), results }); if (picks.size > 300) for (const [k, v] of picks) if (now() - v.at > PICK_TTL_MS) picks.delete(k); }
function recall(key, n) { const e = picks.get(key); return e && now() - e.at <= PICK_TTL_MS ? (e.results[n - 1] || null) : null; }

module.exports = { search, format, downloadHeaders, remember, recall, compact, _test: { setClock: fn => { now = fn; lastCall = 0; }, noGap: () => { lastCall = -1e12; } } };
