const { line, FOOTER } = require('../utils/ui');
const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const WebP = require('node-webpmux');
const config = require('../config');


const RESULTS_PER_SEARCH = 8;
const CACHE_TTL_MS = 5 * 60 * 1000;

const searchCache = new Map();


const isUrl = (str) => /^https?:\/\/[^\s]+$/i.test(str);
const isIndex = (str) => /^\d+$/.test(str.trim());

function customerIdFor(sender) {
    return crypto.createHash('md5').update(sender || 'anon').digest('hex');
}

function klipyPageToQuery(url) {
    try {
        const parsed = new URL(url);
        if (!parsed.hostname.endsWith('klipy.com')) return null;
        const slug = parsed.pathname.split('/').filter(Boolean).pop();
        if (!slug) return null;
        return slug.replace(/-[a-z0-9]+$/i, '').replace(/-/g, ' ').trim() || slug.replace(/-/g, ' ');
    } catch (e) {
        return null;
    }
}

function findMediaUrl(node, exts) {
    if (!node || typeof node !== 'object') return null;
    for (const key of Object.keys(node)) {
        const val = node[key];
        if (typeof val === 'string' && exts.some(ext => val.toLowerCase().includes(ext))) {
            return val;
        }
        if (val && typeof val === 'object') {
            const nested = findMediaUrl(val, exts);
            if (nested) return nested;
        }
    }
    return null;
}

function extractItemMedia(item) {
    const mediaNode = item.file || item.files;
    return findMediaUrl(mediaNode, ['.mp4']) || findMediaUrl(mediaNode, ['.gif']) || findMediaUrl(mediaNode, ['.webp']);
}

async function searchKlipyList(query, customerId) {
    if (!config.klipyApiKey) {
        throw new Error('KLIPY_API_KEY is not configured on the bot.');
    }

    const url = `https://api.klipy.com/api/v1/${config.klipyApiKey}/gifs/search`;
    const { data } = await axios.get(url, {
        params: { q: query, per_page: RESULTS_PER_SEARCH, customer_id: customerId },
        timeout: 15000
    });

    const items = data?.data?.data || [];
    if (!items.length) throw new Error('No GIF results found for that search.');

    return items.map(item => ({
        title: item.title || (item.slug || '').replace(/-[a-z0-9]+$/i, '').replace(/-/g, ' ') || 'Untitled',
        slug: item.slug,
        previewUrl: item.slug ? `https://klipy.com/gifs/${item.slug}` : null,
        mediaUrl: extractItemMedia(item)
    })).filter(r => r.mediaUrl);
}

async function resolveSingleMedia(query, customerId) {
    const results = await searchKlipyList(query, customerId);
    return results[0].mediaUrl;
}

async function downloadBuffer(url) {
    const { data } = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 20000,
        headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    return Buffer.from(data);
}

function cleanup(...files) {
    files.forEach(file => {
        if (file && fs.existsSync(file)) {
            try { fs.unlinkSync(file); } catch (e) {}
        }
    });
}

async function addMetadata(webpBuffer, packname, author) {
    try {
        const img = new WebP.Image();
        await img.load(webpBuffer);

        const json = {
            'sticker-pack-id': crypto.randomBytes(32).toString('hex'),
            'sticker-pack-name': packname,
            'sticker-pack-publisher': author,
            'emojis': ['🎬']
        };

        const exifAttr = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
        const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8');
        let exif = Buffer.concat([exifAttr, jsonBuffer]);
        exif.writeUIntLE(jsonBuffer.length, 14, 4);

        img.exif = exif;
        return await img.save(null);
    } catch (e) {
        console.error('Metadata injection error:', e);
        return webpBuffer;
    }
}

function convertToWebpSticker(tempInput, tempOutput) {
    return new Promise((resolve, reject) => {
        const vf = `scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,fps=12`;
        const cmd = `ffmpeg -i "${tempInput}" -t 7 -vf "${vf}" -loop 0 -an -vsync 0 -c:v libwebp -lossless 0 -q:v 55 -preset default "${tempOutput}"`;

        exec(cmd, { timeout: 20000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) return reject(new Error(stderr || err.message));
            resolve();
        });
    });
}

