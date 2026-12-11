'use strict';
const { line, card } = require('../utils/ui');

/**
 * .sp  — search Pinterest + KLIPY, compile 20-30 stickers into ONE native
 *        WhatsApp sticker pack (the "View sticker pack" card) and send it.
 *
 *   .sp static <query>-<packname>   static pack   (Pinterest + KLIPY memes)
 *   .sp anim   <query>-<packname>   animated pack (KLIPY GIFs)
 *   .sp <query>-<packname>          one static pack AND one animated pack
 *
 *   Size  : small / medium / large  (or s / m / l; 20 / 40 / 60 stickers per pack). Default: medium.
 *   Packs : x2, x3 ...  several DIFFERENT packs from one search (no sticker repeats between them).
 *   Flags go first, in any order:   .sp anim large x2 naruto-My Pack
 *
 * "-<packname>" is optional ("|" works too). Default packname: Nyra, publisher: the sender's WhatsApp name (𝚴𝚾𝚸𝚨:零 if they have none)
 *
 * Needs: axios, node-webpmux, ffmpeg (all already used by your pin/klipy plugins).
 * No new dependencies and no Baileys swap — the native pack is built and
 * uploaded by this file (see sendNativePack). Drop it next to klipy.js.
 */

const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const WebP = require('node-webpmux');
const config = require('../config');
const { scheduleDelete, delaySecondsFromEnv, humanDelay } = require('../utils/autoDelete');

// ───────────────────────── Settings ─────────────────────────
const { AUTHOR: PUBLISHER, PACKNAME: DEFAULT_PACKNAME, authorFor } = require('../utils/stickerMeta');   // publisher = the sender's WhatsApp name (PUBLISHER if none); the pack name is used when no "-name" is given

const MIN_PACK = 3;                     // WhatsApp's smallest sticker pack; fewer leftovers are sent as plain stickers
const MAX_STICKERS = 40;                // default size (medium)
const SIZES = { small: 20, medium: 40, large: 60 };
const MAX_PACKS = 3;                    // packs per command
const MAX_TOTAL = 120;                  // stickers per command (keeps one command from running for ages)
const MIX_IN_ONE_PACK = true;          // plain ".sp": false = 2 packs (static + animated), true = 1 mixed pack
const CONCURRENCY = 3;                  // parallel download+ffmpeg jobs
const FFMPEG_TIMEOUT_MS = 25000;
const MAX_STATIC_BYTES = 100_000;       // per sticker
const MAX_ANIM_BYTES = 500_000;         // per sticker
const TEMP_DIR = path.join(process.cwd(), 'temp');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36';

const busy = new Set(); // one build per chat at a time

// ───────────────────────── Small helpers ─────────────────────────

const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest();

function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;
    if (!key) return undefined;
    if (!message) message = { conversation: msg.body || msg.text || '' };
    return { key, message };
}

function cleanup(...files) {
    files.forEach((f) => {
        if (f && fs.existsSync(f)) { try { fs.unlinkSync(f); } catch (e) {} }
    });
}

function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/** Keeps the search engine's relevance order, only mixing neighbours (groups of 8) so repeat searches are not identical. */
function lightShuffle(arr, group = 8) {
    const out = [];
    for (let i = 0; i < arr.length; i += group) out.push(...shuffle(arr.slice(i, i + group)));
    return out;
}

/** a, b, a, b ... but `ratio` items of a for every one of b (a is the better source). */
function weave(a, b, ratio = 2) {
    const out = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
        for (let k = 0; k < ratio && i < a.length; k++) out.push(a[i++]);
        if (j < b.length) out.push(b[j++]);
    }
    return out;
}

function interleave(a, b) {
    const out = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (i < a.length) out.push(a[i]);
        if (i < b.length) out.push(b[i]);
    }
    return out;
}

function customerIdFor(sender) {
    return crypto.createHash('md5').update(sender || 'anon').digest('hex');
}

function isValidImageBuffer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
    if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return true;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return true;
    if (buf.toString('latin1', 0, 3) === 'GIF') return true;
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return true;
    return false;
}

function sniffExt(buf) {
    if (buf[0] === 0xFF && buf[1] === 0xD8) return 'jpg';
    if (buf[0] === 0x89 && buf[1] === 0x50) return 'png';
    if (buf.toString('latin1', 0, 3) === 'GIF') return 'gif';
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
    return 'mp4';
}

