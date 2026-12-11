'use strict';
/**
 * Persona stickers: after (or instead of) a text reply a persona can send a sticker matching her mood.
 *
 * Backup) Klipy, using the KLIPY_API_KEY the bot already has for .klipy. The persona's mood ("laugh",
 *    "smug", "shy"...) becomes a search like "anime tsundere laughing"; a result is picked, converted to a
 *    512x512 WebP with ffmpeg and tagged with the persona's name as the pack name.
 * First) Telegram sticker packs: TELEGRAM_BOT_TOKEN in .env, pack names in utils/chatbot/packs.json
 *    (or CHATBOT_PACKS_<NAME>=a,b). A pack name is the last part of its link: t.me/addstickers/NAME.
 *    Each sticker's emoji is matched to the mood. (Tried first; Klipy is the backup.)
 *
 * Env: CHATBOT_STICKERS=0 turns stickers off · CHATBOT_STICKER_RATE=0.55 (0-1, chance when the model has no strong opinion)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const http = require('../http');
let WebP = null; try { WebP = require('node-webpmux'); } catch { /* sticker pack name just won't be written */ }
const personas = require('./personas');

let config = {};
try { config = require('../../config'); } catch { /* keyless */ }

const RATE = (() => { const n = Number(process.env.CHATBOT_STICKER_RATE); return n >= 0 && n <= 1 ? n : 0.95; })();
const MAX_BYTES = 950 * 1024;
const AUTHOR = process.env.CHATBOT_STICKER_AUTHOR || 'NYRA';

const MOODS = {
    laugh: { words: /\b(lol|lmao|lmfao|haha+|hehe|rofl|funny|joke|hilarious)\b|😂|🤣/i, emoji: ['😂', '🤣', '😆', '😹', '😄'], q: ['laughing', 'funny', 'giggle'] },
    sleepy: { words: /\b(sleep|sleepy|tired|nap|yawn|exhausted|bed|rest)\b|😴/i, emoji: ['😴', '💤', '🥱', '😪'], q: ['sleepy', 'yawn', 'sleeping'] },
    sad: { words: /\b(sad|cry|crying|lonely|miss|hurt|alone|lost)\b|😢|😭/i, emoji: ['😢', '😭', '😞', '😔', '🥺'], q: ['sad', 'crying', 'lonely'] },
    love: { words: /\b(love|cute|adorable|kiss|crush|pretty|beautiful)\b|❤|😍|🥰/i, emoji: ['❤️', '😍', '🥰', '😘', '💕', '😊'], q: ['happy', 'smile', 'heart'] },
    shy: { words: /\b(shy|blush|embarrass|awkward|flustered)\b|😳/i, emoji: ['😳', '🥺', '😅', '☺️', '😊'], q: ['blush', 'embarrassed', 'flustered'] },
    smug: { words: /\b(obviously|of course|easy|told you|naturally|goated|legend)\b|😏|😎/i, emoji: ['😏', '😎', '😌', '🙂'], q: ['smug', 'smirk', 'proud'] },
    surprise: { words: /\b(wow|omg|no way|really\?|shocked|unbelievable|crazy)\b|😮|😲|🤯/i, emoji: ['😮', '😲', '😯', '🤯', '😱'], q: ['surprised', 'shocked', 'wow'] },
    angry: { words: /\b(angry|mad|annoyed|hate|shut up|rude|ugh)\b|😠|😡/i, emoji: ['😠', '😡', '😤', '🙄'], q: ['angry', 'annoyed', 'glare'] },
    confused: { words: /\b(confus|huh|idk|no idea|unsure|strange|weird|why)\b|🤔/i, emoji: ['🤔', '😕', '🧐', '🤨', '😶'], q: ['confused', 'thinking', 'huh'] },
    hungry: { words: /\b(hungry|food|eat|eating|cake|sweet|dessert|snack|jollof|tea)\b|🍰|😋|🤤/i, emoji: ['😋', '🤤', '🍰', '🍡', '😊'], q: ['eating', 'food', 'sweets'] },
    hello: { words: /^\s*(hi+|hello+|hey+|yo+|sup|wassup|good (morning|afternoon|evening))\b|👋/i, emoji: ['👋', '🙋', '🙂', '😊'], q: ['wave', 'hello', 'smile'] },
    bye: { words: /\b(bye|goodnight|good night|cya|see you|gtg|later)\b/i, emoji: ['👋', '😴', '🙂', '😊'], q: ['bye', 'waving', 'leaving'] },
    happy: { words: /\b(thank|thanks|nice|great|awesome|congrat|yay|happy|glad|proud|cool|amazing)\b|😊|🙂|😁/i, emoji: ['😊', '🙂', '😄', '😁', '☺️', '🥰', '😌'], q: ['smile', 'happy', 'cute'] },
    roast: { words: /\b(roast|burn|owned|cooked|clowned|bozo|skill issue|ratio)\b|💀/i, emoji: ['😏', '😎', '🙄', '😒', '😈', '🤭', '😹'], q: ['smug', 'unimpressed', 'stare'] },
    neutral: { words: /$^/, emoji: ['😐', '🙂', '😶', '😌'], q: ['reaction', 'anime', ''] }
};
const ORDER = ['roast', 'laugh', 'sleepy', 'sad', 'love', 'shy', 'angry', 'surprise', 'hungry', 'confused', 'smug', 'hello', 'bye', 'happy'];

