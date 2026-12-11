'use strict';
/**
 * Round-robin pool of API keys x models, with cooldowns.
 *
 *  - Every request starts on the NEXT key (A, B, C, A, ...) so load is spread instead of exhausting key #1.
 *  - Within a request, models are tried best-first; for each model the other keys follow in rotation order.
 *  - A rate-limited (key, model) pair rests for the time the API asks for (retry-after), clamped to 5s..15min.
 *  - A rejected key (401/403) is skipped for an hour; a model a key can't use (404) is skipped until restart.
 *  - Other failures (timeouts, 5xx) rest that pair for 15s so the next message doesn't pay the timeout again.
 *
 * NOTE: Groq applies its limits per organization. Keys from the SAME account share one limit, so rotating
 * between them gains nothing; they help only when they belong to different accounts.
 */

const MIN_REST = 5 * 1000;
const MAX_REST = 15 * 60 * 1000;
const DEFAULT_REST = 60 * 1000;
const BAD_KEY_REST = 60 * 60 * 1000;
const ERROR_REST = 15 * 1000;

const mask = k => `…${String(k).slice(-4)}`;

/** "a, b\nc" -> ['a','b','c'] (unique, empty ignored). Accepts any number of strings. */
function parseKeys(...sources) {
    const out = [];
    for (const s of sources) {
        for (const k of String(s || '').split(/[\s,;]+/)) if (k && !out.includes(k)) out.push(k);
    }
    return out;
}

/** "7.66s", "2m59.56s", "250ms", "1h" -> ms (0 when unreadable). */
function parseDuration(v) {
    const s = String(v || '').trim();
    if (!s) return 0;
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);       // plain seconds
    let total = 0, hit = false;
    for (const m of s.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
        hit = true;
        total += Number(m[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2]]);
    }
    return hit ? Math.round(total) : 0;
}

/** Turn a failed request into what the pool should do about it. err: { status, headers, detail, message } */
function classify(err) {
    const status = Number(err?.status) || 0;
    const detail = String(err?.detail || err?.message || '');
    if (status === 429) {
        const h = err.headers || {};
        const retryAfterMs = parseDuration(h['retry-after']) || parseDuration(h['x-ratelimit-reset-tokens']) || parseDuration(h['x-ratelimit-reset-requests']);
        return { type: 'rate', retryAfterMs };
    }
    if (status === 401 || status === 403) return { type: 'badkey' };
    if ((status === 404 || status === 400) && /does not exist|decommission|no access|not found|not supported|unknown model/i.test(detail)) return { type: 'badmodel' };
    return { type: 'error' };
}

class KeyPool {
    /** @param {{models: string[], now?: () => number}} o */
    constructor({ models, now = Date.now }) {
        this.models = models;
        this.now = now;
        this.keys = [];
        this.rr = 0;
        this.rest = new Map();        // "key|model" -> resumes at (ms)
        this.badKey = new Map();      // key -> resumes at
        this.dead = new Set();        // "key|model" the key can't use at all
    }

    /** Call before every request: the key list may change (.env or key file edited). */
    setKeys(keys) {
        this.keys = [...keys];
        for (const m of [this.rest, this.badKey]) for (const k of m.keys()) if (!this.keys.includes(k.split('|')[0])) m.delete(k);
    }
    get size() { return this.keys.length; }

    usable(a) {
        const t = this.now();
        if ((this.badKey.get(a.key) || 0) > t) return false;
        if (this.dead.has(`${a.key}|${a.model}`)) return false;
        return (this.rest.get(`${a.key}|${a.model}`) || 0) <= t;
    }

    /** Ordered attempts for ONE request. Advances the rotation. */
    attempts() {
        const n = this.keys.length;
        if (!n) return [];
        const start = this.rr % n;
        this.rr = (this.rr + 1) % n;
        const out = [];
        for (const model of this.models) {
            for (let j = 0; j < n; j++) {
                const key = this.keys[(start + j) % n];
                const a = { key, model, label: mask(key) };
                if (this.usable(a)) out.push(a);
            }
        }
        return out;
    }

    /** @param {{type:'ok'|'rate'|'badkey'|'badmodel'|'error', retryAfterMs?:number}} outcome */
    report(a, outcome) {
        const t = this.now();
        const id = `${a.key}|${a.model}`;
        switch (outcome?.type) {
            case 'rate': {
                const wait = Math.min(Math.max(outcome.retryAfterMs || DEFAULT_REST, MIN_REST), MAX_REST);
                this.rest.set(id, t + wait);
                break;
            }
            case 'badkey': this.badKey.set(a.key, t + BAD_KEY_REST); break;
            case 'badmodel': this.dead.add(id); break;
            case 'error': this.rest.set(id, t + ERROR_REST); break;
            default: this.rest.delete(id);
        }
    }

    /** For logs / a status command: how many (key, model) pairs can be used right now. */
    status() {
        let ready = 0;
        for (const k of this.keys) for (const m of this.models) if (this.usable({ key: k, model: m })) ready++;
        return { keys: this.keys.length, models: this.models.length, ready, total: this.keys.length * this.models.length };
    }
}

module.exports = { KeyPool, parseKeys, parseDuration, classify, mask };
