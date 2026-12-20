'use strict';
/**
 * Short-term group chat memory: a small rolling window of what was said in each group, so a persona who is
 * talked to knows what the group has been saying (who said what a minute ago), not only what was said TO her.
 * The engine shows her the last few lines as context, and uses them when it updates the long-term group notes
 * (groupMemory.js).
 *
 *  - Kept in memory only (never written to disk), at most 120 lines per group, forgotten after 12 hours or a restart.
 *  - Nothing is recorded while the chatbot is off or quiet in that group, and `.chatbot memory clear` empties it.
 *  - Display names are normalised (fancy Unicode fonts -> plain letters) so "𝔉𝔯𝔞𝔫𝔠𝔬𝔦𝔰" and "François" are one person.
 *
 * Env: CHATBOT_GROUP_LISTEN=0 turns it off (personas then only see what is said to them).
 */
const MAX_LINES = 120;
const MAX_GROUPS = 200;
const TTL_MS = 12 * 60 * 60 * 1000;
const LINE_MAX = 220;
const NAME_MAX = 24;

const enabled = () => process.env.CHATBOT_GROUP_LISTEN !== '0';
let now = () => Date.now();
let seq = 0;
const groups = new Map();        // groupJid -> [{ seq, who, text, at }]

// invisible bidi marks WhatsApp wraps around @mentions (removed outright: "@Ada" stays "@Ada"), and control characters (a space)
const BIDI = new RegExp('[\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ufeff]', 'g');
const CONTROL = /[\u0000-\u001f\u007f]/g;

/** A display name as plain text: "𝑨𝒌𝒖𝒎𝒂❀" -> "Akuma", "𝔉𝔯𝔞𝔫𝔠𝔬𝔦𝔰" -> "Francois". '' when there is no usable name. */
function cleanName(raw) {
    const base = String(raw || '').normalize('NFKC').replace(BIDI, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
    if (!base || base.toLowerCase() === 'user') return '';
    const letters = base.replace(/[^\p{L}\p{N}\p{M} '._-]/gu, '').replace(/\s+/g, ' ').trim();
    return Array.from(letters || base).slice(0, NAME_MAX).join('');
}

/** One chat line as plain text (fancy fonts flattened, @mention marks and newlines removed, capped). */
const cleanText = raw => Array.from(String(raw || '').normalize('NFKC').replace(BIDI, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()).slice(0, LINE_MAX).join('');

/** Remember a line. Returns its number (so the engine can leave the current message out of the context), or 0. */
function observe(groupJid, who, text, uid = '') {
    if (!enabled() || !groupJid) return 0;
    const t = cleanText(text);
    if (!t) return 0;
    const list = groups.get(groupJid) || [];
    const entry = { seq: ++seq, who: cleanName(who) || 'someone', text: t, at: now(), uid: String(uid || '') };
    list.push(entry);
    while (list.length > MAX_LINES) list.shift();
    groups.delete(groupJid); groups.set(groupJid, list);                 // most recently active last
    while (groups.size > MAX_GROUPS) groups.delete(groups.keys().next().value);
    return entry.seq;
}

/** The last `n` lines as "Name: text", oldest first. `skipSeq` leaves out one line (the message being answered). */
function recent(groupJid, n = 10, { skipSeq = 0 } = {}) {
    if (!enabled()) return [];
    const cutoff = now() - TTL_MS;
    return (groups.get(groupJid) || [])
        .filter(e => e.at >= cutoff && e.seq !== skipSeq)
        .slice(-n)
        .map(e => `${e.who}: ${e.text}`);
}

/** Lines for a recap: the last `n`, optionally only those from the last `withinMs`. Returns [{ who, text, at }] oldest first. */
function window(groupJid, { n = 60, withinMs = TTL_MS } = {}) {
    if (!enabled()) return [];
    const cutoff = now() - Math.min(withinMs, TTL_MS);
    return (groups.get(groupJid) || []).filter(e => e.at >= cutoff).slice(-n).map(({ who, text, at }) => ({ who, text, at }));
}

/** Drop one person's lines (matched by id, or by name for lines recorded without one). Returns how many went. */
function forgetPerson(groupJid, uid, names = []) {
    const list = groups.get(groupJid);
    if (!list) return 0;
    const lower = new Set([...names].map(n => String(n).toLowerCase()));
    const keep = list.filter(e => !((uid && e.uid === String(uid)) || (!e.uid && lower.has(e.who.toLowerCase()))));
    groups.set(groupJid, keep);
    return list.length - keep.length;
}

/** Forget a group's recent chat. Returns how many lines went. */
function clear(groupJid) {
    const n = (groups.get(groupJid) || []).length;
    groups.delete(groupJid);
    return n;
}
const count = groupJid => (groups.get(groupJid) || []).length;

module.exports = { enabled, cleanName, cleanText, observe, forgetPerson, recent, window, clear, count, MAX_LINES, _test: { setClock: fn => { now = fn || (() => Date.now()); }, reset: () => { groups.clear(); seq = 0; } } };