// ───────────────────────── Input parsing ─────────────────────────
// ".sp anim large x2 death note | My Pack"
//   -> { mode:'anim', size:60, count:2, query:'death note', packname:'My Pack' }
// Flags are only read at the START of the message (any order); the first normal word ends them.
const SIZE_WORDS = { s: 'small', small: 'small', m: 'medium', medium: 'medium', l: 'large', large: 'large' };

function parseInput(raw) {
    let text = (raw || '').trim();
    let mode = 'both';
    let size = SIZES.medium;
    let count = 1;
    let asked = 1;

    for (;;) {
        const m = text.match(/^(\S+)(?:\s+([\s\S]*))?$/);
        if (!m) break;
        const tok = m[1].toLowerCase();
        const rest = (m[2] || '').trim();
        if (!rest) break; // never swallow the last word: it is the query
        if (/^(static|animated|anim)$/.test(tok)) { mode = tok === 'static' ? 'static' : 'anim'; text = rest; continue; }
        if (SIZE_WORDS[tok]) { size = SIZES[SIZE_WORDS[tok]]; text = rest; continue; }
        const c = tok.match(/^(?:x(\d)|(\d)x)$/);
        if (c) { asked = Math.max(1, Number(c[1] || c[2])); count = Math.min(MAX_PACKS, asked); text = rest; continue; }
        break;
    }

    // Separator: "|" if present, otherwise the LAST "-".
    // A hyphenated query with no packname needs a trailing "-":  ".sp spider-man-"
    let query = text;
    let packname = '';
    const bar = text.indexOf('|');
    const dash = text.lastIndexOf('-');
    if (bar !== -1) {
        query = text.slice(0, bar);
        packname = text.slice(bar + 1);
    } else if (dash !== -1) {
        query = text.slice(0, dash);
        packname = text.slice(dash + 1);
    }
    query = query.trim();
    packname = packname.trim().slice(0, 60) || DEFAULT_PACKNAME;

    // keep one command bounded: 60 x 3 would be 180 conversions
    while (count > 1 && size * count > MAX_TOTAL) count--;
    return { mode, size, count, asked, query, packname };
}

// ───────────────────────── ffmpeg ─────────────────────────
function ff(args) {
    return new Promise((resolve, reject) => {
        execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args],
            { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
            (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve()));
    });
}

const PAD = (s) => `scale=${s}:${s}:force_original_aspect_ratio=decrease,format=rgba,pad=${s}:${s}:(ow-iw)/2:(oh-ih)/2:color=#00000000`;

const toStaticWebp = (src, out, low) =>
    ff(['-i', src, '-vf', PAD(512), '-c:v', 'libwebp', '-lossless', '0', '-q:v', low ? '35' : '65', out]);

function toAnimWebp(src, out, low) {
    const size = low ? 384 : 512;
    const fps = low ? 10 : 12;
    const dur = low ? '5' : '7';
    return ff(['-i', src, '-t', dur, '-vf', `${PAD(size)},fps=${fps}`, '-loop', '0', '-an', '-vsync', '0',
        '-c:v', 'libwebp', '-lossless', '0', '-q:v', low ? '25' : '55', '-preset', low ? 'icon' : 'default', out]);
}

// Tray icon: first frame, 96x96 WebP
async function makeCover(firstSrc, fallbackWebp) {
    if (!firstSrc) return fallbackWebp;
    const out = path.join(TEMP_DIR, `sp_cover_${Date.now()}.webp`);
    try {
        await ff(['-i', firstSrc, '-frames:v', '1', '-vf', PAD(96), '-c:v', 'libwebp', '-lossless', '0', '-q:v', '70', out]);
        return fs.readFileSync(out);
    } catch (e) {
        return fallbackWebp;
    } finally { cleanup(out); }
}

