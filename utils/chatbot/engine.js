'use strict';
/**
 * Chat engine for every persona: LLM provider chain, per-person memory, friend/enemy bond,
 * owner romance (only for personas with romance:true) and the hidden [[mood:.. rel:.. sticker:..]] tag.
 * Ported from the Frieren kit and made persona-aware: memory is kept per (persona, person).
 *
 * Providers, in order:  Groq key pool -> OpenRouter (OPENROUTER_API_KEY) -> LLM7 (opt-in) -> Pollinations (keyless).
 * Groq: GROQ_API_KEYS=keyA,keyB,keyC (comma separated; GROQ_API_KEY also works) or data/groq_api_key.txt
 *   (one key per line or comma separated). Requests ROTATE across the keys (see keypool.js), and each
 *   (key, model) pair rests when it is rate limited. Keys from one Groq account share its limit.
 * When every provider is rate limited the person gets a persona-themed "brain capacity" line, not an error.
 * Pollinations (low quality, no key) only runs when nothing else is configured, or with CHATBOT_KEYLESS=1.
 * Env: GROQ_MODELS · OPENROUTER_MODEL · CHATBOT_TIMEOUT_MS=15000 · CHATBOT_MEMORY_TURNS=8 · CHATBOT_LOVE_PACE=1
 *      CHATBOT_MEMORY_FILE (override the memory file path)
 */
const fs = require('fs');
const path = require('path');
const http = require('../http');                       // IPv4 + DNS-fallback axios
const personas = require('./personas');
const groupMemory = require('./groupMemory');
const groupChat = require('./groupChat');
const { KeyPool, parseKeys, classify } = require('./keypool');

const TIMEOUT = Math.max(4000, Number(process.env.CHATBOT_TIMEOUT_MS) || 15000);
const MEMORY_TURNS = Math.max(2, Number(process.env.CHATBOT_MEMORY_TURNS) || 8);
const MAX_REPLY_CHARS = 900;
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const LLM7_URL = process.env.LLM7_BASE_URL || 'https://api.llm7.io/v1/chat/completions';
const POLLINATIONS_URL = process.env.POLLINATIONS_URL || 'https://text.pollinations.ai/openai';
// Groq limits tokens-per-minute PER MODEL, so we chain several: when one is rate limited the next one answers.
const GROQ_MODELS = (process.env.GROQ_MODELS || process.env.GROQ_MODEL || 'openai/gpt-oss-120b,openai/gpt-oss-20b,llama-3.1-8b-instant')
    .split(',').map(s => s.trim()).filter(Boolean);
const OPENROUTER_MODEL = process.env.OPENROUTER_MODEL || 'openrouter/free';
const LLM7_MODELS = (process.env.CHATBOT_LLM7_MODELS || '').split(',').map(s => s.trim()).filter(Boolean);   // off unless you list models; the free ones keep changing
const DATA = path.join(__dirname, '..', '..', 'data');

const keyFrom = (envName, file) => {
    if (process.env[envName]) return process.env[envName].trim();
    try { return fs.readFileSync(path.join(DATA, file), 'utf8').trim(); } catch { return ''; }
};
const readFile = file => { try { return fs.readFileSync(path.join(DATA, file), 'utf8'); } catch { return ''; } };
/** Every Groq key we know: GROQ_API_KEYS (comma separated), GROQ_API_KEY, and data/groq_api_key.txt. Re-read each call. */
const groqKeys = () => parseKeys(process.env.GROQ_API_KEYS, process.env.GROQ_API_KEY, readFile('groq_api_key.txt'));
const openrouterKey = () => keyFrom('OPENROUTER_API_KEY', 'openrouter_key.txt');
const groqPool = new KeyPool({ models: GROQ_MODELS });

const SOFT_ERROR = '...my head went blank for a moment. ask me again in a bit?';

// ───────────── memory: one history per (persona, person), saved to disk ─────────────
const MEM_FILE = process.env.CHATBOT_MEMORY_FILE || path.join(DATA, 'chatbot_memory.json');
const MAX_ENTRIES = 3000;
const memory = new Map();                    // "persona|u:digits" -> { messages, rel, grudge, love, loveDay, loveDays, loveToday, at }
try {
    for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(MEM_FILE, 'utf8')))) if (v && Array.isArray(v.messages)) memory.set(k, v);
} catch { /* first run */ }

