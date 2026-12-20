/**
 * Cloudflare Worker: a tiny relay between the bot and tikwm.com (free TikTok search + video links).
 * tikwm sits behind Cloudflare, which blocks most datacenter hosts with a "Just a moment..." page; requests that
 * start inside Cloudflare's own network usually get through.
 *
 * Setup (free plan is plenty):
 *   1. dash.cloudflare.com -> Workers & Pages -> Create -> Create Worker -> name it e.g. nyra-tiktok -> Deploy
 *   2. Edit code -> replace everything with this file -> Deploy
 *   3. Settings -> Variables and Secrets -> add a Secret named KEY with a long random value
 *   4. On the bot host set:
 *        TIKTOK_SEARCH_BASE=https://nyra-tiktok.<your-subdomain>.workers.dev
 *        TIKTOK_SEARCH_KEY=<the same value as KEY>
 *
 * It only forwards two paths (search and video files) and only with the right key, so it cannot be used as an open proxy.
 */
const TARGET = 'https://www.tikwm.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export default {
    async fetch(req, env) {
        const url = new URL(req.url);
        if (!env.KEY || req.headers.get('x-key') !== env.KEY) return new Response('forbidden', { status: 403 });
        const allowed = url.pathname === '/api/feed/search' || url.pathname.startsWith('/video/media/');
        if (!allowed) return new Response('not found', { status: 404 });

        const headers = { 'User-Agent': UA, Accept: '*/*', 'Accept-Language': 'en-US,en;q=0.9', Origin: TARGET, Referer: TARGET + '/' };
        const ct = req.headers.get('content-type');
        if (ct) headers['Content-Type'] = ct;
        const init = { method: req.method === 'POST' ? 'POST' : 'GET', headers, redirect: 'follow' };
        if (init.method === 'POST') init.body = await req.text();

        const upstream = await fetch(TARGET + url.pathname + url.search, init);
        return new Response(upstream.body, {
            status: upstream.status,
            headers: { 'content-type': upstream.headers.get('content-type') || 'application/octet-stream' }
        });
    }
};
