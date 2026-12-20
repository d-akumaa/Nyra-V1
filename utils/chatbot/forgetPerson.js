'use strict';
/**
 * Make a persona forget ONE person in a group: their lines in the recent group chat, and everything the group
 * notes / pending summary lines say about them. Names are the problem (the notes may call someone "Arthur" while
 * their WhatsApp name is "Lil Art"), so we collect every name the person is known by first:
 *   - their WhatsApp display name (and each word of it)
 *   - names they told the persona themselves ("my name is Arthur", "call me Art", "I'm Arthur")
 * and then remove whole sentences that mention any of them (a name match also counts when one name is the start of
 * the other: "Art" and "Arthur").
 */
const CLAIM = /\b(?:my name(?:'s| is)|call me|i am|i'm|im|this is|it's|its)\s+([A-Za-z][A-Za-z'-]{1,19})\b/gi;
const STOP = new Set(['not', 'just', 'so', 'a', 'an', 'the', 'here', 'back', 'fine', 'good', 'sorry', 'sure', 'ok', 'okay', 'tired', 'bored', 'happy', 'sad', 'new', 'lost', 'confused', 'trying', 'going', 'done', 'ready', 'also', 'still', 'only', 'very', 'really', 'in', 'on', 'at', 'from', 'with', 'your', 'you', 'me', 'him', 'her']);

const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N} '-]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Every name this person goes by, lowercase. `said` = what they typed to the persona (their own messages). */
function aliasesFor({ displayName = '', said = [] } = {}) {
    const out = new Set();
    const add = w => { const v = norm(w); if (v.length >= 3 && !STOP.has(v)) out.add(v); };
    const full = norm(displayName);
    if (full && full !== 'user' && full !== 'someone') { add(full); full.split(' ').forEach(add); }
    for (const line of said) { for (const m of String(line || '').matchAll(CLAIM)) add(m[1]); }
    return out;
}

const related = (a, b) => a === b || (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a)));

/** Does this text mention any of the names? */
function mentions(text, aliases) {
    if (!aliases.size) return false;
    const t = norm(text);
    for (const a of aliases) if (a.includes(' ') && t.includes(a)) return true;
    return t.split(' ').some(w => w.length >= 3 && [...aliases].some(a => !a.includes(' ') && related(w, a)));
}

/** The text without any sentence that mentions the person. */
function scrubText(text, aliases) {
    if (!aliases.size) return String(text || '');
    const parts = String(text || '').match(/[^.!?;]+[.!?;]*\s*/g) || [];
    return parts.filter(s => !mentions(s, aliases)).join('').replace(/\s{2,}/g, ' ').trim();
}

module.exports = { aliasesFor, mentions, scrubText, norm };
