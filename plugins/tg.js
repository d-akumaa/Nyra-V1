const { line } = require('../utils/ui');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const crypto = require('crypto');
const WebP = require('node-webpmux');


const MAX_STICKERS = 120;            // Telegram packs top out at 120
const CONCURRENCY = 3;                // parallel download+convert jobs (the proxy rate-limits above ~4)
const MIN_FOR_PACK = 3;               // fewer than this -> sent as plain stickers
const MAX_PER_PACK = 60;              // WhatsApp pack limit; bigger Telegram packs are split into several packs
const MAX_STATIC_BYTES = 100_000;     // WhatsApp limits per sticker inside a pack
const MAX_ANIM_BYTES = 500_000;

// Native "View sticker pack" sender lives in sp.js; reuse it instead of duplicating ~200 lines.
let SP = null;
try {
    const internals = require('./sp')._internals;
    if (internals?.sendNativePack) SP = internals;
} catch (e) {
    console.error('[TG] could not load native pack sender from sp.js:', e.message);
}
const busy = new Set(); // one import per chat at a time

function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;
    if (!key) return undefined;
    if (!message) message = { conversation: msg.body || msg.text || '' };
    return { key, message };
}

function runFfmpeg(cmd) {
    return new Promise((resolve, reject) => {
        exec(cmd, { timeout: 25000, maxBuffer: 1024 * 1024 }, (err) => err ? reject(err) : resolve());
    });
}

const PROXY_URL = process.env.TG_PROXY_URL;
const PROXY_KEY = process.env.TG_PROXY_KEY;

const delay = (ms) => new Promise((res) => setTimeout(res, ms));


async function addMetadata(webpBuffer, packname, author, emoji = '✨') {
    try {
        const img = new WebP.Image();
        await img.load(webpBuffer);
        const json = {
            'sticker-pack-id': crypto.randomBytes(32).toString('hex'),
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
        let exif = Buffer.concat([exifAttr, jsonBuffer]);
        exif.writeUIntLE(jsonBuffer.length, 14, 4);
        img.exif = exif;
        return await img.save(null);
    } catch (e) {
        console.error('[TG] Metadata injection error:', e.message);
        return webpBuffer;
    }
}

function cleanup(...files) {
    files.forEach(file => {
        if (file && fs.existsSync(file)) {
            try { fs.unlinkSync(file); } catch (e) {}
        }
    });
}

function proxyHeaders() {
    return PROXY_KEY ? { 'x-api-key': PROXY_KEY } : {};
}

async function fetchFileWithRetry(fileId) {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            return await axios.get(`${PROXY_URL}/file/${fileId}`, {
                headers: proxyHeaders(),
                responseType: 'arraybuffer',
                timeout: 20000
            });
        } catch (err) {
            const status = err.response?.status;
            if (attempt === 0 && (status === 429 || status === 502)) {
                await delay(1500);
                continue;
            }
            throw err;
        }
    }
}

/**
 * Downloads one Telegram sticker and converts it to a WhatsApp-ready WebP.
 * Returns { webp, animated, emoji, src } or null if it can't fit the size limit.
 * `src` is the original file, kept only when keepSource is set (used for the
 * pack cover / preview collage); the caller must delete it.
 */
