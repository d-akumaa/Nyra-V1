const http = require('./http');
require('../config'); // loads .env

/**
 * Minimal Gemini client (Google AI Studio key, free tier).
 *   GEMINI_API_KEYS   one or more keys, comma-separated (rotated, each tried on failure)
 *   GEMINI_MODELS     models to try in order (default below). Free-tier model availability
 *                     changes often, so list a few; unavailable ones are skipped automatically.
 *
 * Note: Google Search grounding is NOT part of Gemini's free tier for Gemini 3+ models
 * (paid keys get 5,000 grounded requests/month free). With a free key, grounded calls
 * fail and callers should fall back, see plugins/ai/geminisearch.js.
 */
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const keys = () => (process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '')
    .split(',').map(s => s.trim()).filter(Boolean);
const models = () => (process.env.GEMINI_MODELS || 'gemini-3.1-flash-lite,gemini-3.5-flash')
    .split(',').map(s => s.trim()).filter(Boolean);

let rotate = 0;

function hasKey() { return keys().length > 0; }

/**
 * @param {{prompt:string, system?:string, image?:{buffer:Buffer,mime:string}, grounded?:boolean, timeout?:number}} o
 * @returns {Promise<{text:string, sources:{title:string,url:string}[], model:string}>}
 */
async function generate({ prompt, system, image, grounded = false, timeout = 45000 }) {
    const ks = keys();
    if (!ks.length) {
        const e = new Error('No GEMINI_API_KEYS configured.');
        e.code = 'NO_KEY';
        throw e;
    }

    const parts = [];
    if (image) parts.push({ inlineData: { mimeType: image.mime || 'image/jpeg', data: image.buffer.toString('base64') } });
    parts.push({ text: prompt });

    const body = { contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.7, maxOutputTokens: 1500 } };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (grounded) body.tools = [{ google_search: {} }];

    const failures = [];
    let lastStatus = 0;
    const start = rotate++ % ks.length;

    for (const model of models()) {
        for (let i = 0; i < ks.length; i++) {
            const key = ks[(start + i) % ks.length];
            try {
                const { data } = await http.post(`${BASE}/${model}:generateContent`, body, {
                    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
                    timeout
                });
                const cand = data?.candidates?.[0];
                const text = (cand?.content?.parts || []).map(p => p.text || '').join('').trim();
                if (!text) {
                    failures.push(`${model}: empty (${cand?.finishReason || data?.promptFeedback?.blockReason || 'no text'})`);
                    continue;
                }
                const sources = (cand.groundingMetadata?.groundingChunks || [])
                    .map(c => c.web).filter(w => w && w.uri)
                    .map(w => ({ title: w.title || w.uri, url: w.uri }));
                return { text, sources, model };
            } catch (err) {
                lastStatus = err.response?.status || 0;
                const msg = err.response?.data?.error?.message || err.message;
                failures.push(`${model}: HTTP ${lastStatus || '?'} ${String(msg).slice(0, 100)}`);
                console.warn(`[gemini] ${model} failed: HTTP ${lastStatus || '?'} ${String(msg).slice(0, 120)}`);
            }
        }
    }
    const e = new Error(`Gemini failed. ${failures.join(' | ')}`);
    e.status = lastStatus;
    throw e;
}

/** Gemini answers in Markdown; WhatsApp wants *bold* and plain bullets. */
function toWhatsApp(text, max = 3500) {
    let t = String(text || '')
        .replace(/^#{1,6}\s+(.*)$/gm, '*$1*')
        .replace(/\*\*(.+?)\*\*/g, '*$1*')
        .replace(/^(\s*)[*-]\s+/gm, '$1• ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (t.length > max) t = t.slice(0, max - 1).trimEnd() + '…';
    return t;
}

const SYSTEM = 'You are replying inside a WhatsApp chat. Be concise and direct. Use plain text; *single asterisks* for bold; ' +
    'no markdown tables, headings or code fences unless code is asked for. Keep it under about 250 words unless the user needs more.';

module.exports = { generate, hasKey, toWhatsApp, SYSTEM };