// Card preview: 2x2 collage of the first 4 sources (falls back to 1 image, then to nothing)
async function makeThumb(srcs) {
    if (!srcs.length) return null;
    const out = path.join(TEMP_DIR, `sp_thumb_${Date.now()}.jpg`);
    const S = 128;
    const branch = (i) => `[${i}:v]scale=${S}:${S}:force_original_aspect_ratio=decrease,pad=${S}:${S}:(ow-iw)/2:(oh-ih)/2:color=white,setsar=1,format=yuv420p[v${i}]`;
    try {
        if (srcs.length >= 4) {
            const fc = [0, 1, 2, 3].map(branch).join(';') +
                ';[v0][v1]hstack=inputs=2[t];[v2][v3]hstack=inputs=2[b];[t][b]vstack=inputs=2,format=yuvj420p[o]';
            await ff([...srcs.slice(0, 4).flatMap((s) => ['-i', s]), '-filter_complex', fc, '-map', '[o]', '-frames:v', '1', '-q:v', '4', out]);
        } else {
            await ff(['-i', srcs[0], '-vf', 'scale=256:256:force_original_aspect_ratio=decrease,pad=256:256:(ow-iw)/2:(oh-ih)/2:color=white,format=yuvj420p',
                '-frames:v', '1', '-q:v', '4', out]);
        }
        return fs.readFileSync(out);
    } catch (e) {
        console.error('[sp] thumbnail failed:', e.message);
        return null;
    } finally { cleanup(out); }
}

// ───────────────────────── Sticker metadata (EXIF) ─────────────────────────
async function addMetadata(webpBuffer, packname, emoji, publisher = PUBLISHER) {
    try {
        const img = new WebP.Image();
        await img.load(webpBuffer);
        const json = {
            'sticker-pack-id': crypto.randomBytes(32).toString('hex'),
            'sticker-pack-name': packname,
            'sticker-pack-publisher': publisher,
            'emojis': [emoji]
        };
        const exifAttr = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
        const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8');
        const exif = Buffer.concat([exifAttr, jsonBuffer]);
        exif.writeUIntLE(jsonBuffer.length, 14, 4);
        img.exif = exif;
        return await img.save(null);
    } catch (e) {
        return webpBuffer;
    }
}

// ───────────────────────── Sources ─────────────────────────
const isPinPage = (v) => typeof v === 'string' && /pinterest\.com\/pin\//i.test(v);
const looksLikeImage = (v) => typeof v === 'string' && v.startsWith('http') && !isPinPage(v) &&
    (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(v) || v.includes('pinimg.com'));

function imageUrlFrom(item) {
    if (typeof item === 'string') return item.startsWith('http') && !isPinPage(item) ? item : null;
    if (!item || typeof item !== 'object') return null;
    const c = [
        item.image, item.image_url, item.imageUrl, item.thumbnail, item.media, item.media_url,
        item.direct_link, item.direct_url, item.img,
        Array.isArray(item.images) ? item.images[0] : null,
        item.images && typeof item.images === 'object' ? Object.values(item.images).find((v) => typeof v === 'string') : null
    ];
    return c.find(looksLikeImage) || Object.values(item).find(looksLikeImage) || null;
}

// ── relevance helpers (pure, tested) ──
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'pack', 'sticker', 'stickers', 'png', 'meme', 'memes']);
const queryWords = (q) => [...new Set(String(q || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w)))];

/** All the text a search result carries about itself (title, description, alt text...). */
function itemText(item) {
    if (!item || typeof item !== 'object') return '';
    return ['title', 'grid_title', 'description', 'alt', 'alt_text', 'seo_alt_text', 'auto_alt_text', 'caption', 'name', 'text']
        .map((k) => item[k]).filter((v) => typeof v === 'string').join(' ').toLowerCase();
}