async function convertSticker(sticker, idx, title, { keepSource, enforceLimit, author }) {
    const tempDir = path.join(__dirname, '../temp');
    fs.mkdirSync(tempDir, { recursive: true });

    const id = `${Date.now()}_${idx}`;
    const animated = !!sticker.is_video;
    const tempInput = path.join(tempDir, `tg_${id}_in.${animated ? 'webm' : 'webp'}`);
    const tempOutput = path.join(tempDir, `tg_${id}_out.webp`);
    const emoji = sticker.emoji || '✨';
    const limit = animated ? MAX_ANIM_BYTES : MAX_STATIC_BYTES;
    let keep = false;

    try {
        const mediaRes = await fetchFileWithRetry(sticker.file_id);
        fs.writeFileSync(tempInput, Buffer.from(mediaRes.data));

        for (const low of [false, true]) {
            const size = animated && low ? 384 : 512;
            const pad = `scale=${size}:${size}:force_original_aspect_ratio=decrease,format=rgba,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=#00000000`;
            const cmd = animated
                ? `ffmpeg -hide_banner -loglevel error -i "${tempInput}" -vf "${pad},fps=${low ? 10 : 12}" -c:v libwebp -loop 0 -preset ${low ? 'icon' : 'default'} -lossless 0 -q:v ${low ? 25 : 50} -an -vsync 0 -t 00:00:04 -y "${tempOutput}"`
                : `ffmpeg -hide_banner -loglevel error -i "${tempInput}" -vf "${pad}" -c:v libwebp -lossless 0 -q:v ${low ? 40 : 75} -y "${tempOutput}"`;
            await runFfmpeg(cmd);

            const webp = await addMetadata(fs.readFileSync(tempOutput), title, author || require('../utils/stickerMeta').AUTHOR, emoji);
            if (!enforceLimit || webp.length <= limit) {
                keep = keepSource;
                return { webp, animated, emoji, src: keep ? tempInput : null };
            }
        }
        return null; // still too big after the low-quality retry
    } finally {
        cleanup(tempOutput);
        if (!keep) cleanup(tempInput);
    }
}

