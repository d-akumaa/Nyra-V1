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

const abs = (u, base) => !u ? '' : /^https?:/.test(u) ? u : `${base}${u.startsWith('/') ? '' : '/'}${u}`;
const compact = n => { n = Number(n) || 0; return n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K` : String(n); };

async function search(query, { count = 8, cursor = 0, http, env = process.env } = {}) {
    const q = String(query || '').trim();
    if (!q) throw new Error('empty search');
    const base = (env.TIKTOK_SEARCH_BASE || 'https://www.tikwm.com').replace(/\/$/, '');
    const h = http || defaultHttp();
    const gap = MIN_GAP_MS - (now() - lastCall);
    if (gap > 0) await wait(gap);
    lastCall = now();
    const body = new URLSearchParams({ keywords: q, count: String(Math.min(20, count + 4)), cursor: String(cursor), HD: '1' }).toString();
    const r = await h.post(`${base}/api/feed/search`, body, { timeout: 25000, validateStatus: () => true,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0' } });
    const d = r.data;
    if (r.status === 429 || /limit/i.test(String(d?.msg || ''))) throw Object.assign(new Error('rate limited'), { kind: 'ratelimit' });
    if (r.status !== 200 || !d || d.code !== 0) throw Object.assign(new Error(String(d?.msg || `search failed (${r.status})`)), { kind: 'other' });
    return (d.data?.videos || []).filter(v => v && (v.hdplay || v.play) && !(v.images && v.images.length)).slice(0, count).map(v => ({
        id: String(v.video_id || v.aweme_id || ''), title: String(v.title || '').replace(/\s+/g, ' ').trim(),
        author: v.author?.unique_id || '', nickname: v.author?.nickname || '', plays: v.play_count || 0, likes: v.digg_count || 0,
        seconds: v.duration || 0, url: abs(v.play || v.hdplay, base), hd: abs(v.hdplay, base), cover: abs(v.cover, base)
    }));
}

const mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
function format(query, results, prefix = '.') {
    const rows = results.map((r, i) => `*${i + 1}.* ${r.title ? r.title.slice(0, 70) : '(no caption)'}\n   @${r.author || '?'} · ▶ ${compact(r.plays)} · ❤ ${compact(r.likes)} · ${mmss(r.seconds)}`);
    return `🎵 *TikTok: ${query}*\n\n${rows.join('\n\n')}\n\nPick one: \`${prefix}ttsearch 1\` (valid for 10 minutes)`;
}

const picks = new Map();
function remember(key, results) { picks.set(key, { at: now(), results }); if (picks.size > 300) for (const [k, v] of picks) if (now() - v.at > PICK_TTL_MS) picks.delete(k); }
function recall(key, n) { const e = picks.get(key); return e && now() - e.at <= PICK_TTL_MS ? (e.results[n - 1] || null) : null; }

module.exports = { search, format, remember, recall, compact, _test: { setClock: fn => { now = fn; lastCall = 0; }, noGap: () => { lastCall = -1e12; } } };