/** Pinterest serves tiny thumbnails (75x75, 236x...) by default; ask for the big copy of the same picture. */
function bigPin(url) {
    if (!/pinimg\.com/i.test(url)) return url;
    return url.replace(/\/(\d{2,3}x(?:\d{2,3})?|60x60|75x75|136x136|170x|236x|474x|564x)\//i, '/736x/');
}
const tinyPin = (url) => /pinimg\.com\/(?:\d{1,2}x\d{0,2}|60x60|75x75|136x136)\//i.test(url);

/**
 * Pick the pins that are actually about the query, best first.
 *   match   : the result's own text mentions a word of the query                 -> kept, ranked first
 *   unknown : the result carries no text at all (cannot be judged)               -> kept as filler, ranked last
 *   other   : it has text and none of it mentions the query                      -> thrown away
 * With several query words, results that mention more of them rank higher.
 */
function rankPins(list, query) {
    const words = queryWords(query);
    const seen = new Set();
    const match = [], unknown = [];
    for (const item of list) {
        const raw = imageUrlFrom(item);
        if (!raw || tinyPin(raw)) continue;
        const url = bigPin(raw);
        if (seen.has(url)) continue;
        seen.add(url);
        const text = itemText(item);
        if (!text.trim() || !words.length) { unknown.push({ url, referer: 'https://www.pinterest.com/' }); continue; }
        const hits = words.filter((w) => text.includes(w)).length;
        if (hits) match.push({ url, hits, referer: 'https://www.pinterest.com/' });
    }
    match.sort((x, y) => y.hits - x.hits);          // stable: the API's own order breaks ties
    return { match, unknown };
}

async function pinterestCandidates(query) {
    // "sticker" in the search steers Pinterest to cut-outs and sticker art instead of wallpapers and photos
    const q = encodeURIComponent(`${query} sticker`);
    const apis = [
        `https://api.siputzx.my.id/api/s/pinterest?query=${q}`,
        `https://api.vreden.web.id/api/pinterest?query=${q}`,
        `https://api.ryzendesu.vip/api/search/pinterest?query=${q}`,
        `https://widipe.com/pinterest?text=${q}`
    ];
    for (const url of apis) {
        try {
            const { data } = await axios.get(url, { timeout: 10000, headers: { 'User-Agent': UA } });
            let list = [];
            if (Array.isArray(data)) list = data;
            else if (Array.isArray(data?.result)) list = data.result;
            else if (Array.isArray(data?.data)) list = data.data;
            else if (Array.isArray(data?.results)) list = data.results;
            else if (Array.isArray(data?.images)) list = data.images;
            else if (Array.isArray(data?.result?.images)) list = data.result.images;
            else if (Array.isArray(data?.result?.data)) list = data.result.data;
            const { match, unknown } = rankPins(list, query);
            if (match.length || unknown.length) return { match: match.slice(0, 60), unknown: unknown.slice(0, 40) };
        } catch (e) { /* try next endpoint */ }
    }
    return { match: [], unknown: [] };
}

function findMediaUrl(node, exts) {
    if (!node || typeof node !== 'object') return null;
    for (const key of Object.keys(node)) {
        const val = node[key];
        if (typeof val === 'string' && exts.some((ext) => val.toLowerCase().includes(ext))) return val;
        if (val && typeof val === 'object') {
            const nested = findMediaUrl(val, exts);
            if (nested) return nested;
        }
    }
    return null;
}

function klipyMediaUrl(item, source) {
    const node = item.file || item.files;
    if (source === 'meme') {
        return findMediaUrl(node, ['.png']) || findMediaUrl(node, ['.webp']) || findMediaUrl(node, ['.jpg', '.jpeg']);
    }
    return findMediaUrl(node, ['.mp4']) || findMediaUrl(node, ['.gif']) || findMediaUrl(node, ['.webp']);
}

async function klipyCandidates(query, source, customerId) {
    if (!config.klipyApiKey) return [];
    const endpoint = source === 'meme' ? 'static-memes' : 'gifs';
    const out = [];
    for (const page of [1, 2]) {
        try {
            const { data } = await axios.get(`https://api.klipy.com/api/v1/${config.klipyApiKey}/${endpoint}/search`, {
                params: { q: query, per_page: 30, page, customer_id: customerId },
                timeout: 15000
            });
            const items = data?.data?.data || [];
            if (!items.length) break;
            for (const item of items) {
                if (item?.type === 'ad') continue;
                const url = klipyMediaUrl(item, source);
                if (url) out.push({ url });
            }
        } catch (e) { break; }
    }
    return lightShuffle([...new Map(out.map((c) => [c.url, c])).values()]);
}

async function candidatesFor(kind, query, customerId) {
    if (kind === 'anim') return klipyCandidates(query, 'gif', customerId);
    const [pins, memes] = await Promise.all([pinterestCandidates(query), klipyCandidates(query, 'meme', customerId)]);
    // KLIPY's search is ranked, so its memes lead (2 for every pin); pins that really mention the query follow;
    // pins that could not be judged are only used if nothing better is left
    return [...weave(memes, pins.match, 2), ...pins.unknown];
}

// ───────────────────────── Build stickers ─────────────────────────
async function download(url, referer) {
    const { data } = await axios.get(url, {
        responseType: 'arraybuffer', timeout: 20000, maxRedirects: 5,
        headers: { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) }
    });
    return Buffer.from(data);
}

