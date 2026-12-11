const http = require('./http');
require('../config'); // loads .env

/**
 * Web-search chain for the AI plugins. Tries each provider in order and moves
 * on at ANY failure (quota used up, bad key, timeout, outage), same idea as
 * utils/imageProviders.js. Every key variable accepts several comma-separated
 * keys (e.g. a few free accounts), each one becomes its own link in the chain.
 *
 *   TAVILY_API_KEYS  1,000 free credits / month, no card  (returns a short AI answer too)
 *   SERPER_API_KEYS  2,500 free Google queries on signup   (real Google results)
 *   EXA_API_KEYS     $10 free credit / month, no card      (semantic search)
 *   (none needed)    DuckDuckGo HTML + Lite, SearXNG (SEARXNG_URLS), then Wikipedia as the last resort
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_RESULTS = 6;

const keysOf = (...names) => names
    .flatMap(n => (process.env[n] || '').split(','))
    .map(s => s.trim()).filter(Boolean);

const clip = (s, n) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

function decodeEntities(s) {
    return String(s || '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ');
}
const stripTags = (s) => decodeEntities(String(s || '').replace(/<[^>]*>/g, ''));

// ───────────────────────── providers ─────────────────────────
async function tavily(key, q) {
    const { data } = await http.post('https://api.tavily.com/search',
        { query: q, search_depth: 'basic', max_results: MAX_RESULTS, include_answer: true },
        { headers: { Authorization: `Bearer ${key}` }, timeout: 20000 });
    return {
        answer: data.answer || '',
        results: (data.results || []).map(r => ({ title: r.title, url: r.url, snippet: clip(r.content, 220) }))
    };
}

async function serper(key, q) {
    const { data } = await http.post('https://google.serper.dev/search',
        { q, num: MAX_RESULTS },
        { headers: { 'X-API-KEY': key }, timeout: 20000 });
    const box = data.answerBox || {};
    return {
        answer: box.answer || box.snippet || '',
        results: (data.organic || []).map(r => ({ title: r.title, url: r.link, snippet: clip(r.snippet, 220) }))
    };
}

async function exa(key, q) {
    const { data } = await http.post('https://api.exa.ai/search',
        { query: q, numResults: MAX_RESULTS, contents: { text: { maxCharacters: 400 } } },
        { headers: { 'x-api-key': key }, timeout: 25000 });
    return {
        answer: '',
        results: (data.results || []).map(r => ({ title: r.title, url: r.url, snippet: clip(r.text, 220) }))
    };
}

function parseDuckDuckGo(html) {
    const titles = [...html.matchAll(/<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*>[\s\S]*?<\/a>/g)].map(m => m[0]);
    const snippets = [...html.matchAll(/<a\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g)].map(m => m[1]);
    const out = [];
    titles.forEach((tag, i) => {
        let href = (tag.match(/href="([^"]+)"/) || [])[1];
        if (!href) return;
        href = decodeEntities(href);
        const uddg = href.match(/[?&]uddg=([^&]+)/);
        if (uddg) { try { href = decodeURIComponent(uddg[1]); } catch (e) {} }
        if (href.startsWith('//')) href = 'https:' + href;
        if (!/^https?:\/\//.test(href)) return;
        out.push({ title: clip(stripTags(tag), 120), url: href, snippet: clip(stripTags(snippets[i] || ''), 220) });
    });
    return out.slice(0, MAX_RESULTS);
}

async function duckduckgo(_key, q) {
    const { data } = await http.post('https://html.duckduckgo.com/html/',
        new URLSearchParams({ q }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA }, timeout: 15000 });
    return { answer: '', results: parseDuckDuckGo(String(data)) };
}

// Keyless fallback 2: DuckDuckGo Lite (different endpoint, often passes when /html is blocked)
function parseDdgLite(html) {
    const out = [];
    const links = [...html.matchAll(/<a\b[^>]*class=['"]result-link['"][^>]*>[\s\S]*?<\/a>/g)].map(m => m[0]);
    const snips = [...html.matchAll(/<td\b[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]);
    links.forEach((tag, i) => {
        let href = (tag.match(/href=['"]([^'"]+)['"]/) || [])[1];
        if (!href) return;
        href = decodeEntities(href);
        const uddg = href.match(/[?&]uddg=([^&]+)/);
        if (uddg) { try { href = decodeURIComponent(uddg[1]); } catch (e) {} }
        if (href.startsWith('//')) href = 'https:' + href;
        if (!/^https?:\/\//.test(href)) return;
        out.push({ title: clip(stripTags(tag), 120), url: href, snippet: clip(stripTags(snips[i] || ''), 220) });
    });
    return out.slice(0, MAX_RESULTS);
}
async function duckduckgoLite(_key, q) {
    const { data } = await http.post('https://lite.duckduckgo.com/lite/',
        new URLSearchParams({ q }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA }, timeout: 15000 });
    return { answer: '', results: parseDdgLite(String(data)) };
}

// Keyless fallback 3: your own / a public SearXNG instance (JSON output must be enabled on it)
async function searxng(base, q) {
    const { data } = await http.get(`${base.replace(/\/$/, '')}/search`,
        { params: { q, format: 'json' }, headers: { 'User-Agent': UA }, timeout: 15000 });
    return {
        answer: '',
        results: (data.results || []).slice(0, MAX_RESULTS).map(r => ({ title: r.title, url: r.url, snippet: clip(r.content, 220) }))
    };
}

// Keyless last resort: Wikipedia. Only covers encyclopedic topics, but it never blocks servers.
async function wikipedia(_key, q) {
    const { data } = await http.get('https://en.wikipedia.org/w/api.php', {
        params: { action: 'query', list: 'search', srsearch: q, srlimit: MAX_RESULTS, format: 'json', utf8: 1 },
        headers: { 'User-Agent': 'NYRA-bot/1.0 (WhatsApp bot)' }, timeout: 15000
    });
    const hits = data?.query?.search || [];
    return {
        answer: '',
        results: hits.map(h => ({
            title: h.title,
            url: `https://en.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, '_'))}`,
            snippet: clip(stripTags(h.snippet), 220)
        }))
    };
}

function buildChain() {
    const chain = [];
    keysOf('TAVILY_API_KEYS', 'TAVILY_API_KEY').forEach((k, i) => chain.push({ label: `Tavily#${i + 1}`, name: 'Tavily', run: (q) => tavily(k, q) }));
    keysOf('SERPER_API_KEYS', 'SERPER_API_KEY').forEach((k, i) => chain.push({ label: `Serper#${i + 1}`, name: 'Google (Serper)', run: (q) => serper(k, q) }));
    keysOf('EXA_API_KEYS', 'EXA_API_KEY').forEach((k, i) => chain.push({ label: `Exa#${i + 1}`, name: 'Exa', run: (q) => exa(k, q) }));
    chain.push({ label: 'DuckDuckGo', name: 'DuckDuckGo', run: (q) => duckduckgo(null, q) });
    chain.push({ label: 'DuckDuckGo Lite', name: 'DuckDuckGo', run: (q) => duckduckgoLite(null, q) });
    keysOf('SEARXNG_URLS', 'SEARXNG_URL').forEach((u, i) => chain.push({ label: `SearXNG#${i + 1}`, name: 'SearXNG', run: (q) => searxng(u, q) }));
    chain.push({ label: 'Wikipedia', name: 'Wikipedia', run: (q) => wikipedia(null, q) });
    return chain;
}

/** @returns {Promise<{provider:string, answer:string, results:{title:string,url:string,snippet:string}[]}>} */
async function search(query) {
    const failures = [];
    for (const p of buildChain()) {
        try {
            const r = await p.run(query);
            if (r.results && r.results.length) return { provider: p.name, answer: r.answer || '', results: r.results };
            failures.push(`${p.label}: no results`);
        } catch (err) {
            const reason = err.response ? `HTTP ${err.response.status}` : (err.message || 'error');
            console.warn(`[ai-search] ${p.label} failed, trying next: ${reason}`);
            failures.push(`${p.label}: ${reason}`);
        }
    }
    throw new Error(`All search providers failed. ${failures.join(' | ')}`);
}

module.exports = { search, _internals: { parseDuckDuckGo, parseDdgLite, buildChain } };
