const { line } = require('../utils/ui');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebP = require('node-webpmux');
const JSZip = require('jszip');

/**
 * .tm  (take-merge)
 *
 *   reply to a sticker pack with   .tm <pack name>   -> saves it temporarily
 *   reply to another pack with     .tm               -> merges it with the saved ones and sends ONE pack
 *
 *   .tm add     (reply to a pack)  adds it without sending yet (for 3+ packs)
 *   .tm mix     (reply to a pack)  adds it, then sends with the stickers interleaved
 *   .tm status  .tm cancel
 *
 * Loose stickers can be replied to as well, they count as a tiny pack of one.
 */

const { authorFor } = require('../utils/stickerMeta');   // author = the sender's WhatsApp name (𝚴𝚾𝚸𝚨:零 if none), like every sticker plugin
const MIN_FOR_PACK = 3;
const MAX_PER_PACK = 60;                 // WhatsApp pack limit; bigger merges are split into several packs
const MAX_TOTAL = 240;                   // safety cap on one merge
const SESSION_TTL_MS = 10 * 60 * 1000;
const PACK_HOST = 'https://mmg.whatsapp.net';

let SP = null;
try {
    const internals = require('./sp')._internals;
    if (internals?.sendNativePack) SP = internals;
} catch (e) {
    console.error('[TM] could not load native pack sender from sp.js:', e.message);
}

// `${chat}|${senderDigits}` -> { name, groups: [[sticker...]], hashes:Set, packId, sock, chat, at, timer, building }
const sessions = new Map();
const digits = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const keyOf = (chat, sender) => `${chat}|${digits(sender)}`;

function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;
    if (!key) return undefined;
    if (!message) message = { conversation: msg.body || msg.text || '' };
    return { key, message };
}

function dropSession(key) {
    const s = sessions.get(key);
    if (s?.timer) clearTimeout(s.timer);
    sessions.delete(key);
}

function touch(key, s) {
    s.at = Date.now();
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => {
        if (sessions.get(key) !== s || s.building) return;
        sessions.delete(key);
        s.sock.sendMessage(s.chat, {
            text: line(`(・_・;) Saved packs for *${s.name}* timed out and were discarded.`)
        }).catch(() => {});
    }, SESSION_TTL_MS);
    if (s.timer.unref) s.timer.unref();
}

const total = (s) => s.groups.reduce((n, g) => n + g.length, 0);

// ───────────────────────── reading a received pack ─────────────────────────

/** Baileys hands buffers back as Buffer, Uint8Array, {type:'Buffer',data:[]} or base64 depending on the path. */
function toBuffer(v) {
    if (!v) return null;
    if (Buffer.isBuffer(v)) return v;
    if (v instanceof Uint8Array) return Buffer.from(v);
    if (typeof v === 'string') return Buffer.from(v, 'base64');
    if (Array.isArray(v?.data)) return Buffer.from(v.data);
    if (v && typeof v === 'object') {
        const vals = Object.keys(v).filter(k => /^\d+$/.test(k));
        if (vals.length) return Buffer.from(vals.map(k => v[k]));
    }
    return null;
}

// Inverse of encryptMedia() in sp.js: HKDF(mediaKey, info) -> iv | cipherKey | macKey, AES-256-CBC, 10-byte MAC at the end.
function decryptMedia(encWithMac, info, mediaKey) {
    const expanded = Buffer.from(crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(0), Buffer.from(info), 112));
    const iv = expanded.subarray(0, 16);
    const cipherKey = expanded.subarray(16, 48);
    const macKey = expanded.subarray(48, 80);
    const enc = encWithMac.subarray(0, encWithMac.length - 10);
    const mac = encWithMac.subarray(encWithMac.length - 10);
    const expected = crypto.createHmac('sha256', macKey).update(iv).update(enc).digest().subarray(0, 10);
    if (!crypto.timingSafeEqual(mac, expected)) throw new Error('pack MAC mismatch (wrong key or corrupted download)');
    const decipher = crypto.createDecipheriv('aes-256-cbc', cipherKey, iv);
    return Buffer.concat([decipher.update(enc), decipher.final()]);
}

/** Downloads + decrypts a stickerPackMessage and returns [{ webp, animated, emoji }] in pack order. */
async function readPack(pack) {
    const mediaKey = toBuffer(pack.mediaKey);
    if (!mediaKey || !pack.directPath) throw new Error('pack message has no media key / path (WhatsApp stripped it from the reply)');

    const res = await axios.get(`${PACK_HOST}${pack.directPath}`, { responseType: 'arraybuffer', timeout: 30000 });
    const plain = decryptMedia(Buffer.from(res.data), 'WhatsApp Sticker Pack Keys', mediaKey);
    const zip = await JSZip.loadAsync(plain);

    const out = [];
    for (const st of pack.stickers || []) {
        const file = zip.file(st.fileName);
        if (!file) continue;
        const webp = Buffer.from(await file.async('uint8array'));
        out.push({ webp, animated: !!st.isAnimated, emoji: (st.emojis && st.emojis[0]) || '✨' });
    }
    return { name: pack.name || 'Pack', stickers: out };
}

