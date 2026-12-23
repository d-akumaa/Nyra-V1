'use strict';
// A quiet logger for Baileys. The socket used to run with pino level "silent", which hid every decryption
// failure. This one prints only errors, as one short line each (sender, message id, reason) instead of
// pino's multi-kilobyte JSON dumps, and collapses repeats within a minute. Lines that differ only in the message id count as repeats
// (a backlog of 170 undecryptable messages from one sender is one line plus a count, not 170 lines).

const DEDUPE_MS = 60 * 1000;
const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60, silent: 100 };

function describe(obj) {
    if (!obj || typeof obj !== 'object') return '';
    const parts = [];
    const err = obj.err || obj.error;
    if (err) parts.push(String(err.message || err).slice(0, 160));
    const key = obj.key || (obj.node && obj.node.attrs);
    if (key) {
        const from = key.remoteJid || key.from;
        const who = key.participant;
        const bits = [from && `from=${String(from).split('@')[0]}`, who && `by=${String(who).split('@')[0]}`, key.id && `id=${key.id}`, key.type && `type=${key.type}`].filter(Boolean);
        if (bits.length) parts.push(bits.join(' '));
    }
    return parts.join(' | ');
}

function createBaileysLogger({ log = (m) => console.log(m), level = 'error', now = () => Date.now(), onError = null } = {}) {
    const min = LEVELS[level] ?? LEVELS.error;
    const recent = new Map();                           // line -> { at, hidden }
    const emit = (name, a, b) => {
        if (LEVELS[name] >= LEVELS.error && onError) { try { onError(a, b); } catch (_) { /* never let a hook break Baileys */ } }
        if (LEVELS[name] < min) return;
        const text = typeof a === 'string' ? a : (typeof b === 'string' ? b : '');
        const detail = typeof a === 'object' ? describe(a) : '';
        const line = `[baileys] ${name}: ${text}${detail ? ` | ${detail}` : ''}`.slice(0, 400);
        const t = now();
        const sig = line.replace(/\bid=\S+/g, 'id=*');           // same sender / chat / reason, any message id
        const seen = recent.get(sig);
        if (seen && t - seen.at < DEDUPE_MS) { seen.hidden++; return; }
        if (seen && seen.hidden) log(`${line} (+${seen.hidden} similar in the last minute)`);
        else log(line);
        recent.set(sig, { at: t, hidden: 0 });
        if (recent.size > 200) for (const [k, v] of recent) if (t - v.at > DEDUPE_MS) recent.delete(k);
    };
    const logger = { level };
    for (const name of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) logger[name] = (a, b) => emit(name, a, b);
    logger.child = () => logger;
    return logger;
}

module.exports = { createBaileysLogger, describe };