function moodOf(userText = '', replyText = '') {
    for (const src of [replyText, userText]) for (const m of ORDER) if (MOODS[m].words.test(String(src))) return m;
    return 'neutral';
}

// ─────────────── conversion (ffmpeg only, no extra npm packages) ───────────────
function ffmpeg(args, timeout = 40000) {
    return new Promise((resolve, reject) => {
        execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout }, (err, _o, stderr) => {
            if (err) return reject(new Error(String(stderr || err.message).slice(-200)));
            resolve();
        });
    });
}
const SQUARE = 'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000';

const isWebp = b => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
const isVideoish = (b, name = '') => /\.(gif|mp4|webm|mov)$/i.test(name) || (b.length > 12 && (b.toString('ascii', 0, 3) === 'GIF' || b.toString('ascii', 4, 8) === 'ftyp' || (b[0] === 0x1a && b[1] === 0x45)));

async function toSticker(buf, name = '') {
    if (isWebp(buf) && buf.length <= MAX_BYTES * 1.6) return buf;            // Telegram .webp stickers are already fine
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-cbs-'));
    const inp = path.join(dir, 'in' + (path.extname(name) || (isVideoish(buf, name) ? '.mp4' : '.png')));
    const out = path.join(dir, 'out.webp');
    try {
        fs.writeFileSync(inp, buf);
        if (isVideoish(buf, name)) {
            let last = null;
            for (const o of [{ q: 80, fps: 18 }, { q: 65, fps: 15 }, { q: 50, fps: 12 }, { q: 35, fps: 10 }]) {
                await ffmpeg(['-i', inp, '-t', '6', '-vf', `fps=${o.fps},${SQUARE}`, '-vcodec', 'libwebp', '-loop', '0', '-preset', 'drawing', '-an', '-vsync', '0', '-q:v', String(o.q), out]);
                last = fs.readFileSync(out);
                if (last.length <= MAX_BYTES) break;
            }
            return last;
        }
        await ffmpeg(['-i', inp, '-vf', SQUARE, '-vcodec', 'libwebp', '-q:v', '80', '-frames:v', '1', out]);
        return fs.readFileSync(out);
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
}

async function tag(webp, packname) {
    if (!WebP) return webp;
    try {
        const img = new WebP.Image();
        await img.load(webp);
        const json = { 'sticker-pack-id': crypto.randomBytes(16).toString('hex'), 'sticker-pack-name': packname, 'sticker-pack-publisher': AUTHOR, emojis: ['✨'] };
        const head = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
        const body = Buffer.from(JSON.stringify(json), 'utf8');
        const exif = Buffer.concat([head, body]);
        exif.writeUIntLE(body.length, 14, 4);
        img.exif = exif;
        return await img.save(null);
    } catch { return webp; }
}

// ─────────────── shared: GIF url -> sticker ───────────────
const bufCache = new Map();
const remember = (k, v) => { bufCache.set(k, v); if (bufCache.size > 60) bufCache.delete(bufCache.keys().next().value); };
async function gifUrlToWebp(urls) {
    for (const [u, ext] of urls) {
        try {
            const { data } = await http.get(u, { responseType: 'arraybuffer', timeout: 25000, maxContentLength: 12 * 1024 * 1024, headers: { 'User-Agent': 'Mozilla/5.0' } });
            return await toSticker(Buffer.from(data), 'x.' + ext);
        } catch { /* next version */ }
    }
    return null;
}
const queriesFor = (persona, mood) => [...new Set((MOODS[mood]?.q || MOODS.neutral.q).map(w => `${persona.gif} ${w}`.trim()))];

// ─────────────── source 2: Klipy (key already configured for .klipy) ───────────────
const mediaIn = (node, exts) => {
    if (!node || typeof node !== 'object') return null;
    for (const k of Object.keys(node)) {
        const v = node[k];
        if (typeof v === 'string' && exts.some(e => v.toLowerCase().includes(e))) return v;
        if (v && typeof v === 'object') { const n = mediaIn(v, exts); if (n) return n; }
    }
    return null;
};
async function fromKlipy(persona, mood) {
    const key = config.klipyApiKey || process.env.KLIPY_API_KEY;
    if (!key) return null;
    for (const q of queriesFor(persona, mood)) {
        let items;
        try {
            const { data } = await http.get(`https://api.klipy.com/api/v1/${key}/gifs/search`, { params: { q, per_page: 30, customer_id: 'nyra-chatbot' }, timeout: 12000 });
            items = (data?.data?.data || []).filter(i => i?.type !== 'ad');
        } catch (e) { console.warn('[chatbot-stickers] klipy search failed:', e?.response?.status || '', e?.response?.data?.message || e.message); return null; }
        // keep only results whose title names the character (when a title exists)
        const good = items.filter(i => { const t = `${i.title || ''} ${i.slug || ''}`.trim(); return !t || persona.match.test(t); });
        if (!good.length) { console.log(`[chatbot-stickers] klipy "${q}": ${items.length} results, none matched ${persona.name}`); continue; }
        const it = good[Math.floor(Math.random() * Math.min(good.length, 12))];
        const node = it.file || it.files;
        const mp4 = mediaIn(node, ['.mp4']), gif = mediaIn(node, ['.gif']), webp = mediaIn(node, ['.webp']);
        const list = [mp4 && [mp4, 'mp4'], gif && [gif, 'gif'], webp && [webp, 'webp']].filter(Boolean);
        const out = await gifUrlToWebp(list);
        if (out) return out;
    }
    return null;
}

// ─────────────── Telegram sticker packs (fallback) ───────────────
const packCache = new Map();
async function fromTelegram(persona, mood) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const names = personas.packsFor(persona.id);
    if (!token || !names.length) return null;
    const all = [];
    for (const n of [...names].sort(() => Math.random() - 0.5)) {
        try {
            let hit = packCache.get(n);
            if (!hit || Date.now() - hit.at > 3600e3) {
                const { data } = await http.post(`https://api.telegram.org/bot${token}/getStickerSet`, { name: n }, { timeout: 12000 });
                hit = { at: Date.now(), stickers: (data?.result?.stickers || []).filter(s => s.file_id && !s.is_animated) };   // .tgs (lottie) can't be converted
                packCache.set(n, hit);
            }
            all.push(...hit.stickers);
        } catch (e) { console.warn(`[chatbot-stickers] telegram pack "${n}":`, e?.response?.data?.description || e.message); }
        if (all.length >= 30) break;
    }
    if (!all.length) return null;
    const emojis = MOODS[mood].emoji;
    const matching = all.filter(s => emojis.includes(s.emoji));
    // no exact emoji match: use calm, general ones (smile/neutral) rather than a random, possibly off-mood sticker
    const calm = [...MOODS.happy.emoji, ...MOODS.neutral.emoji];
    const general = all.filter(s => calm.includes(s.emoji));
    let pool = matching;
    if (!pool.length) {
        // neutral can use calm stickers; any other mood -> let Klipy handle it instead of sending an off-mood sticker
        if (mood === 'neutral' && general.length) pool = general;
        else { console.log(`[chatbot-stickers] telegram: no "${mood}" sticker in packs, trying klipy`); return null; }
    }
    const s = pool[Math.floor(Math.random() * pool.length)];
    const { data: info } = await http.post(`https://api.telegram.org/bot${token}/getFile`, { file_id: s.file_id }, { timeout: 12000 });
    const p = info?.result?.file_path;
    if (!p) return null;
    const { data } = await http.get(`https://api.telegram.org/file/bot${token}/${p}`, { responseType: 'arraybuffer', timeout: 30000, maxContentLength: 8 * 1024 * 1024 });
    return await toSticker(Buffer.from(data), p);
}

