const { line } = require('../utils/ui');
const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const WebP = require('node-webpmux');
const config = require('../config');


const FFMPEG_TIMEOUT_MS = 20000;
const FFMPEG_MAX_BUFFER = 1024 * 1024;
const MAX_AMOUNT = 5;

const COMMAND_SOURCE = { klipy: 'gif', k: 'gif', ka: 'gif', ks: 'meme' };
const SOURCE_ENDPOINT = { gif: 'gifs', meme: 'static-memes' };


function customerIdFor(sender) {
    return crypto.createHash('md5').update(sender || 'anon').digest('hex');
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

function extractItemMedia(item, source) {
    const mediaNode = item.file || item.files;
    if (source === 'meme') {
        return findMediaUrl(mediaNode, ['.png']) ||
               findMediaUrl(mediaNode, ['.webp']) ||
               findMediaUrl(mediaNode, ['.jpg', '.jpeg']);
    }
    return findMediaUrl(mediaNode, ['.mp4']) ||
           findMediaUrl(mediaNode, ['.gif']) ||
           findMediaUrl(mediaNode, ['.webp']);
}

async function searchKlipy(query, amount, customerId, source) {
    if (!config.klipyApiKey) {
        throw new Error('KLIPY_API_KEY is not configured on the bot.');
    }

    const endpointSegment = SOURCE_ENDPOINT[source] || 'gifs';

    const url = `https://api.klipy.com/api/v1/${config.klipyApiKey}/${endpointSegment}/search`;
    const { data } = await axios.get(url, {
        params: { q: query, per_page: 30, customer_id: customerId },
        timeout: 15000
    });

    const items = data?.data?.data || [];
    if (!items.length) throw new Error('No results found for that search.');

    let validItems = items
        .filter(item => item?.type !== 'ad')
        .map(item => ({ mediaUrl: extractItemMedia(item, source) }))
        .filter(r => r.mediaUrl);

    for (let i = validItems.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [validItems[i], validItems[j]] = [validItems[j], validItems[i]];
    }

    if (!validItems.length) throw new Error('No usable results found for that search.');

    return validItems.slice(0, amount);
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

function convertVideoToWebp(tempInput, tempOutput, isLow) {
    return new Promise((resolve, reject) => {
        const scaleSize = isLow ? '384' : '512';
        const fps = isLow ? '10' : '12';
        const duration = isLow ? '5' : '7';

        const vfVideoFilter = `scale=${scaleSize}:${scaleSize}:force_original_aspect_ratio=decrease,format=rgba,pad=${scaleSize}:${scaleSize}:(ow-iw)/2:(oh-ih)/2:color=#00000000,fps=${fps}`;
        const vidCompression = isLow
            ? '-c:v libwebp -lossless 0 -q:v 25 -preset icon'
            : '-c:v libwebp -lossless 0 -q:v 55 -preset default';

        const cmd = `ffmpeg -i "${tempInput}" -t ${duration} -vf "${vfVideoFilter}" -loop 0 -an -vsync 0 ${vidCompression} -y "${tempOutput}"`;

        exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, (err, stdout, stderr) => {
            if (err) return reject(new Error(stderr || err.message));
            resolve();
        });
    });
}

function convertImageToWebp(tempInput, tempOutput, isLow) {
    return new Promise((resolve, reject) => {
        const vfImageFilter = `scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000`;
        const imgCompression = isLow
            ? '-c:v libwebp -lossless 0 -q:v 40'
            : '-c:v libwebp -lossless 1';

        const cmd = `ffmpeg -i "${tempInput}" -vf "${vfImageFilter}" ${imgCompression} -y "${tempOutput}"`;

        exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, (err, stdout, stderr) => {
            if (err) return reject(new Error(stderr || err.message));
            resolve();
        });
    });
}

const runKlipy = async ({ sock, msg, remoteJid, param, PREFIX, prefix, commandName, command }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';
    const source = COMMAND_SOURCE[(commandName || command || '').toLowerCase()] || 'gif';
    const argsList = (param || '').trim().split(/\s+/);

    if (argsList.length === 0 || !argsList[0]) {
        return await sock.sendMessage(chatJid, {
            text: line(`(￢_￢) Give me something to search for.\nUsage: ${prefixStr}${commandName || 'k'} <query> <amount>`)
        }, { quoted: msg });
    }

    let amount = 1;
    let lastArg = argsList[argsList.length - 1];

    if (/^\d+$/.test(lastArg)) {
        amount = parseInt(lastArg, 10);
        argsList.pop();
    }

    const query = argsList.join(' ').trim();
    if (!query) {
        return await sock.sendMessage(chatJid, {
            text: line(`(￢_￢) Give me something to search for.\nUsage: ${prefixStr}${commandName || 'k'} <query> <amount>`)
        }, { quoted: msg });
    }

    amount = Math.min(amount, MAX_AMOUNT);

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '🔍', key: msg.key } }).catch(() => {});
    }

    try {
        const results = await searchKlipy(query, amount, customerIdFor(msg?.sender), source);
        const { PACKNAME: packname, authorFor } = require('../utils/stickerMeta');
        const author = authorFor(msg);
        const isMeme = source === 'meme';

        for (let i = 0; i < results.length; i++) {
            const mediaUrl = results[i].mediaUrl;
            if (!mediaUrl) continue;

            const buffer = await downloadBuffer(mediaUrl);
            const timestamp = Date.now();
            const inputExt = isMeme ? 'png' : 'mp4';
            const tempInput = path.join(__dirname, `../temp_klipy_${timestamp}.${inputExt}`);
            const tempOutput = path.join(__dirname, `../temp_klipy_${timestamp}.webp`);

            try {
                fs.writeFileSync(tempInput, buffer);

                const convert = isMeme ? convertImageToWebp : convertVideoToWebp;
                await convert(tempInput, tempOutput, false);
                let rawBuffer = fs.readFileSync(tempOutput);
                let finalBuffer = await addMetadata(rawBuffer, packname, author);

                if (finalBuffer.length > 1000000) {
                    cleanup(tempOutput);
                    await convert(tempInput, tempOutput, true);
                    rawBuffer = fs.readFileSync(tempOutput);
                    finalBuffer = await addMetadata(rawBuffer, packname, author);
                }

                await sock.sendMessage(chatJid, { sticker: finalBuffer }, { quoted: msg });

            } catch (err) {
                console.error(`Error processing sticker ${i + 1} in klipy.js:`, err);
            } finally {
                cleanup(tempInput, tempOutput);
            }
        }

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }

    } catch (error) {
        console.error('Klipy Plugin Error:', error);
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await sock.sendMessage(chatJid, {
            text: line('(╥﹏╥) Couldn\'t fetch or build those stickers. Try again?')
        }, { quoted: msg });
    }
};

module.exports = {
    name: 'klipy',
    aliases: ['k', 'ka', 'ks'],
    command: ['klipy', 'k', 'ka', 'ks'],
    category: 'converter',
    description: 'Searches KLIPY and sends the results straight as stickers — .k/.ka for animated GIFs, .ks for static memes.',
    tool: {
        natural: true, needs: 'text',
        usage: 'ka <search> (animated) or ks <search> (static)',
        does: 'sends animated or static meme stickers for a search',
        keywords: ['meme', 'memes', 'gif']
    },
    cooldown: 8,
    enabled: true,

    exec: async (ctx) => runKlipy(ctx),
    execute: async (ctx) => runKlipy(ctx)
};
