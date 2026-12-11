const http = require('./http');
require('../config'); // loads .env

/**
 * Image-generation fallback chain. Moves on at ANY failure.
 *   1. Cloudflare Workers AI  CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN   FLUX.1 schnell, free daily allowance (best)
 *   2. Pollinations           POLLINATIONS_API_KEY             (free key from enter.pollinations.ai; optional)
 *   3. AI Horde               HORDE_API_KEY (optional)         volunteer GPUs; works with NO key but slow, capped ~576px
 *
 * generate(prompt, ratio) -> { buffer?, url?, provider, model }
 */

const CF_MODEL = process.env.CLOUDFLARE_IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell';
const POLLI_MODEL = process.env.POLLINATIONS_MODEL || 'flux';
const HORDE = 'https://aihorde.net/api/v2';
// aihorde.net sits behind Cloudflare, which answers 403 to the default axios/node user agent
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const keysOf = (...names) => names.flatMap(n => (process.env[n] || '').split(',')).map(s => s.trim()).filter(Boolean);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** "16:9" -> {width, height}, multiples of 64, long side 576 (anonymous Horde users are capped near 580px). */
function sizeFor(ratio, long = 576) {
    const [a, b] = String(ratio || '1:1').split(':').map(Number);
    if (!a || !b) return { width: 512, height: 512 };
    const r = a / b;
    const snap = (n) => Math.max(256, Math.min(1024, Math.round(n / 64) * 64));
    return r >= 1 ? { width: snap(long), height: snap(long / r) } : { width: snap(long * r), height: snap(long) };
}

async function pollinations(prompt, ratio) {
    const { width, height } = sizeFor(ratio, 1024);
    const { data } = await http.get(`https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}`, {
        params: { model: POLLI_MODEL, width, height, nologo: true },
        headers: { Authorization: `Bearer ${process.env.POLLINATIONS_API_KEY}` },
        responseType: 'arraybuffer', timeout: 120000
    });
    const buffer = Buffer.from(data);
    if (buffer.length < 1000) throw new Error('empty image');
    return { buffer, model: POLLI_MODEL };
}

async function cloudflare(prompt) {
    const id = process.env.CLOUDFLARE_ACCOUNT_ID;
    const token = process.env.CLOUDFLARE_API_TOKEN;
    const { data } = await http.post(`https://api.cloudflare.com/client/v4/accounts/${id}/ai/run/${CF_MODEL}`,
        { prompt, steps: 6 },
        { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, timeout: 90000 });
    const b64 = data?.result?.image;
    if (!b64) throw new Error(`no image in reply: ${JSON.stringify(data?.errors || data).slice(0, 120)}`);
    return { buffer: Buffer.from(b64, 'base64'), model: 'flux-1-schnell' };
}

async function horde(prompt, ratio) {
    const apikey = process.env.HORDE_API_KEY || '0000000000'; // anonymous
    const headers = { apikey, 'Client-Agent': 'nyra-whatsapp-bot:1:akuma', 'User-Agent': BROWSER_UA, 'Content-Type': 'application/json' };
    const { width, height } = sizeFor(ratio);
    const { data: sub } = await http.post(`${HORDE}/generate/async`, {
        prompt,
        params: { width, height, steps: 25, n: 1, sampler_name: 'k_euler_a', cfg_scale: 7 },
        nsfw: false, censor_nsfw: true, r2: true, slow_workers: true
    }, { headers, timeout: 30000 });
    if (!sub?.id) throw new Error(`no job id: ${JSON.stringify(sub).slice(0, 120)}`);

    const deadline = Date.now() + 4 * 60 * 1000;
    while (Date.now() < deadline) {
        await sleep(4000);
        const { data: chk } = await http.get(`${HORDE}/generate/check/${sub.id}`, { headers, timeout: 20000 });
        if (chk?.faulted) throw new Error('horde job faulted');
        if (chk?.done) {
            const { data: st } = await http.get(`${HORDE}/generate/status/${sub.id}`, { headers, timeout: 30000 });
            const g = st?.generations?.[0];
            if (!g?.img) throw new Error('horde finished without an image');
            if (g.censored) throw new Error('horde censored the image');
            if (/^https?:/.test(g.img)) {
                const buf = Buffer.from((await http.get(g.img, { responseType: 'arraybuffer', timeout: 60000 })).data);
                return { buffer: buf, url: g.img, model: g.model || 'horde' };
            }
            return { buffer: Buffer.from(g.img, 'base64'), model: g.model || 'horde' };
        }
    }
    // give the job up so it doesn't sit in the queue
    http.delete(`${HORDE}/generate/status/${sub.id}`, { headers, timeout: 10000 }).catch(() => {});
    throw new Error('horde timed out (queue is busy)');
}

function buildChain() {
    const chain = [];
    if (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN) chain.push({ name: 'Cloudflare', run: cloudflare });
    if (process.env.POLLINATIONS_API_KEY) chain.push({ name: 'Pollinations', run: pollinations });
    chain.push({ name: 'AI Horde', run: horde });
    return chain;
}

async function generate(prompt, ratio = '1:1') {
    const failures = [];
    for (const p of buildChain()) {
        try {
            const r = await p.run(prompt, ratio);
            return { ...r, provider: p.name };
        } catch (err) {
            const reason = err.response ? `HTTP ${err.response.status}` : (err.message || 'error');
            console.warn(`[imagegen] ${p.name} failed, trying next: ${reason}`);
            failures.push(`${p.name}: ${reason}`);
        }
    }
    throw new Error(`All image providers failed. ${failures.join(' | ')}`);
}

module.exports = { generate, buildChain, sizeFor };