let warnedNoSource = false;
/** A WhatsApp-ready webp sticker Buffer for this persona + mood, or null. */
async function getSticker(persona, mood = 'neutral') {
    const hasKlipy = !!(config.klipyApiKey || process.env.KLIPY_API_KEY);
    if (!hasKlipy && !process.env.TELEGRAM_BOT_TOKEN && !warnedNoSource) {
        warnedNoSource = true;
        console.warn('[chatbot-stickers] no KLIPY_API_KEY and no TELEGRAM_BOT_TOKEN: personas will not send stickers.');
    }
    // curated Telegram packs first (each sticker has an emoji we can match to the mood), Klipy GIF search as the backup
    for (const src of [fromTelegram, fromKlipy]) {
        try {
            const webp = await src(persona, mood);
            if (webp) { console.log(`[chatbot-stickers] ${persona.id}/${mood} via ${src.name}`); return await tag(webp, persona.name); }
        } catch (e) { console.warn('[chatbot-stickers]', src.name, 'failed:', e?.message || e); }
    }
    console.log(`[chatbot-stickers] no sticker found for ${persona.id}/${mood}`);
    return null;
}

const STRONG = new Set(['roast', 'laugh', 'angry', 'shy', 'love', 'smug', 'surprise', 'sad']);
/**
 * Decide whether to send one. mode: 'yes' | 'only' | 'no' | undefined.
 * @returns {Promise<{sent:boolean, key?:object}>}  key = the sent message's key (so replies to the sticker work too)
 */
async function maybeSend(sock, chatJid, persona, { userText = '', replyText = '', mood = null, mode = null, reply = null } = {}) {
    if (process.env.CHATBOT_STICKERS === '0') return { sent: false };
    const m = MOODS[mood] ? mood : moodOf(userText, replyText);
    // flat rate for everything, except when the model explicitly says no sticker
    const chance = mode === 'only' ? 1 : mode === 'no' ? Math.min(RATE, 0.5) : RATE;
    const roll = Math.random();
    console.log(`[chatbot-stickers] ${persona.id} mood=${m} tag=${mode || '-'} chance=${chance.toFixed(2)} -> ${roll <= chance ? 'sending' : 'skipped'}`);
    if (roll > chance) return { sent: false };
    let webp = null;
    try { webp = await getSticker(persona, m); } catch (e) { console.warn('[chatbot-stickers] lookup failed:', e?.message || e); }
    if (!webp) return { sent: false };
    const sent = reply ? await reply({ sticker: webp }) : await sock.sendMessage(chatJid, { sticker: webp });
    return { sent: true, key: sent?.key };
}

module.exports = { moodOf, getSticker, maybeSend, MOODS };