let saveTimer = null;
function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        try {
            fs.mkdirSync(DATA, { recursive: true });
            fs.writeFileSync(MEM_FILE + '.tmp', JSON.stringify(Object.fromEntries(memory)));
            fs.renameSync(MEM_FILE + '.tmp', MEM_FILE);
        } catch (e) { console.error('[chatbot] could not save memory:', e.message); }
    }, 5000);
    if (saveTimer.unref) saveTimer.unref();
}
process.once('beforeExit', () => { try { fs.writeFileSync(MEM_FILE, JSON.stringify(Object.fromEntries(memory))); } catch {} });

/** Same person = same key in every group and DM, per persona. `jid` should be the resolved phone JID. */
const userKey = (personaId, jid) => `${personaId}|u:${String(jid || '').split('@')[0].split(':')[0]}`;

function touch(key, m) {
    m.at = Date.now();
    memory.delete(key); memory.set(key, m);
    while (memory.size > MAX_ENTRIES) memory.delete(memory.keys().next().value);
    scheduleSave();
}
function remember(key, role, content) {
    const m = memory.get(key) || { messages: [], at: 0 };
    m.messages.push({ role, content: String(content).slice(0, 500) });
    while (m.messages.length > MEMORY_TURNS * 2) m.messages.shift();
    touch(key, m);
}
const recall = key => memory.get(key)?.messages || [];
/** Forget the conversation and any grudge, but NOT the bond score - unless `all`. */
function forget(key, all = false) {
    const m = memory.get(key);
    if (m && !all && (m.rel || m.love)) { m.messages = []; m.grudge = ''; touch(key, m); }
    else { memory.delete(key); scheduleSave(); }
}