/** Finds what the command was used on: a quoted pack, a quoted sticker, or nothing. */
function findTarget(msg) {
    const q = msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage ||
              msg?.quoted?.message ||
              msg?.quoted;
    if (!q) return null;
    if (q.stickerPackMessage) return { kind: 'pack', pack: q.stickerPackMessage };
    if (q.stickerMessage) return { kind: 'sticker', sticker: q.stickerMessage };
    return null;
}

async function downloadLooseSticker(stickerMessage) {
    const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
    const stream = await downloadContentFromMessage(stickerMessage, 'sticker');
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
}

// ───────────────────────── building the merged pack ─────────────────────────

async function stampMetadata(webpBuffer, packname, packId, emoji, author) {
    try {
        const img = new WebP.Image();
        await img.load(webpBuffer);
        const json = {
            'sticker-pack-id': packId,
            'sticker-pack-name': packname,
            'sticker-pack-publisher': author,
            'emojis': [emoji]
        };
        const exifAttr = Buffer.from([
            0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
            0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x16, 0x00, 0x00, 0x00
        ]);
        const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8');
        const exif = Buffer.concat([exifAttr, jsonBuffer]);
        exif.writeUIntLE(jsonBuffer.length, 14, 4);
        img.exif = exif;
        return await img.save(null);
    } catch (e) {
        return webpBuffer;
    }
}