async function sendMedia({ msg, mediaUrl, stickerMode, chatJid, sock }) {
    const buffer = await downloadBuffer(mediaUrl);

    if (!stickerMode) {
        await msg.reply({ video: buffer, gifPlayback: true, caption: FOOTER });
        return;
    }

    const timestamp = Date.now();
    const tempInput = path.join(__dirname, `../temp_tenor_${timestamp}.mp4`);
    const tempOutput = path.join(__dirname, `../temp_tenor_${timestamp}.webp`);

    try {
        fs.writeFileSync(tempInput, buffer);
        await convertToWebpSticker(tempInput, tempOutput);

        const rawBuffer = fs.readFileSync(tempOutput);
        const { PACKNAME, authorFor } = require('../utils/stickerMeta');
        const finalBuffer = await addMetadata(rawBuffer, PACKNAME, authorFor(msg));

        if (finalBuffer.length > 1000000) {
            cleanup(tempInput, tempOutput);
            if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
            throw new SizeLimitError();
        }

        await msg.reply({ sticker: finalBuffer });
        cleanup(tempInput, tempOutput);
    } catch (e) {
        cleanup(tempInput, tempOutput);
        throw e;
    }
}

class SizeLimitError extends Error {
    constructor() {
        super('SIZE_LIMIT');
    }
}

function pruneExpired() {
    const now = Date.now();
    for (const [key, val] of searchCache.entries()) {
        if (val.expiresAt < now) searchCache.delete(key);
    }
}

const runTenor = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';
    const argsList = Array.isArray(args) ? [...args] : (param || '').split(/\s+/);

    let stickerMode = false;
    if (argsList[0]?.toLowerCase() === 's') {
        stickerMode = true;
        argsList.shift();
    }
    const query = argsList.join(' ').trim();

    if (!query) {
        return await msg.reply(line(
            `(￢_￢) Give me a search term or a direct link.\n` +
            `${prefixStr}tenor <search term> — search\n` +
            `${prefixStr}tenor <number> — send as GIF\n` +
            `${prefixStr}tenor s <number> — send as sticker`
        ));
    }

    pruneExpired();

    try {
        if (isUrl(query)) {
            if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});

            const resolvedQuery = klipyPageToQuery(query);
            const mediaUrl = resolvedQuery
                ? await resolveSingleMedia(resolvedQuery, customerIdFor(msg?.sender))
                : query;

            await sendMedia({ msg, mediaUrl, stickerMode, chatJid, sock });
            if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
            return;
        }

        if (isIndex(query)) {
            const cached = searchCache.get(chatJid);
            if (!cached) {
                return await msg.reply(line(`(・_・;) No active search here. Run ${prefixStr}tenor <search term> first.`));
            }

            const index = parseInt(query, 10) - 1;
            const picked = cached.results[index];
            if (!picked) {
                return await msg.reply(line(`(・_・;) No result #${query}. Valid range: 1–${cached.results.length}`));
            }

            if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
            await sendMedia({ msg, mediaUrl: picked.mediaUrl, stickerMode, chatJid, sock });
            if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
            return;
        }

        const results = await searchKlipyList(query, customerIdFor(msg?.sender));
        searchCache.set(chatJid, { expiresAt: Date.now() + CACHE_TTL_MS, results });

        const lines = results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.previewUrl || '(no preview link)'}`);
        lines.push('');
        lines.push(`▸ \`${prefixStr}tenor <number>\` — send as GIF`);
        lines.push(`▸ \`${prefixStr}tenor s <number>\` — send as sticker`);
        lines.push('▸ Results expire in 5 minutes');

        await msg.reply(line(lines.join('\n')));

    } catch (error) {
        if (error instanceof SizeLimitError) {
            return await msg.reply(line(`(・_・;) That one's too large for a sticker. Grab it as a GIF first, then use ${prefixStr}s low on it.`));
        }

        console.error('Tenor Plugin Error:', error);
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await msg.reply(line('(╥﹏╥) Couldn\'t fetch that. Try again.'));
    }
};

module.exports = {
    name: 'tenor',
    aliases: ['t'],
    category: 'downloader',
    description: 'Searches GIFs and sends a result as a GIF or sticker.',
    tool: {
        natural: true, needs: 'text',
        usage: 'tenor <search>',
        does: 'sends a GIF for a search',
        keywords: ['gif', 'gifs']
    },
    cooldown: 5,
    enabled: true,

    exec: async (ctx) => runTenor(ctx),
    execute: async (ctx) => runTenor(ctx)
};