async function makeSticker(cand, kind, packname, publisher) {
    const isAnim = kind === 'anim';
    const buf = await download(cand.url, cand.referer);
    if (buf.length < 2000) return null;
    if (!isAnim && !isValidImageBuffer(buf)) return null;

    const id = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const src = path.join(TEMP_DIR, `sp_in_${id}.${sniffExt(buf)}`);
    const out = path.join(TEMP_DIR, `sp_out_${id}.webp`);
    const limit = isAnim ? MAX_ANIM_BYTES : MAX_STATIC_BYTES;
    const emoji = isAnim ? '🎬' : '📌';
    fs.writeFileSync(src, buf);

    try {
        for (const low of [false, true]) {
            await (isAnim ? toAnimWebp : toStaticWebp)(src, out, low);
            const final = await addMetadata(fs.readFileSync(out), packname, emoji, publisher);
            if (final.length <= limit) return { webp: final, src, animated: isAnim, emoji };
        }
        cleanup(src);
        return null;
    } catch (e) {
        cleanup(src);
        return null;
    } finally {
        cleanup(out);
    }
}

/** One search per kind; every pack then takes the NEXT unused candidates, so packs never repeat. */
async function makePool(kind, query, customerId) {
    return { kind, cands: await candidatesFor(kind, query, customerId), i: 0, seen: new Set() };
}

async function collectStickers({ pool, want, packname, publisher }) {
    const kind = pool.kind;
    const stickers = [];
    while (stickers.length < want && pool.i < pool.cands.length) {
        // never fetch more than the pack still needs, so no result is converted and then thrown away
        const batch = pool.cands.slice(pool.i, pool.i + Math.min(CONCURRENCY, want - stickers.length));
        pool.i += batch.length;
        const res = await Promise.allSettled(batch.map((c) => makeSticker(c, kind, packname, publisher)));
        for (const r of res) {
            if (r.status !== 'fulfilled' || !r.value) continue;
            const s = r.value;
            const h = sha1(s.webp);
            if (pool.seen.has(h) || stickers.length >= want) { cleanup(s.src); continue; }
            pool.seen.add(h);
            if (stickers.length >= 4) { cleanup(s.src); s.src = null; } // only the first 4 sources are needed (cover + preview)
            stickers.push(s);
        }
    }
    return stickers;
}

// ───────────────────────── Native sticker pack ─────────────────────────
// Store-only ZIP (no compression, no dependency)
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

function makeZip(files) {
    const parts = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
        const name = Buffer.from(f.name, 'utf8');
        const crc = crc32(f.data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);            // version needed
        local.writeUInt16LE(0x0800, 6);        // flags: UTF-8 names
        local.writeUInt16LE(0, 8);             // method: store
        local.writeUInt16LE(0, 10);            // time
        local.writeUInt16LE(0x0021, 12);       // date (1980-01-01)
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(f.data.length, 18);
        local.writeUInt32LE(f.data.length, 22);
        local.writeUInt16LE(name.length, 26);
        local.writeUInt16LE(0, 28);
        parts.push(local, name, f.data);

        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt16LE(0, 10);
        cd.writeUInt16LE(0, 12);
        cd.writeUInt16LE(0x0021, 14);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(f.data.length, 20);
        cd.writeUInt32LE(f.data.length, 24);
        cd.writeUInt16LE(name.length, 28);
        cd.writeUInt32LE(offset, 42);
        central.push(cd, name);
        offset += 30 + name.length + f.data.length;
    }
    const cdBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, cdBuf, eocd]);
}

// WhatsApp media encryption: HKDF(mediaKey, info) -> iv | cipherKey | macKey, AES-256-CBC, 10-byte HMAC
function encryptMedia(plain, info, mediaKey) {
    const expanded = Buffer.from(crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(0), Buffer.from(info), 112));
    const iv = expanded.subarray(0, 16);
    const cipherKey = expanded.subarray(16, 48);
    const macKey = expanded.subarray(48, 80);
    const cipher = crypto.createCipheriv('aes-256-cbc', cipherKey, iv);
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const mac = crypto.createHmac('sha256', macKey).update(iv).update(enc).digest().subarray(0, 10);
    const file = Buffer.concat([enc, mac]);
    return { file, fileSha256: sha256(plain), fileEncSha256: sha256(file) };
}