function chunkEvenly(items, max) {
    const packs = Math.max(1, Math.ceil(items.length / max));
    const size = Math.ceil(items.length / packs);
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

function orderStickers(groups, mix) {
    if (!mix || groups.length < 2) return groups.flat();
    const out = [];
    const longest = Math.max(...groups.map(g => g.length));
    for (let i = 0; i < longest; i++) for (const g of groups) if (g[i]) out.push(g[i]);
    return out;
}

async function build({ sock, msg, chat, key, s, mix, finalName }) {
    const quotedMsg = getSafeQuoted(msg);
    s.building = true;
    if (s.timer) clearTimeout(s.timer);
    if (finalName) s.name = finalName;
    await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    const tmpFiles = [];
    const author = authorFor(msg);
    try {
        const merged = orderStickers(s.groups, mix);
        const stickers = [];
        for (const st of merged) {
            stickers.push({ ...st, webp: await stampMetadata(st.webp, s.name, s.packId, st.emoji, author) });
        }

        if (stickers.length < MIN_FOR_PACK || !SP) {
            for (const st of stickers) {
                await sock.sendMessage(chat, { sticker: st.webp }).catch(() => {});
                await new Promise(r => setTimeout(r, 300));
            }
            await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
            return dropSession(key);
        }

        fs.mkdirSync(SP.TEMP_DIR, { recursive: true });
        const chunks = chunkEvenly(stickers, MAX_PER_PACK);
        for (let c = 0; c < chunks.length; c++) {
            const chunk = chunks[c];
            const name = (chunks.length > 1 ? `${s.name} (${c + 1}/${chunks.length})` : s.name).slice(0, 60);

            // cover/preview use ffmpeg, which can't decode animated WebP: prefer static stickers for them
            const ordered = [...chunk.filter(x => !x.animated), ...chunk.filter(x => x.animated)];
            const srcs = ordered.slice(0, 4).map((x, i) => {
                const f = path.join(SP.TEMP_DIR, `tm_${Date.now()}_${c}_${i}.webp`);
                fs.writeFileSync(f, x.webp);
                tmpFiles.push(f);
                return f;
            });
            let coverWebp = chunk[0].webp;
            let thumbJpeg = null;
            try { coverWebp = await SP.makeCover(srcs[0], ordered[0].webp); } catch (e) { /* first sticker will do */ }
            try { thumbJpeg = await SP.makeThumb(srcs); } catch (e) { /* no preview */ }

            await SP.sendNativePack({
                sock, chat, quoted: quotedMsg, name,
                description: `Merged from ${s.groups.length} packs${msg.pushName ? ` by ${msg.pushName}` : ''}`,
                stickers: chunk, coverWebp, thumbJpeg, publisher: author
            });
            await new Promise(r => setTimeout(r, 500));
        }

        await sock.sendMessage(chat, {
            text: line(`✅ Merged ${s.groups.length} packs → ${stickers.length} stickers${chunks.length > 1 ? ` in ${chunks.length} packs` : ''}.`)
        });
        await sock.sendMessage(chat, { react: { text: '🎨', key: msg.key } }).catch(() => {});
        dropSession(key);
    } catch (e) {
        console.error('[TM] build failed:', e.message);
        await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(chat, {
            text: line("(╥﹏╥) Couldn't build the merged pack. Your saved packs are still here, try again or use cancel.")
        }, { quoted: quotedMsg }).catch(() => {});
        s.building = false;
        touch(key, s);
    } finally {
        for (const f of tmpFiles) { try { fs.unlinkSync(f); } catch (e) {} }
    }
}

// ───────────────────────── command ─────────────────────────

async function runTm(ctx) {
    const { sock, msg, args, param, prefix, PREFIX, remoteJid } = ctx;
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const pref = prefix || PREFIX || '.';
    const quoted = getSafeQuoted(msg);
    const key = keyOf(chat, msg.sender);
    const raw = (param || (Array.isArray(args) ? args.join(' ') : '') || '').trim();
    const words = raw.split(/\s+/).filter(Boolean);
    const first = (words[0] || '').toLowerCase();
    const reply = (text) => sock.sendMessage(chat, { text: line(text) }, { quoted });
    const existing = sessions.get(key);

    if (first === 'cancel' || first === 'stop') {
        if (!existing) return reply('(・_・;) Nothing to cancel.');
        const n = existing.groups.length;
        dropSession(key);
        return reply(`(＾▽＾) Cancelled. ${n} saved pack(s) discarded.`);
    }

    if (first === 'status') {
        if (!existing) return reply(`(￢_￢) Nothing saved. Reply to a pack with ${pref}tm <pack name> to start.`);
        return reply(
            `📦 *${existing.name}*\n` +
            `Packs saved: ${existing.groups.length}\n` +
            `Stickers so far: ${total(existing)}\n` +
            `Reply to another pack with ${pref}tm to merge and send, or ${pref}tm add to keep collecting.`
        );
    }

    const target = findTarget(msg);
    if (!target) {
        return reply(
            `(￢_￢) Reply to a sticker pack, senpai.\n` +
            `${pref}tm <name>  — save the first pack (and name the result)\n` +
            `${pref}tm  — reply to another pack: merge everything and send one pack\n` +
            `${pref}tm add  — save another pack without sending yet\n` +
            `${pref}tm mix  — merge and interleave the stickers\n` +
            `${pref}tm status / ${pref}tm cancel`
        );
    }

    const flags = new Set(['add', 'mix']);
    const wantAdd = words.some(w => w.toLowerCase() === 'add');
    const wantMix = words.some(w => w.toLowerCase() === 'mix');
    const nameArg = words.filter(w => !flags.has(w.toLowerCase())).join(' ').slice(0, 60);

    if (existing?.building) return;

    await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    // 1. read what was replied to
    let incoming;
    try {
        if (target.kind === 'pack') {
            incoming = await readPack(target.pack);
        } else {
            const raw = await downloadLooseSticker(target.sticker);
            incoming = { name: 'Sticker', stickers: [{ webp: raw, animated: !!target.sticker.isAnimated, emoji: '✨' }] };
        }
        if (!incoming.stickers.length) throw new Error('no stickers could be read');
    } catch (e) {
        console.error('[TM] read failed:', e.message);
        await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
        return reply("(╥﹏╥) I couldn't open that pack. It may have expired, or WhatsApp didn't include its data in the reply. Try replying to the original pack message.");
    }

    // 2. start a session or add to the running one
    let s = existing;
    if (!s) {
        s = {
            name: nameArg || incoming.name,
            packId: crypto.randomBytes(32).toString('hex'),
            groups: [], hashes: new Set(),
            sock, chat, at: Date.now(), timer: null, building: false
        };
        sessions.set(key, s);
    } else if (nameArg) {
        s.name = nameArg;
    }

    const fresh = [];
    let dupes = 0;
    for (const st of incoming.stickers) {
        const h = crypto.createHash('sha256').update(st.webp).digest('hex');
        if (s.hashes.has(h)) { dupes++; continue; }
        s.hashes.add(h);
        fresh.push(st);
    }
    if (total(s) + fresh.length > MAX_TOTAL) fresh.length = Math.max(0, MAX_TOTAL - total(s));
    if (fresh.length) s.groups.push(fresh);
    touch(key, s);

    const justStarted = !existing;
    const note = `${fresh.length} sticker${fresh.length === 1 ? '' : 's'} from *${incoming.name}*${dupes ? ` (${dupes} duplicate${dupes > 1 ? 's' : ''} skipped)` : ''}`;

    // 3. first pack, or an explicit "add": just save it
    if (justStarted || wantAdd) {
        await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
        return reply(
            `(＾▽＾) Saved ${note}.\n` +
            `Total: ${total(s)} stickers from ${s.groups.length} pack(s).\n` +
            `Reply to another pack with ${pref}tm to merge and send${justStarted ? '' : `, or ${pref}tm add for more`}.\n` +
            `Expires after 10 minutes of silence.`
        );
    }

    // 4. second (or later) pack without "add": merge and send
    return build({ sock, msg, chat, key, s, mix: wantMix, finalName: null });
}

module.exports = {
    name: 'tm',
    aliases: ['take-merge', 'takemerge'],
    command: ['tm'],
    category: 'converter',
    description: 'Merges sticker packs. Reply to a pack with .tm <name> to save it, reply to another pack with .tm to merge and send one pack. Also: .tm add, .tm mix, .tm status, .tm cancel.',
    cooldown: 0,
    enabled: true,

    exec: async (ctx) => runTm(ctx),
    execute: async (ctx) => runTm(ctx),

    _internals: { decryptMedia, toBuffer, orderStickers, chunkEvenly }
};
