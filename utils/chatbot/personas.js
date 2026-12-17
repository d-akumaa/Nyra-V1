'use strict';
/**
 * Chatbot personality (Nyra). Her voice lives in prompts/<id>.txt (edit those freely).
 *
 *   selfContained  true  -> the .txt already contains every rule (a prompt that already contains every rule)
 *                  false -> prompts/_shared.txt + a romance block are appended to the .txt
 *   romance        true  -> the owner can slowly build a romance with this persona (never sexual)
 *   names          words that call her up when a mod+ says them at the start of a message
 *   gif            what to search for when looking for stickers/GIFs of her
 *   match          words a GIF title must contain to be accepted (keeps strangers' GIFs out)
 *   packs          Telegram sticker pack names (needs TELEGRAM_BOT_TOKEN); more via CHATBOT_PACKS_<ID>=a,b
 *   pronouns       { poss, obj } used in menu text (default her/her)
 *   voice          her Edge TTS voice for voice-note replies ({ name, rate? }); override with CHATBOT_VOICE_<ID>=<voice name>
 */
const fs = require('fs');
const path = require('path');

const PERSONAS = {
    nyra: {
        id: 'nyra', name: 'Nyra', emoji: '🖤',
        blurb: "the bot's own personality: sassy, tsundere, loyal to her owner",
        selfContained: false, romance: false,
        names: ['nyra'],
        gif: 'anime tsundere', match: /./,
        packs: [],
        voice: { name: 'en-US-AnaNeural', rate: 1.08, pitch: '+10Hz' }
    }
};
const pronounsOf = p => p?.pronouns || { poss: 'her', obj: 'her' };

// Telegram sticker pack names live in packs.json (edit it freely; changes are picked up without a restart).
const PACKS_FILE = path.join(__dirname, 'packs.json');
let packsCache = { mtime: 0, data: {} };
function packsFor(id) {
    try {
        const st = fs.statSync(PACKS_FILE);
        if (st.mtimeMs !== packsCache.mtime) packsCache = { mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(PACKS_FILE, 'utf8')) };
    } catch { /* missing or invalid file: no packs */ }
    const env = (process.env[`CHATBOT_PACKS_${String(id).toUpperCase()}`] || '').split(',').map(x => x.trim()).filter(Boolean);
    // accept ["A","B"] and also the easy mistake ["A,B"] (split on commas/whitespace; pack names never contain them)
    const file = Array.isArray(packsCache.data?.[id]) ? packsCache.data[id].flatMap(x => String(x).split(/[,\s]+/)).map(x => x.trim()).filter(Boolean) : [];
    return [...new Set([...file, ...env])];
}

const dir = path.join(__dirname, 'prompts');
const read = f => { try { return fs.readFileSync(path.join(dir, f), 'utf8').trim(); } catch (e) { console.error(`[chatbot] missing prompt file ${f}:`, e.message); return ''; } };

const promptCache = new Map();
/** Full system prompt for a persona (cached; delete the cache entry or restart to reload edits). */
function systemPrompt(id) {
    if (promptCache.has(id)) return promptCache.get(id);
    const p = PERSONAS[id];
    if (!p) return '';
    let text = read(`${id}.txt`);
    if (!p.selfContained) text += '\n\n' + read('_shared.txt') + '\n\n' + read(p.romance ? '_romance_on.txt' : '_romance_off.txt');
    promptCache.set(id, text);
    return text;
}

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
const nameRes = Object.fromEntries(Object.values(PERSONAS).map(p => [
    p.id,
    // "nyra", "hey nyra", "yo nyra,": the name has to open the message
    new RegExp(`^\\s*(?:(?:hey|hi|hello|yo|oi|oh|ay|ayo|hiya|sup)[\\s,!.]+)?(?:${p.names.map(esc).join('|')})(?![\\p{L}\\p{N}])[\\s,:!.?~-]*`, 'iu')
]));

/** Which persona is being called by name at the start of `text`? -> { persona, rest } | null */
function calledByName(text) {
    const t = String(text || '');
    for (const p of Object.values(PERSONAS)) {
        const m = t.match(nameRes[p.id]);
        if (m) return { persona: p, rest: t.slice(m[0].length).trim() };
    }
    return null;
}

const byId = id => PERSONAS[String(id || '').toLowerCase()] || null;
const byAny = word => {
    const w = String(word || '').toLowerCase().trim();
    return Object.values(PERSONAS).find(p => p.id === w || p.names.includes(w)) || null;
};

// ───────────── "brain capacity" lines ─────────────
// Sent instead of an error when every AI provider is rate limited. Static text (no API call), in each
// persona's voice, always pointing people to the commands, which keep working.
const CAPACITY = {
    nyra: [
        "(╥﹏╥) my brain's at capacity right now, baka. use the commands for now, I'll be back soon.",
        "(￢_￢) too many spells cast today, my head is full. use the commands for now, senpai.",
        "(╥﹏╥) brain capacity reached... the commands still work, so use those while I recover."
    ]
};
/** A random capacity line for this persona (Nyra's if the persona is unknown). */
function capacityText(id) {
    const lines = CAPACITY[String(id || '').toLowerCase()] || CAPACITY.nyra;
    return lines[Math.floor(Math.random() * lines.length)];
}

module.exports = { PERSONAS, pronounsOf, packsFor, list: () => Object.values(PERSONAS), byId, byAny, systemPrompt, calledByName, capacityText, CAPACITY };
