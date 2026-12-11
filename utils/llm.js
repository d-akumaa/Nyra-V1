const http = require('./http');
const gemini = require('./gemini');
require('../config'); // loads .env

/**
 * Text-AI fallback chain. Tries providers in order and moves on at ANY failure
 * (quota, bad key, outage, unknown model). Free tiers change constantly, so nothing
 * here depends on a single one:
 *
 *   1. Gemini   (GEMINI_API_KEYS)           the only one that can read images
 *   2. Groq     (GROQ_API_KEYS)             free, fast, no card
 *   3. Cerebras (CEREBRAS_API_KEYS)         free, no card
 *   4. OpenRouter (OPENROUTER_API_KEYS)     ":free" models, no card
 *   5. Mistral  (MISTRAL_API_KEYS)
 *   6. NVIDIA NIM (NVIDIA_API_KEYS)
 *   7. GitHub Models (GITHUB_MODELS_TOKEN)
 *
 * Every *_API_KEYS accepts several comma-separated keys. Every provider's model list can
 * be overridden with <NAME>_MODELS (e.g. GROQ_MODELS=llama-3.3-70b-versatile). If a model
 * name stops existing, the provider's /models list is queried and a replacement is used.
 *
 * A provider that fails is put on a short cooldown (quota/rate limit: 60s, bad key: 1h) so
 * the next command doesn't pay its timeout again.
 */

const keysOf = (...names) => names
    .flatMap(n => (process.env[n] || '').split(','))
    .map(s => s.trim()).filter(Boolean);
const listOf = (envName, fallback) => (process.env[envName] || fallback).split(',').map(s => s.trim()).filter(Boolean);

const PROVIDERS = [
    { id: 'groq', name: 'Groq', base: 'https://api.groq.com/openai/v1', keys: ['GROQ_API_KEYS', 'GROQ_API_KEY'],
      models: 'llama-3.3-70b-versatile,llama-3.1-8b-instant', pick: ids => ids.filter(i => /llama|gpt-oss|qwen/i.test(i) && !/whisper|guard|tts/i.test(i)) },
    { id: 'cerebras', name: 'Cerebras', base: 'https://api.cerebras.ai/v1', keys: ['CEREBRAS_API_KEYS', 'CEREBRAS_API_KEY'],
      models: 'llama-3.3-70b,llama3.1-8b', pick: ids => ids },
    { id: 'openrouter', name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', keys: ['OPENROUTER_API_KEYS', 'OPENROUTER_API_KEY'],
      models: 'meta-llama/llama-3.3-70b-instruct:free,openai/gpt-oss-120b:free', pick: ids => ids.filter(i => i.endsWith(':free')) },
    { id: 'mistral', name: 'Mistral', base: 'https://api.mistral.ai/v1', keys: ['MISTRAL_API_KEYS', 'MISTRAL_API_KEY'],
      models: 'mistral-small-latest', pick: ids => ids.filter(i => /small|medium|large/i.test(i)) },
    { id: 'nvidia', name: 'NVIDIA NIM', base: 'https://integrate.api.nvidia.com/v1', keys: ['NVIDIA_API_KEYS', 'NVIDIA_API_KEY'],
      models: 'meta/llama-3.3-70b-instruct', pick: ids => ids.filter(i => /llama|mistral|qwen/i.test(i)) },
    { id: 'github', name: 'GitHub Models', base: 'https://models.github.ai/inference', keys: ['GITHUB_MODELS_TOKEN'],
      models: 'openai/gpt-4.1-mini', pick: ids => ids }
];

// ───────── cooldowns ─────────
const down = new Map(); // key -> timestamp
const isDown = (k) => (down.get(k) || 0) > Date.now();
const markDown = (k, ms) => down.set(k, Date.now() + ms);
function cooldownFor(err) {
    const s = err.response?.status;
    if (s === 401 || s === 403) return 60 * 60 * 1000;
    if (s === 429) {
        const ra = Number(err.response?.headers?.['retry-after']);
        return Math.min(Math.max(ra ? ra * 1000 : 60000, 15000), 15 * 60 * 1000);
    }
    return 30 * 1000;
}
const reasonOf = (err) => {
    const s = err.response?.status;
    const m = err.response?.data?.error?.message || err.response?.data?.message || err.message || 'error';
    return `${s ? 'HTTP ' + s + ' ' : ''}${String(m).slice(0, 90)}`;
};