// Load Baileys once, register the two upload paths it doesn't ship, and verify the proto knows the pack fields
let bailPromise;
function loadBaileys() {
    if (!bailPromise) bailPromise = (async () => {
        const names = [config.baileysPackage, '@whiskeysockets/baileys', 'baileys', '@adiwajshing/baileys'].filter(Boolean);
        let mod;
        for (const name of names) {
            try { mod = require(name); break; } catch (e) {
                if (e.code === 'ERR_REQUIRE_ESM') { try { mod = await import(name); break; } catch (e2) {} }
            }
        }
        if (!mod) throw new Error('Could not load Baileys (set config.baileysPackage to its package name).');
        if (!mod.MEDIA_PATH_MAP) throw new Error('This Baileys build does not export MEDIA_PATH_MAP.');

        mod.MEDIA_PATH_MAP['sticker-pack'] = '/mms/sticker-pack';
        mod.MEDIA_PATH_MAP['sticker-pack-thumbnail'] = '/mms/thumbnail-sticker-pack';

        const SPM = mod.proto?.Message?.StickerPackMessage;
        if (!SPM) throw new Error('This Baileys version has no StickerPackMessage in its protobuf. It needs a newer WAProto.');
        const core = {
            stickerPackId: 'x', name: 'n', publisher: 'p', fileLength: 1, fileSha256: Buffer.alloc(32, 1),
            fileEncSha256: Buffer.alloc(32, 2), mediaKey: Buffer.alloc(32, 3), directPath: '/d', packDescription: 'd',
            mediaKeyTimestamp: 1, trayIconFileName: 't.webp', stickerPackSize: 1, stickerPackOrigin: 2,
            stickers: [{ fileName: 'f', isAnimated: true, emojis: ['a'], accessibilityLabel: 'a', isLottie: false, mimetype: 'image/webp' }]
        };
        const thumb = {
            thumbnailDirectPath: '/t', thumbnailSha256: Buffer.alloc(32, 4), thumbnailEncSha256: Buffer.alloc(32, 5),
            thumbnailHeight: 256, thumbnailWidth: 256
        };
        const roundTrip = (o) => SPM.decode(SPM.encode(SPM.fromObject(o)).finish());
        const lost = (o) => { const d = roundTrip(o); return Object.keys(o).filter((k) => d[k] === undefined || d[k] === null); };
        const missingCore = lost(core);
        if (missingCore.length) throw new Error(`StickerPackMessage in this Baileys lacks fields: ${missingCore.join(', ')}`);
        // don't write onto the module: some Baileys builds freeze their exports
        return { mod, thumbOk: lost(thumb).length === 0 };
    })();
    return bailPromise;
}

// waUploadToServer takes a stream or a file path depending on the Baileys version -> try both
async function uploadEncrypted(sock, encBuf, fileEncSha256, mediaType) {
    const tmp = path.join(TEMP_DIR, `sp_enc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.bin`);
    fs.writeFileSync(tmp, encBuf);
    const opts = { mediaType, fileEncSha256B64: fileEncSha256.toString('base64') };
    const attempts = [
        async () => {
            const s = fs.createReadStream(tmp);
            s.on('error', () => {}); // never let an unused/failed stream crash the bot
            try { return await sock.waUploadToServer(s, opts); } finally { s.destroy(); }
        },
        async () => sock.waUploadToServer(tmp, opts),
        async () => sock.waUploadToServer(encBuf, opts)
    ];
    let lastErr = new Error('upload failed');
    try {
        for (const attempt of attempts) {
            try {
                const res = await attempt();
                if (res?.directPath) return res;
                lastErr = new Error('upload returned no directPath');
            } catch (e) { lastErr = e; }
        }
    } finally { cleanup(tmp); }
    throw lastErr;
}