/** Splits n items into evenly sized chunks of at most `max`. */
function chunkEvenly(items, max) {
    const packs = Math.max(1, Math.ceil(items.length / max));
    const size = Math.ceil(items.length / packs);
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

module.exports = {
    name: 'tg',
    aliases: ['tgpack', 'tgsticker', 'telegram'],
    category: 'converter',
    description: 'Imports a Telegram sticker pack as a native WhatsApp sticker pack. .tg <link> [pack name] — "single" sends loose stickers instead. Separate several links with commas to merge them into one pack (add "mix" to interleave).',
    tool: {
        natural: true, fast: true, needs: 'text',
        usage: 'tg <telegram sticker pack link>',
        does: 'imports a Telegram sticker pack as a WhatsApp sticker pack',
        keywords: ['telegram']
    },
    enabled: true,

    // The command handler aborts anything over 120s, and big packs take longer. So exec()
    // returns right away and the import keeps running in the background (all errors are
    // handled inside runTg, which reports them in the chat itself).
    exec: (ctx) => {
        runTg(ctx).catch(err => console.error('[TG] fatal:', err));
    },
    execute: (ctx) => {
        runTg(ctx).catch(err => console.error('[TG] fatal:', err));
    }
};

async function runTg({ sock, msg, args, param, prefix, PREFIX, remoteJid }) {
        const jid = remoteJid || msg.from || msg.key?.remoteJid;
        const pref = prefix || PREFIX || '.';
        const raw = (param || (args && args.length ? args.join(' ') : '') || '').trim();
        const quoted = getSafeQuoted(msg);

        if (!raw) {
            return await msg.reply(line(
                `(￢_￢) Import a Telegram sticker pack, senpai.\n${pref}tg <sticker pack link>\n` +
                `${pref}tg <link> <pack name>  — your own pack name (default: the original name)\n` +
                `${pref}tg <link> single  — loose stickers instead of a pack\n` +
                `${pref}tg <link1>,<link2> [name]  — merge several packs into one\n` +
                `${pref}tg <link1>,<link2> mix  — merge and interleave them\n\n` +
                `Accepted formats:\n` +
                `https://t.me/addstickers/<pack>\n` +
                `tg://addstickers?set=<pack>`
            ));
        }

        if (!PROXY_URL) {
            return await msg.reply(line("(・_・;) This feature isn't configured on this bot yet."));
        }

        if (busy.has(jid)) {
            return await msg.reply(line("(・_・;) I'm still importing a pack in this chat. Wait for it first."));
        }
        busy.add(jid);

        // "<link> single" -> old behaviour (individual stickers)
        // "<link> My Pack Name" -> custom pack name (default: the Telegram pack's own title)
        // Several packs can be merged into one: .tg <link1>,<link2> [mix] [pack name]
        const LINK = /^(?:https?:\/\/)?(?:t\.me\/addstickers\/|tg:\/\/addstickers\?set=)[^\s,]+$/i;
        const parts = raw.split(/[\s,]+/).filter(Boolean);
        const inputs = [];
        while (parts.length && LINK.test(parts[0])) inputs.push(parts.shift());
        if (inputs.length === 0) inputs.push(parts.shift());   // not a recognised link: let the proxy decide, as before
        const rest = parts;
        const FLAG = /^(single|solo|separate|individual|loose)$/i;
        const MIX = /^(mix|mixed|shuffle)$/i;
        const wantSingle = rest.some(w => FLAG.test(w));
        const wantMix = rest.some(w => MIX.test(w));
        const customName = rest.filter(w => !FLAG.test(w) && !MIX.test(w)).join(' ').replace(/^[-|]\s*/, '').trim().slice(0, 60);

        await sock.sendMessage(jid, { react: { text: "⏳", key: msg.key } }).catch(() => {});

        let statusMsg = null;
        const ready = [];

        try {
            const fetched = [];
            for (const link of inputs) {
                const packRes = await axios.get(`${PROXY_URL}/pack`, {
                    params: { url: link },
                    headers: proxyHeaders(),
                    timeout: 20000
                });
                if (!packRes.data?.ok) {
                    throw new Error(packRes.data?.error || 'Pack not found.');
                }
                fetched.push(packRes.data);
            }

            let allStickers = [];
            if (fetched.length > 1 && wantMix) {
                // interleave: 1st of A, 1st of B, 2nd of A, 2nd of B ...
                const lists = fetched.map(p => p.stickers || []);
                const longest = Math.max(...lists.map(l => l.length));
                for (let i = 0; i < longest; i++) for (const l of lists) if (l[i]) allStickers.push(l[i]);
            } else {
                for (const p of fetched) allStickers.push(...(p.stickers || []));
            }
            // drop stickers that appear in more than one of the merged packs
            const seen = new Set();
            allStickers = allStickers.filter(s => {
                const id = s.file_unique_id || s.file_id;
                if (!id || seen.has(id)) return false;
                seen.add(id);
                return true;
            });

            const tgTitle = fetched.map(p => p.title).filter(Boolean).join(' + ').slice(0, 60);
            const title = customName || tgTitle;   // custom name wins, otherwise the original(s)
            if (!allStickers || allStickers.length === 0) throw new Error('This pack has no stickers.');

            const stickers = allStickers.slice(0, MAX_STICKERS);
            const usable = stickers.filter(s => !s.is_animated);
            const skippedAnimated = stickers.length - usable.length;
            const nativeOk = !!SP && !wantSingle;

            statusMsg = await msg.reply(line(
                `📦 Pack: ${title}\n` +
                `Stickers: ${stickers.length}${allStickers.length > MAX_STICKERS ? ` (of ${allStickers.length})` : ''}\n` +
                `Importing...`
            ));

            // The first 4 stickers of every planned pack keep their source file (cover + preview collage).
            const planned = chunkEvenly(usable, MAX_PER_PACK);
            const keepIdx = new Set();
            let offset = 0;
            planned.forEach(chunk => { for (let k = 0; k < Math.min(4, chunk.length); k++) keepIdx.add(offset + k); offset += chunk.length; });

            // Download + convert a few stickers at a time (order is kept by index).
            const results = new Array(usable.length).fill(null);
            let next = 0;
            const worker = async () => {
                while (true) {
                    const i = next++;
                    if (i >= usable.length) return;
                    try {
                        results[i] = await convertSticker(usable[i], i, title, { keepSource: nativeOk && keepIdx.has(i), enforceLimit: nativeOk, author: require('../utils/stickerMeta').authorFor(msg) });
                    } catch (err) {
                        console.error(`[TG] Error processing sticker ${i + 1}/${usable.length}:`, err.message);
                    }
                    await delay(100);
                }
            };
            await Promise.all(Array.from({ length: Math.min(CONCURRENCY, usable.length) }, worker));
            ready.push(...results.filter(Boolean));
            const skippedErrors = usable.length - ready.length;

            if (statusMsg?.key) await sock.sendMessage(jid, { delete: statusMsg.key }).catch(() => {});
            statusMsg = null;

            if (ready.length === 0) {
                await sock.sendMessage(jid, { react: { text: "❌", key: msg.key } }).catch(() => {});
                return await msg.reply(line(
                    skippedAnimated > 0 && usable.length === 0
                        ? `(╥﹏╥) All ${skippedAnimated} stickers in that pack use an unsupported animated format. Try a different pack.`
                        : '(╥﹏╥) Every sticker in that pack failed to convert. Try a different pack.'
                ));
            }

            // Loose stickers: used for "single", when the pack sender is missing, for tiny packs,
            // and as the per-chunk fallback if WhatsApp refuses a native pack.
            const sendLoose = async (list) => {
                let n = 0;
                for (const s of list) {
                    try { await sock.sendMessage(jid, { sticker: s.webp }); n++; await delay(250); }
                    catch (e) { console.error('[TG] sticker send failed:', e.message); }
                }
                return n;
            };

            let packsSent = 0;
            let looseSent = 0;

            if (!nativeOk || ready.length < MIN_FOR_PACK) {
                looseSent = await sendLoose(ready);
            } else {
                const chunks = chunkEvenly(ready, MAX_PER_PACK);
                for (let c = 0; c < chunks.length; c++) {
                    const chunk = chunks[c];
                    const name = (chunks.length > 1 ? `${title} (${c + 1}/${chunks.length})` : title).slice(0, 60);
                    try {
                        const srcs = chunk.map(s => s.src).filter(Boolean);
                        const coverWebp = await SP.makeCover(srcs[0], chunk[0].webp);
                        const thumbJpeg = await SP.makeThumb(srcs);
                        fs.mkdirSync(SP.TEMP_DIR, { recursive: true });
                        await SP.sendNativePack({
                            sock, chat: jid, quoted, name,
                            description: `Telegram sticker pack: ${title}`,
                            stickers: chunk, coverWebp, thumbJpeg,
                            publisher: require('../utils/stickerMeta').authorFor(msg)
                        });
                        packsSent++;
                        await delay(500);
                    } catch (e) {
                        console.error(`[TG] native pack ${c + 1}/${chunks.length} failed, sending loose:`, e.message);
                        looseSent += await sendLoose(chunk);
                    }
                }
            }

            const summary = [];
            if (packsSent) summary.push(`✅ ${packsSent} sticker pack${packsSent > 1 ? 's' : ''} sent (${ready.length - looseSent} stickers).`);
            if (looseSent) summary.push(`${packsSent ? '➕ ' : '✅ '}${looseSent} sticker${looseSent > 1 ? 's' : ''} sent individually.`);
            if (skippedAnimated > 0) summary.push(`${skippedAnimated} skipped — unsupported animated format.`);
            if (skippedErrors > 0) summary.push(`${skippedErrors} failed to convert or were too big.`);

            await sock.sendMessage(jid, { text: line(summary.join('\n')) });
            await sock.sendMessage(jid, { react: { text: "🎨", key: msg.key } }).catch(() => {});

        } catch (error) {
            const message = error.response?.data?.error || error.message;
            console.error('[TG] Plugin error:', message);
            if (statusMsg?.key) await sock.sendMessage(jid, { delete: statusMsg.key }).catch(() => {});
            await sock.sendMessage(jid, { react: { text: "❌", key: msg.key } }).catch(() => {});
            await msg.reply(line("(╥﹏╥) Couldn't import that sticker pack. Try again."));
        } finally {
            ready.forEach(s => cleanup(s.src));
            busy.delete(jid);
        }
}