// ───────────── language filters ─────────────
const PROFANE = /\b(?:f+u+c+k\w*|sh[i1]+t\w*|b[i1]tch\w*|a+ss+h[o0]le\w*|dick\w*|pussy|cunt\w*|motherf\w+|bastard|wtf)\b/gi;
const INVENTED = /\b(?:our (?:last|earlier|previous) (?:conversation|chat|talk)|(?:was|been) (?:just )?thinking about (?:you|our|your)|last summer|our trip|trip to the coast|i remember(?:ed)? you|you (?:were|mentioned)[^.?!]{0,25}(?:planning|going) to|(?:got|came) back (?:to|from) the inn|at the inn|the library|latest volume|how'?s (?:that|your)[^.?!]{0,20}(?:going|project|story)|got back from)\b/gi;
const hasProfanity = t => { PROFANE.lastIndex = 0; return PROFANE.test(String(t || '')); };
const maskProfanity = t => String(t || '').replace(PROFANE, '***');

// ───────────── bond (friend/enemy), -100..100 ─────────────
const TIERS = [
    [-60, 'enemy', 'openly hostile to this person: cold, curt, sarcastic, holds a grudge, makes them earn it back'],
    [-25, 'rival', 'dislikes this person a bit: sharp, competitive, quick to snark'],
    [25, 'neutral', 'no strong feelings: polite and normal, playful teasing is fine'],
    [60, 'friend', 'likes this person: warm, affectionately teasing, remembers their details'],
    [101, 'best friend', 'very close: comfortable, protective, inside jokes, openly fond']
];
const tierOf = score => TIERS.find(t => score < t[0]) || TIERS[TIERS.length - 1];
function getRel(key) {
    const m = memory.get(key);
    const score = m?.rel || 0;
    const t = tierOf(score);
    return { score, tier: t[1], hint: t[2], grudge: m?.grudge || '' };
}
function adjustRel(key, delta, note) {
    delta = Math.max(-8, Math.min(8, Math.round(Number(delta) || 0)));
    const m = memory.get(key) || { messages: [], at: Date.now() };
    const before = m.rel || 0;
    m.rel = Math.max(-100, Math.min(100, before + delta));
    if (note && delta <= -4) m.grudge = String(note).slice(0, 120);
    if (m.rel >= 10 && delta > 0 && before < 10) m.grudge = '';
    touch(key, m);
    return getRel(key);
}
const INSULT_RE = /(stupid|dumb|idiot|useless|trash|garbage|shut ?up|ugly|loser|suck|hate you|bitch|fuck you|worst bot|annoying)/i;
const NICE_RE = /(thank(?:s| you)|love you|ily|you'?re (?:the best|cool|awesome|amazing|goated)|appreciate|good (?:girl|boy|bot)|sorry|apolog|my bad|forgive)/i;
const SORRY_RE = /(sorry|apolog|my bad|forgive me|i was wrong)/i;
function heuristicRel(text) {
    const t = String(text || '');
    if (SORRY_RE.test(t)) return 3;
    if (INSULT_RE.test(t) && !/(lol|lmao|haha|jk)/i.test(t)) return -3;
    if (NICE_RE.test(t)) return 2;
    return 0;
}
const relLine = r => `[Your relationship with this person: ${r.tier} (${r.score}). ${r.hint}.${r.grudge ? ` Grudge: ${r.grudge}.` : ''}]`;

// ───────────── owner-only slow-burn romance (personas with romance:true) ─────────────
const LOVE_PACE = Math.max(0.2, Number(process.env.CHATBOT_LOVE_PACE) || 1);   // 1 = ~2-3 weeks of daily chatting
const LOVE_STAGES = [
    [10, 'bland', 'This is your owner and you know it. Be polite, plain and neutral with them: no warmth beyond basic courtesy, no affection, no flirting. Treat them almost like anyone else.'],
    [25, 'friendly', 'You have started to know them. Slightly warmer than with others, a little curious about them, light teasing in your own style. Still no romance.'],
    [45, 'fond', 'You enjoy their company and it quietly shows: you notice them, remember what they said, tease gently. Understated hints that you like them, nothing more.'],
    [70, 'smitten', 'You have a crush on them. You get a little flustered and shy, admit in your own way that you like talking to them and are glad when they check on you.'],
    [90, 'together', 'You are in a relationship with them. Openly affectionate in your own style: you missed them, you care how their day went, you may use a gentle pet name very rarely. Never gushing, never sexual.'],
    [101, 'devoted', 'You are deeply devoted to them. Tender, protective and sincere in your own way, sometimes teasing. Never sexual, never gushing.']
];
const loveStage = v => LOVE_STAGES.find(t => v < t[0]) || LOVE_STAGES[LOVE_STAGES.length - 1];
const dayStr = () => new Date().toISOString().slice(0, 10);
function getLove(key) {
    const m = memory.get(key);
    const v = Math.max(0, Math.min(100, Math.round(m?.love || 0)));
    const st = loveStage(v);
    return { value: v, stage: st[1], hint: st[2], days: m?.loveDays || 0 };
}
/** Owner checked in: first message of a new day counts most; kindness helps, rudeness hurts. */
function loveCheckIn(key, relDelta = 0) {
    const m = memory.get(key) || { messages: [], at: Date.now() };
    const today = dayStr();
    let gain = 0;
    if (m.loveDay !== today) {
        const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
        m.loveDays = (m.loveDay === yesterday ? (m.loveDays || 0) + 1 : 1);
        m.loveDay = today; m.loveToday = 0;
        gain += 2;
    }
    if ((m.loveToday || 0) < 4) gain += 1;
    if (relDelta > 0 && (m.loveToday || 0) < 5) gain += 1;
    gain = Math.round(gain * LOVE_PACE * 10) / 10;
    m.loveToday = (m.loveToday || 0) + gain;
    m.love = Math.max(0, Math.min(100, (m.love || 0) + gain - (relDelta <= -4 ? 2 : 0)));
    touch(key, m);
    return getLove(key);
}
const loveLine = l => `[This person is your OWNER, the one who runs you. Your feelings for them: ${l.stage} (${l.value}/100). ${l.hint} Never mention the number.]`;
const ownerFriendLine = '[This person is your OWNER, the one who runs you. Treat them as a trusted close friend: loyal, comfortable, fond in your own way. No romance.]';

// ───────────── reply parsing / cleaning ─────────────
const MOOD_NAMES = ['laugh', 'roast', 'smug', 'sleepy', 'sad', 'love', 'shy', 'surprise', 'angry', 'confused', 'hungry', 'hello', 'bye', 'happy', 'neutral'];
function parseTag(raw) {
    let text = String(raw || '');
    const out = { mood: null, rel: null, sticker: null, action: null };
    // every [[...]] tag counts (the model may split them: [[mood:..]] [[do: ..]]); a later one overrides an earlier one
    for (const m of text.matchAll(/\[\[\s*([^\]]*?)\s*\]\]?/g)) {
        let body = m[1];
        // `do:` runs to the end of its tag: "do: play soft and wet". It is only a request; the router validates it.
        const act = body.match(/\bdo\s*[:=]\s*([\s\S]*)$/i);
        if (act) {
            // anything like "mood:happy" after the call still belongs to the tag, not to the command's arguments
            const split = act[1].search(/\s+(?:mood|rel|sticker)\s*[:=]/i);
            const a = (split < 0 ? act[1] : act[1].slice(0, split)).trim();
            body = body.slice(0, act.index) + ' ' + (split < 0 ? '' : act[1].slice(split));
            out.action = a || null;
        }
        const mood = (body.match(/mood\s*[:=]\s*([a-z]+)/i) || [])[1];
        const rel = (body.match(/rel\s*[:=]\s*([+-]?\d+)/i) || [])[1];
        const st = (body.match(/sticker\s*[:=]\s*([a-z]+)/i) || [])[1];
        if (mood && MOOD_NAMES.includes(mood.toLowerCase())) out.mood = mood.toLowerCase();
        if (rel != null) out.rel = Number(rel);
        if (st) out.sticker = st.toLowerCase();
    }
    text = text.replace(/\[\[[^\]]*\]\]?/g, '').replace(/\[\[[^\]]*$/, '').replace(/\s+$/, '').trim();
    return { text, ...out };
}

function cleanReply(text, personaName = '') {
    const nameRe = personaName ? new RegExp(`^\\s*${personaName}\\s*[:：-]\\s*`, 'i') : null;
    let v = String(text || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<think>[\s\S]*$/i, '')
        .replace(/^\s*(?:assistant|bot)\s*[:：-]\s*/i, '');
    if (nameRe) v = v.replace(nameRe, '');
    v = v
        .replace(/^\s*[\[(]?\s*(?:voice ?note|voice ?message|voice|vn|audio)\s*[\])]?\s*[:：-]\s*/i, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^#+\s*/gm, '').replace(/^\s*[-•]\s+/gm, '')
        .replace(/^["“](.*)["”]$/s, '$1')
        .trim();
    if (v.length > MAX_REPLY_CHARS) {
        const cut = v.slice(0, MAX_REPLY_CHARS);
        const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('... '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
        v = (end > 120 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '...').trim();
    }
    return v;
}

// ───────────── providers ─────────────
async function post(url, key, model, messages, { temperature = 0.9, max_tokens = 220, headers = {} } = {}) {
    const body = { model, messages, temperature, max_tokens, stream: false };
    if (/gpt-oss/i.test(model) && url.includes('groq')) body.reasoning_effort = 'low';   // keep the "thinking" short
    let res;
    try {
        res = await http.post(url, body, {
            headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers },
            timeout: TIMEOUT
        });
    } catch (e) {
        const apiMsg = e.response ? String(e.response.data?.error?.message || JSON.stringify(e.response.data)).slice(0, 120) : '';
        const detail = e.response ? `${e.response.status}: ${apiMsg}` : e.message;
        const err = new Error(`${url.split('/')[2]} ${detail}`);
        err.status = e.response?.status || 0;                 // lets the key pool tell rate limits from bad keys from outages
        err.headers = e.response?.headers || {};
        err.detail = apiMsg || e.message;
        throw err;
    }
    const text = res.data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('empty response');
    return text.trim();
}

let warnedNoKey = false;
let lastProvider = null;
/**
 * One completion. Groq goes first, rotating across every key (keypool.js); then OpenRouter; then the keyless
 * fallbacks if enabled. If nothing answers because of rate limits, the error carries code 'CAPACITY'.
 */
async function complete(messages) {
    const tries = [];
    const gKeys = groqKeys();
    groqPool.setKeys(gKeys);
    for (const a of groqPool.attempts()) {
        tries.push({ name: `groq:${a.model} ${a.label}`, groq: a, run: () => post(GROQ_URL, a.key, a.model, messages, { temperature: 0.6 }) });
    }
    const oKey = openrouterKey();
    if (oKey) tries.push({ name: `openrouter:${OPENROUTER_MODEL}`, run: () => post(OPENROUTER_URL, oKey, OPENROUTER_MODEL, messages, { temperature: 0.7, headers: { 'X-Title': 'NYRA chatbot' } }) });
    const configured = gKeys.length > 0 || !!oKey || LLM7_MODELS.length > 0;
    if (!configured && !warnedNoKey) {
        warnedNoKey = true;
        console.error('[chatbot] no GROQ_API_KEYS / OPENROUTER_API_KEY (.env or data/groq_api_key.txt): using the keyless fallback, quality is lower. Free Groq key: https://console.groq.com');
    }
    for (const m of LLM7_MODELS) tries.push({ name: `llm7:${m}`, run: () => post(LLM7_URL, process.env.LLM7_API_KEY || 'unused', m, messages, { temperature: 0.8 }) });
    // keyless Pollinations only when nothing else is configured, or when asked for: its replies drift out of persona
    if (process.env.CHATBOT_KEYLESS === '1' || !configured) {
        tries.push({ name: 'pollinations', run: () => post(POLLINATIONS_URL, '', 'openai', messages, { temperature: 0.8 }) });
    }
    if (!tries.length) {                       // every key is resting
        const e = new Error('every AI provider is resting (rate limited)');
        e.code = 'CAPACITY';
        throw e;
    }

    let last, ran = 0, rateLimited = false;
    for (const t of tries) {
        if (t.groq && !groqPool.usable(t.groq)) continue;   // an earlier attempt in this request just ruled this key/model out
        ran++;
        try {
            const r = await t.run();
            if (t.groq) groqPool.report(t.groq, { type: 'ok' });
            lastProvider = t.name;
            if (!/^groq/.test(t.name)) console.warn(`[chatbot] answered by ${t.name} (lower quality than Groq)`);
            else if (ran > 1) console.log(`[chatbot] answered by ${t.name} after ${ran - 1} failed attempt(s)`);
            return r;
        } catch (e) {
            last = e;
            const outcome = classify(e);
            if (outcome.type === 'rate') rateLimited = true;
            if (t.groq) {
                groqPool.report(t.groq, outcome);
                if (outcome.type === 'badkey') console.error(`[chatbot] Groq key ${t.groq.label} was rejected (HTTP ${e.status}), skipping it for an hour`);
                else if (outcome.type === 'badmodel') console.error(`[chatbot] ${t.groq.model} is not available to Groq key ${t.groq.label}, skipping it from now on`);
                else console.error(`[chatbot] ${t.name} failed:`, e.message);
            } else console.error(`[chatbot] ${t.name} failed:`, e.message);
        }
    }
    const err = last || new Error('all providers failed');
    if (rateLimited || !last) err.code = 'CAPACITY';
    throw err;
}

/** Strip raw @mentions of the bot. */
const stripMentions = text => String(text || '').replace(/@\d{5,}/g, ' ').replace(/\s+/g, ' ').trim();

/** Fold a group's newly collected chat lines into its running notes. Fire-and-forget: a failure only delays the update. */
function refreshGroupNotes(personaId, groupJid) {
    const job = groupMemory.take(personaId, groupJid);
    if (!job) return;
    const name = personas.byId(personaId)?.name || personaId;
    complete(groupMemory.summaryMessages(name, job.notes, job.lines, groupChat.recent(groupJid, 40)))
        .then(raw => {
            const notes = groupMemory.cleanNotes(maskProfanity(raw));
            if (notes) groupMemory.commit(personaId, groupJid, job, notes); else groupMemory.fail(personaId, groupJid);
        })
        .catch(e => { groupMemory.fail(personaId, groupJid); console.error('[chatbot] group notes update failed:', e?.message || e); });
}

/**
 * One in-character reply.
 * @param {string} personaId
 * @param {string} key       memory key from userKey()
 * @param {string} text      what the user said (persona name already stripped)
 * @param {object} opts      { speaker, quotedText, isOwner, bareCall, toolBlock, groupJid, groupSeq, viaVoice }   groupJid (groups only) switches on
 *                          the per-group notes and the recent group chat (groupSeq = this message's line in it, left out of the context);
 *                          viaVoice 'heard' | 'asked' tells her the reply goes out as a voice note
 * @returns {{text, mood, sticker, rel, love, error?}}
 */
async function replyFull(personaId, key, text, { speaker = '', quotedText = '', isOwner = false, bareCall = false, toolBlock = '', groupJid = '', groupSeq = 0, viaVoice = '' } = {}) {
    const persona = personas.byId(personaId);
    if (!persona) throw new Error(`unknown persona ${personaId}`);

    const cleaned = stripMentions(text);
    const empty = !cleaned && !quotedText;
    const clean = (bareCall || empty)
        ? '[only said your name to get your attention - reply with a short, fresh "yes?"-style acknowledgement in your own voice]'
        : (cleaned || String(text || '').trim());

    // her own earlier words are already in memory; quoting them back only made her echo herself
    let qt = quotedText ? maskProfanity(String(quotedText)) : '';
    if (qt && recall(key).some(m => m.role === 'assistant' && m.content.includes(qt.slice(0, 40)))) qt = '';
    const quoted = qt ? `[Replying to "${qt.slice(0, 200)}"] ` : '';
    const userLine = `${speaker ? speaker + ': ' : ''}${quoted}${clean.slice(0, 800)}`;

    const rel0 = getRel(key);
    const hist = recall(key);
    const love0 = isOwner && persona.romance ? getLove(key) : null;
    const ownerNote = isOwner ? (love0 ? loveLine(love0) : (persona.romance ? '' : ownerFriendLine)) : '';
    const notes = groupJid ? groupMemory.getNotes(personaId, groupJid) : '';
    // what the group has been saying lately (everyone, not only what was said to her), and her private notes about it
    const recent = groupJid ? groupChat.recent(groupJid, 10, { skipSeq: groupSeq }) : [];
    const refs = [notes ? 'the group notes' : '', recent.length ? 'the recent group chat' : ''].filter(Boolean).join(' or ');
    const ONPOINT = refs
        ? `[Answer the message above directly in 1-2 short sentences. You may bring up something from ${refs} when it really fits (an inside joke, who someone is, what someone just said), casually and never as a recital. Never invent trips, plans or events that are not in ${refs} or this chat. If you do not know a person or thing, say so.]`
        : '[Answer the message above directly in 1-2 short sentences. Do not mention past conversations, trips, plans or anything the person has not said in this chat.]';
    // these ride on the user turn (like toolBlock): the cached persona prompt never changes, and text that came
    // from group members is never given system-level weight
    const notesBlock = notes ? `[Your private notes about this group chat, written from earlier chats here: ${notes}]` : '';
    const recentBlock = recent.length ? `[Recent group chat, oldest first, for context only (the people named here are in this group): ${recent.join(' | ')}]` : '';
    const voiceBlock = viaVoice === 'asked'
        ? '[They asked for a voice note. Just answer their message normally in your own words: your reply is turned into a voice note automatically. Never say you are sending or recording one.]'
        : viaVoice === 'heard'
            ? '[Their message was a voice note (transcribed above). Just answer it normally in your own words: your reply is turned into a voice note automatically. Never say you are sending or recording one.]'
            : '';
    const messages = [
        { role: 'system', content: personas.systemPrompt(personaId) },
        ...hist,
        // toolBlock (only present when the message mentions something a plugin can do) rides on the user turn, so the
        // cached persona prompt never changes and plain chat never pays for the tool list
        { role: 'user', content: `${userLine}\n${relLine(rel0)}${ownerNote ? '\n' + ownerNote : ''}${notesBlock ? '\n' + notesBlock : ''}${recentBlock ? '\n' + recentBlock : ''}${voiceBlock ? '\n' + voiceBlock : ''}\n${ONPOINT}${toolBlock ? '\n' + toolBlock : ''}` }
    ];

    const known = hist.map(m => m.content).join(' ') + ' ' + userLine + ' ' + notes + ' ' + recent.join(' ');
    const invented = t => {
        INVENTED.lastIndex = 0;
        const hit = String(t).match(INVENTED);
        return !!hit && !(love0 && love0.value >= 45 && /thinking about you/i.test(hit[0])) &&
            !new RegExp(hit[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(known);
    };

    let tag = { text: '', mood: null, rel: null, sticker: null, action: null };
    let capacity = false;
    try {
        tag = parseTag(await complete(messages));
        if (invented(tag.text)) {
            tag = parseTag(await complete([...messages, { role: 'system', content: "Your draft talked about past conversations, trips, plans or events that never happened. Rewrite it: answer ONLY the user's last message, directly, in 1-2 short sentences, with nothing invented." }]));
            if (invented(tag.text)) tag.text = /\?\s*$/.test(userLine) ? "hm. i'm not sure what you mean. ask me again?" : 'hm?';
        }
        if (hasProfanity(tag.text)) {
            tag = parseTag(await complete([...messages, { role: 'system', content: 'Your last draft contained a swear word. Write the reply again with NO profanity at all, in character, as a normal sentence. Never answer with a single swear word.' }]));
            if (hasProfanity(tag.text)) tag.text = tag.text.replace(PROFANE, '...');
            if (!tag.text.replace(/[^\p{L}]/gu, '')) tag.text = "no. i don't say things like that.";
        }
    } catch (e) {
        capacity = e?.code === 'CAPACITY';
        console.error(capacity ? '[chatbot] every provider is rate limited right now' : '[chatbot] every provider failed:', e?.message || e);
        // a rewrite just failed: never send the draft that needed rewriting
        // (and an action that came with an untrustworthy draft is not run either)
        if (hasProfanity(tag.text)) { tag.text = tag.text.replace(PROFANE, '...'); tag.action = null; }
        else if (invented(tag.text)) { tag.text = ''; tag.action = null; }
    }

    const out = cleanReply(tag.text, persona.name) || (/^\s*\*[^*]+\*\s*$/.test(tag.text) ? tag.text.trim() : '');
    const action = tag.action || null;       // a REQUEST from the model ("play soft and wet"); the router validates it
    if (!out && !action && capacity) return { text: personas.capacityText(personaId), mood: 'sad', sticker: 'no', rel: rel0, error: true, capacity: true };   // not stored
    if (!out && !action) return { text: SOFT_ERROR, mood: 'sad', sticker: 'no', rel: rel0, error: true };   // not stored

    remember(key, 'user', userLine);
    if (out) remember(key, 'assistant', out);
    const delta = tag.rel != null ? tag.rel : heuristicRel(clean);
    const rel = delta ? adjustRel(key, delta, delta <= -4 ? clean : '') : rel0;
    const love = isOwner && persona.romance ? loveCheckIn(key, delta) : null;
    if (groupJid && out) groupChat.observe(groupJid, persona.name, out);          // she is part of the chat too
    if (groupJid && out && groupMemory.record(personaId, groupJid, { speaker, said: clean, reply: out })) refreshGroupNotes(personaId, groupJid);
    return { text: out, mood: tag.mood, sticker: tag.sticker, rel, love, action };
}

/** Human-feeling pause (ms) before sending. */
const typingDelay = text => Math.min(1400, 250 + String(text || '').length * 8);

module.exports = { replyFull, complete, userKey, groupKeys: groqKeys, getRel, getLove, forget, recall, typingDelay, parseTag, cleanReply, providerInfo: () => ({ last: lastProvider, groq: groqPool.status() }), SOFT_ERROR };