async function sendNativePack({ sock, chat, quoted, name, description, stickers, coverWebp, thumbJpeg, publisher = PUBLISHER }) {
    const { mod: bail, thumbOk } = await loadBaileys();
    const packId = crypto.randomUUID();
    const trayName = `${packId}.webp`;

    const entries = [];
    const protoStickers = stickers.map((s, i) => {
        const hash = sha256(s.webp).toString('base64');
        const fileName = `${String(i).padStart(2, '0')}_${encodeURIComponent(hash)}.webp`;
        entries.push({ name: fileName, data: s.webp });
        return { fileName, isAnimated: s.animated, emojis: [s.emoji], accessibilityLabel: '', isLottie: false, mimetype: 'image/webp' };
    });
    entries.push({ name: trayName, data: coverWebp });

    const zip = makeZip(entries);
    const mediaKey = crypto.randomBytes(32);
    const pack = encryptMedia(zip, 'WhatsApp Sticker Pack Keys', mediaKey);
    const upPack = await uploadEncrypted(sock, pack.file, pack.fileEncSha256, 'sticker-pack');

    let thumbFields = {};
    if (thumbJpeg && thumbOk) {
        try {
            const t = encryptMedia(thumbJpeg, 'WhatsApp Sticker Pack Thumbnail Keys', mediaKey); // same mediaKey as the pack
            const upThumb = await uploadEncrypted(sock, t.file, t.fileEncSha256, 'sticker-pack-thumbnail');
            thumbFields = {
                thumbnailDirectPath: upThumb.directPath,
                thumbnailSha256: t.fileSha256,
                thumbnailEncSha256: t.fileEncSha256,
                thumbnailHeight: 256,
                thumbnailWidth: 256
            };
        } catch (e) {
            console.error('[sp] thumbnail upload failed, sending without preview:', e.message);
        }
    }

    const stickerPackMessage = {
        stickerPackId: packId,
        name,
        publisher,
        stickers: protoStickers,
        fileLength: zip.length,
        fileSha256: pack.fileSha256,
        fileEncSha256: pack.fileEncSha256,
        mediaKey,
        directPath: upPack.directPath,
        packDescription: description,
        mediaKeyTimestamp: Math.floor(Date.now() / 1000),
        trayIconFileName: trayName,
        stickerPackSize: zip.length,
        stickerPackOrigin: 2, // USER_CREATED
        ...thumbFields
    };

    const waMsg = bail.generateWAMessageFromContent(chat, { stickerPackMessage }, { userJid: sock.user.id, quoted });
    await sock.relayMessage(chat, waMsg.message, { messageId: waMsg.key.id });
    return waMsg.key;
}

