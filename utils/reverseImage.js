'use strict';
/**
 * "Where is this picture from?" Several finders run at once on a public image URL:
 *   Google Lens via SerpAPI   whole web   needs SERPAPI_KEY (paid, small free allowance)
 *   SauceNAO                  art / anime / manga / games   free key: SAUCENAO_KEY
 *   trace.moe                 anime screenshots -> show + episode + time   no key
 *
 *   find(url, deps?) -> { web:[{title,source,link}], best, art:[{title,similarity,link}], anime:{...}|null, used:[...] }
 */
const defaultHttp = () => require('./http');

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const mmss = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

async function lens(url, http, env) {
    if (!env.SERPAPI_KEY) return null;
    const r = await http.get('https://serpapi.com/search.json', { timeout: 40000, validateStatus: () => true,
        params: { engine: 'google_lens', url, api_key: env.SERPAPI_KEY } });
    if (r.status !== 200 || r.data?.error) throw new Error(r.data?.error || `serpapi ${r.status}`);
    const web = (r.data.visual_matches || []).filter(m => m?.link).slice(0, 6)
        .map(m => ({ title: clean(m.title), source: clean(m.source), link: m.link }));
    const kg = r.data.knowledge_graph?.[0]?.title;
    return { web, best: clean(kg || r.data.text_results?.[0]?.text || '') };
}

async function sauce(url, http, env) {
    if (!env.SAUCENAO_KEY) return null;
    const r = await http.get('https://saucenao.com/search.php', { timeout: 25000, validateStatus: () => true,
        params: { output_type: 2, numres: 4, api_key: env.SAUCENAO_KEY, url } });
    if (r.status !== 200) throw new Error(`saucenao ${r.status}`);
    return (r.data?.results || []).filter(x => Number(x?.header?.similarity) >= 70).slice(0, 3).map(x => {
        const d = x.data || {};
        return { title: clean(d.title || d.source || d.material || d.characters || 'match'), similarity: Math.round(Number(x.header.similarity)),
            link: (d.ext_urls && d.ext_urls[0]) || d.source || '' };
    });
}

async function trace(url, http) {
    const r = await http.get('https://api.trace.moe/search', { timeout: 25000, validateStatus: () => true, params: { anilistInfo: 1, cutBorders: 1, url } });
    const top = r.status === 200 && r.data?.result?.[0];
    if (!top || top.similarity < 0.88) return null;
    const a = top.anilist || {};
    const title = a.title?.english || a.title?.romaji || a.title?.native || top.filename;
    return { title: clean(title), episode: top.episode ?? null, at: mmss(top.from || 0), similarity: Math.round(top.similarity * 100),
        link: a.id ? `https://anilist.co/anime/${a.id}` : '' };
}

async function find(url, deps = {}) {
    const http = deps.http || defaultHttp();
    const env = deps.env || process.env;
    const out = { web: [], best: '', art: [], anime: null, used: [], errors: [] };
    const jobs = [
        ['google lens', () => lens(url, http, env), v => { out.web = v.web; out.best = v.best; }],
        ['saucenao', () => sauce(url, http, env), v => { out.art = v; }],
        ['trace.moe', () => trace(url, http, env), v => { out.anime = v; }]
    ];
    await Promise.all(jobs.map(async ([name, fn, set]) => {
        try { const v = await fn(); if (v) { set(v); out.used.push(name); } }
        catch (e) { out.errors.push(`${name}: ${e.message}`); }
    }));
    return out;
}

/** Plain-text answer for WhatsApp, or '' when nothing was found. */
function format(res) {
    const parts = [];
    if (res.best) parts.push(`*Looks like:* ${res.best}`);
    if (res.anime) parts.push(`*Anime scene:* ${res.anime.title}${res.anime.episode ? ` · ep ${res.anime.episode}` : ''} · ${res.anime.at} (${res.anime.similarity}%)${res.anime.link ? `\n${res.anime.link}` : ''}`);
    if (res.art.length) parts.push('*Art / source:*\n' + res.art.map(a => `• ${a.title} (${a.similarity}%)${a.link ? `\n  ${a.link}` : ''}`).join('\n'));
    if (res.web.length) parts.push('*Found on:*\n' + res.web.slice(0, 4).map(w => `• ${w.title || w.source}${w.source && w.title ? ` — ${w.source}` : ''}\n  ${w.link}`).join('\n'));
    return parts.join('\n\n');
}

module.exports = { find, format, lens, sauce, trace };