// ───────── OpenAI-compatible call ─────────
const modelCache = new Map(); // provider id -> discovered ids

async function discoverModels(p, key) {
    if (modelCache.has(p.id)) return modelCache.get(p.id);
    const { data } = await http.get(`${p.base}/models`, { headers: { Authorization: `Bearer ${key}` }, timeout: 15000 });
    const ids = (data?.data || data || []).map(m => (typeof m === 'string' ? m : m.id)).filter(Boolean);
    const picked = p.pick(ids).slice(0, 3);
    modelCache.set(p.id, picked);
    return picked;
}

async function chat(p, key, model, system, prompt, timeout) {
    const { data } = await http.post(`${p.base}/chat/completions`, {
        model,
        messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }],
        temperature: 0.7,
        max_tokens: 1200
    }, { headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, timeout });
    const text = (data?.choices?.[0]?.message?.content || '').trim();
    if (!text) throw new Error('empty reply');
    return text;
}

function buildChain() {
    const chain = [];
    for (const p of PROVIDERS) {
        keysOf(...p.keys).forEach((key, i) => chain.push({ p, key, label: `${p.name}#${i + 1}` }));
    }
    return chain;
}

/** Which providers are configured (for .ai status). */
function status() {
    const out = [];
    if (gemini.hasKey()) out.push({ name: 'Gemini', keys: (process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '').split(',').filter(s => s.trim()).length, vision: true });
    for (const p of PROVIDERS) {
        const n = keysOf(...p.keys).length;
        if (n) out.push({ name: p.name, keys: n, vision: false });
    }
    return out;
}

function hasAny() { return status().length > 0; }

/**
 * @param {{prompt:string, system?:string, image?:{buffer:Buffer,mime:string}, timeout?:number}} o
 * @returns {Promise<{text:string, provider:string, model:string}>}
 */
async function generate({ prompt, system, image, timeout = 45000 }) {
    const failures = [];

    // 1) Gemini (also the only one that can look at an image)
    if (gemini.hasKey() && !isDown('gemini')) {
        try {
            const r = await gemini.generate({ prompt, system, image, timeout });
            return { text: r.text, provider: 'Gemini', model: r.model };
        } catch (err) {
            failures.push(`Gemini: ${String(err.message).slice(0, 90)}`);
            const quota = /429|quota|exhaust/i.test(err.message);
            markDown('gemini', quota ? 5 * 60 * 1000 : 60 * 1000);
            console.warn('[llm] Gemini failed, trying next provider:', String(err.message).slice(0, 140));
        }
    }

    if (image) {
        const e = new Error(`Image questions need Gemini and it is unavailable. ${failures.join(' | ')}`);
        e.code = 'IMAGE_NEEDS_GEMINI';
        throw e;
    }

    // 2) The OpenAI-compatible providers
    for (const { p, key, label } of buildChain()) {
        const ck = `${p.id}:${key.slice(-6)}`;
        if (isDown(ck)) { failures.push(`${label}: cooling down`); continue; }
        let models = listOf(`${p.id.toUpperCase()}_MODELS`, p.models);
        let triedDiscovery = false;
        for (let mi = 0; mi < models.length; mi++) {
            const model = models[mi];
            try {
                const text = await chat(p, key, model, system, prompt, timeout);
                return { text, provider: p.name, model };
            } catch (err) {
                const s = err.response?.status;
                failures.push(`${label}/${model}: ${reasonOf(err)}`);
                console.warn(`[llm] ${label} ${model} failed: ${reasonOf(err)}`);
                if ((s === 404 || s === 400) && !triedDiscovery) {
                    // model name probably retired: ask the provider what it has now
                    triedDiscovery = true;
                    try {
                        const found = await discoverModels(p, key);
                        models = [...models.slice(0, mi + 1), ...found.filter(m => !models.includes(m))];
                    } catch (e2) { /* no /models, carry on */ }
                    continue;
                }
                if (s === 401 || s === 403 || s === 429) { markDown(ck, cooldownFor(err)); break; }
            }
        }
        if (!isDown(ck)) markDown(ck, 60 * 1000); // every model failed: don't retry this key on the very next message
    }

    const e = new Error(`No AI provider answered. ${failures.join(' | ')}`);
    e.code = hasAny() ? 'ALL_FAILED' : 'NO_KEY';
    throw e;
}

module.exports = { generate, hasAny, status, _internals: { PROVIDERS, buildChain, down } };