// ───────────────────────── Command ─────────────────────────
const runSp = async (ctx) => {
    const { sock, msg, remoteJid, param, args, PREFIX, prefix } = ctx;
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const p = PREFIX || prefix || '.';
    const quoted = getSafeQuoted(msg);
    const react = (text) => (msg?.key ? sock.sendMessage(chat, { react: { text, key: msg.key } }).catch(() => {}) : null);

    const { mode, size, count, asked, query, packname } = parseInput(param || (Array.isArray(args) ? args.join(' ') : ''));

    if (!query) {
        return sock.sendMessage(chat, {
            text: card({
                title: 'Sticker packs', mood: 'warn',
                lines: [
                    '(￢_￢) Tell me what to search for, baka.',
                    '',
                    `❯ ${p}sp naruto`,
                    `❯ ${p}sp anim naruto-My Pack`,
                    `❯ ${p}sp static large cats`,
                    `❯ ${p}sp anim large x2 naruto`,
                    ''
                ],
                rows: [
                    ['Type', 'static / anim (leave out for both)'],
                    ['Size', 'small 20 · medium 40 · large 60'],
                    ['Packs', 'x2 or x3 = more packs, no repeats'],
                    ['Name', 'add -Name after the search']
                ]
            })
        }, { quoted });
    }

    if (busy.has(chat)) {
        return sock.sendMessage(chat, { text: line('(・_・;) I\'m still building a pack in this chat. Wait for it first.') }, { quoted });
    }
    busy.add(chat);

    try {
        fs.mkdirSync(TEMP_DIR, { recursive: true });
        await react('🔍');
        const kindsFor = mode === 'static' ? ['static'] : mode === 'anim' ? ['anim'] : ['static', 'anim'];
        const sizeName = size === 20 ? 'small' : size === 60 ? 'large' : 'medium';
        const expireSeconds = delaySecondsFromEnv();
        await sock.sendMessage(chat, {
            text: card({
                title: count > 1 ? `Building ${count} packs` : 'Building your pack', mood: 'wait',
                lines: [`${sizeName} · ${size} stickers each${count > 1 ? ' · they arrive one by one' : ''}`,
                    ...(expireSeconds > 0 ? [`⏳ Each pack disappears ${humanDelay(expireSeconds)} after it arrives, so add it right away.`] : []),
                    ...(asked > count ? [`(￢_￢) ${asked} is too many. ${count} is my limit at ${size} each (max ${MAX_PACKS} packs, ${MAX_TOTAL} stickers per command).`] : [])]
            })
        }, { quoted });

        const customerId = customerIdFor(msg?.sender);
        // ONE search per kind, shared by every pack, so packs never repeat each other
        const pools = {};
        for (const kind of kindsFor) pools[kind] = await makePool(kind, query, customerId);

        let sent = 0;
        const problems = [];
        const notes = [];

        for (let n = 1; n <= count; n++) {
            const name = count > 1 ? `${packname} ${n}` : packname;
            const label = count > 1 ? `pack ${n}` : kindsFor.join('+');
            const stickers = [];
            try {
                for (const kind of kindsFor) {
                    const want = kindsFor.length === 1 ? size
                        : kind === 'static' ? Math.ceil(size / 2) : size - stickers.length;
                    stickers.push(...await collectStickers({ pool: pools[kind], want, packname: name, publisher: authorFor(msg) }));
                }

                const exhausted = stickers.length < size; // the search had nothing more to give

                if (stickers.length === 0) {
                    if (n === 1) problems.push(`found nothing for "${query}"`);
                    break;
                }

                if (stickers.length < MIN_PACK) {
                    // too few for a pack: still send them, as plain stickers
                    for (const st of stickers) {
                        const sentLoose = await sock.sendMessage(chat, { sticker: st.webp }, { quoted });
                        scheduleDelete({ sock, chat, key: sentLoose?.key, seconds: expireSeconds, log: console });
                    }
                    notes.push(stickers.length > 1 ? `only ${stickers.length} stickers were left, so I sent them loose` : 'only 1 sticker was left, so I sent it loose');
                    sent++;
                    break;
                }

                if (exhausted) notes.push(n === 1
                    ? `the search only had ${stickers.length} stickers for "${query}"`
                    : `pack ${n} has ${stickers.length} stickers, that's everything the search had left`);

                const srcs = stickers.map((s) => s.src).filter(Boolean);
                const coverWebp = await makeCover(srcs[0], stickers[0].webp);
                const thumbJpeg = await makeThumb(srcs);

                const packKey = await sendNativePack({
                    sock, chat, quoted, name,
                    description: `Stickers for ${query}${count > 1 ? ` (${n}/${count})` : ''}`,
                    stickers, coverWebp, thumbJpeg, publisher: authorFor(msg)
                });
                scheduleDelete({ sock, chat, key: packKey, seconds: expireSeconds, log: console });
                sent++;
                if (exhausted) break; // nothing left for another pack
            } catch (e) {
                console.error(`[sp] ${label} failed:`, e);
                problems.push(`${label}: ${String(e.message || e).slice(0, 160)}`);
            } finally {
                stickers.forEach((s) => cleanup(s.src));
            }
        }

        if (sent === 0) {
            await react('❌');
            await sock.sendMessage(chat, {
                text: line(`(╥﹏╥) Couldn't build a pack for "${query}".\n${problems.map((x) => `• ${x}`).join('\n')}`)
            }, { quoted });
        } else {
            await react('✅');
            const extra = [...problems, ...notes];
            if (extra.length) {
                await sock.sendMessage(chat, {
                    text: line(`(´･ω･\`) Heads up:\n${extra.map((x) => `• ${x}`).join('\n')}`)
                }, { quoted });
            }
        }
    } catch (err) {
        console.error('[sp] fatal:', err);
        await react('❌');
        await sock.sendMessage(chat, { text: line('(╥﹏╥) Something broke while building that. Try again?') }, { quoted });
    } finally {
        busy.delete(chat);
    }
};

module.exports = {
    name: 'sp',
    aliases: [],
    command: ['sp'],
    category: 'converter',
    description: 'Sticker packs from Pinterest/KLIPY. .sp [static|anim] [small|medium|large] [x2|x3] <query>-<packname>  (20/40/60 per pack, several packs with no repeats)',
    tool: {
        natural: true, fast: true, needs: 'text',
        usage: 'sp <topic>-<pack name>',
        does: 'sends a native WhatsApp sticker pack about a topic',
        keywords: ['pack', 'stickers', 'sticker pack']
    },
    cooldown: 30,
    enabled: true,

    exec: async (ctx) => runSp(ctx),
    execute: async (ctx) => runSp(ctx),

    _internals: { parseInput, rankPins, queryWords, bigPin, weave, lightShuffle, makeZip, encryptMedia, crc32, sendNativePack, makeCover, makeThumb, TEMP_DIR, MAX_STATIC_BYTES, MAX_ANIM_BYTES, MAX_STICKERS }
};
