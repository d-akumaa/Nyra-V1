const { line } = require('../utils/ui');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');
const WebP = require('node-webpmux');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;
const FFMPEG_TIMEOUT_MS = 20000;
const FFMPEG_MAX_BUFFER = 1024 * 1024;
const MAX_STICKER_AMOUNT = 5;

function isValidImageBuffer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
    if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return true;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return true;
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return true;
    if (buf.toString('utf8', 0, 4) === 'RIFF' && buf.toString('utf8', 8, 12) === 'WEBP') return true;
    return false;
}

function shuffleArray(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}


function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;
    if (!key) return undefined;
    if (!message) {
        message = { conversation: msg.body || msg.text || "" };
    }
    return { key, message };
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
            'emojis': ['📌']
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

async function sendAsSticker({ sock, targetJid, quoted, sourcePath, isVideo, msg }) {
    const timestamp = Date.now();
    const tempOutput = path.join(process.cwd(), 'temp', `ps_out_${timestamp}.webp`);
    const { PACKNAME: packname, authorFor } = require('../utils/stickerMeta');
    const author = authorFor(msg);

    try {
        const convert = isVideo ? convertVideoToWebp : convertImageToWebp;
        await convert(sourcePath, tempOutput, false);
        let rawBuffer = fs.readFileSync(tempOutput);
        let finalBuffer = await addMetadata(rawBuffer, packname, author);

        if (finalBuffer.length > 1000000) {
            cleanup(tempOutput);
            await convert(sourcePath, tempOutput, true);
            rawBuffer = fs.readFileSync(tempOutput);
            finalBuffer = await addMetadata(rawBuffer, packname, author);
        }

        await sock.sendMessage(targetJid, { sticker: finalBuffer }, { quoted });
        return true;
    } finally {
        cleanup(tempOutput);
    }
}

const runPinterest = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix, commandName, command }) => {
    const targetJid = remoteJid || msg.from || msg.key?.remoteJid;
    const prefixStr = PREFIX || prefix || '.';
    const isSticker = (commandName || command || '').toLowerCase() === 'ps';

    let input = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();
    if (!input) {
        input = msg?.quoted?.body || '';
    }
    input = input.trim();

    const quoted = getSafeQuoted(msg);

    if (!input) {
        return await sock.sendMessage(targetJid, {
            text: line(
                `(￢_￢) Give me a Pinterest link, or some search terms, baka.\n` +
                `${prefixStr}${isSticker ? 'ps' : 'pin'} <link>\n` +
                `${prefixStr}${isSticker ? 'ps' : 'pin'} anime wallpaper` +
                (isSticker ? '' : `\n${prefixStr}pin anime wallpaper 10 — send 10 results (max 15)`)
            )
        }, { quoted });
    }

    await sock.sendMessage(targetJid, { react: { text: '📌', key: msg.key } }).catch(() => {});

    const urlMatch = input.match(/(https?:\/\/(www\.)?(pinterest\.com|pin\.it)\/[^\s]+)/i);

    if (urlMatch) {
        const url = urlMatch[0];
        let filePath = '';
        let success = false;

        try {
            const apis = [
                `https://api-aswin-sparky.koyeb.app/api/downloader/pin?url=${encodeURIComponent(url)}`,
                `https://jerrycoder.oggyapi.workers.dev/down/pinterest?url=${encodeURIComponent(url)}`,
                `https://api.ryzendesu.vip/api/downloader/pinterest?url=${encodeURIComponent(url)}`,
                `https://xeon-apis.onrender.com/pin?url=${encodeURIComponent(url)}`
            ];

            for (let i = 0; i < apis.length; i++) {
                let mediaUrl = '';
                let isVideo = false;

                try {
                    const res = await axios.get(apis[i], { timeout: 15000 });
                    const data = res.data;

                    if (data.videos && data.videos.length > 0) mediaUrl = data.videos[0];
                    else if (data.images && data.images.length > 0) mediaUrl = data.images[0];
                    else if (typeof data.result === 'string' && data.result.startsWith('http')) mediaUrl = data.result;
                    else if (data.data && data.data.url) mediaUrl = data.data.url;
                    else if (data.url) mediaUrl = data.url;
                    else if (data.result && data.result.url) mediaUrl = data.result.url;
                    else if (data.media) mediaUrl = data.media;

                    if (!mediaUrl) continue;
                    if (mediaUrl.includes('pincdn.app') && i < apis.length - 1) continue;

                    isVideo = mediaUrl.includes('.mp4') || mediaUrl.includes('video') || (data.result && data.result.type === 'video');

                    const tempDir = path.join(process.cwd(), 'temp');
                    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

                    const fileName = `pin_${Date.now()}.${isVideo ? 'mp4' : 'jpg'}`;
                    filePath = path.join(tempDir, fileName);

                    const writer = fs.createWriteStream(filePath);
                    const mediaRes = await axios({
                        url: mediaUrl,
                        method: 'GET',
                        responseType: 'stream',
                        maxRedirects: 5,
                        timeout: 20000,
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36',
                            'Referer': 'https://www.pinterest.com/'
                        }
                    });

                    mediaRes.data.pipe(writer);

                    await new Promise((resolve, reject) => {
                        writer.on('finish', resolve);
                        writer.on('error', reject);
                    });

                    const stats = fs.statSync(filePath);
                    if (stats.size < 10000) {
                        throw new Error("File is corrupted or too small.");
                    }

                    const fileHeader = Buffer.alloc(12);
                    const fd = fs.openSync(filePath, 'r');
                    fs.readSync(fd, fileHeader, 0, 12, 0);
                    fs.closeSync(fd);

                    if (!isVideo && !isValidImageBuffer(fileHeader)) {
                        throw new Error("Downloaded file is HTML error page instead of image.");
                    }

                    if (isSticker) {
                        await sendAsSticker({ sock, targetJid, quoted, sourcePath: filePath, isVideo, msg });
                    } else {
                        const captionText = SUCCESS_FOOTER;
                        if (isVideo) {
                            await sock.sendMessage(targetJid, {
                                video: { url: filePath },
                                mimetype: 'video/mp4',
                                caption: captionText
                            }, { quoted });
                        } else {
                            await sock.sendMessage(targetJid, {
                                image: { url: filePath },
                                mimetype: 'image/jpeg',
                                caption: captionText
                            }, { quoted });
                        }
                    }

                    success = true;
                    break;
                } catch (e) {
                    continue;
                } finally {
                    if (filePath && fs.existsSync(filePath)) {
                        try { fs.unlinkSync(filePath); } catch (e) {}
                    }
                }
            }

            if (!success) throw new Error("Could not download media from any server.");
            await sock.sendMessage(targetJid, { react: { text: "✅", key: msg.key } }).catch(() => {});

        } catch (err) {
            console.error("Pinterest DL Error:", err.message);
            await sock.sendMessage(targetJid, {
                text: line('(╥﹏╥) Couldn\'t download that... the link might be dead. Try again?')
            }, { quoted });
            await sock.sendMessage(targetJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

    } else {
        try {
            let searchQuery = input;
            let amount = isSticker ? 1 : 3;
            const amountMatch = input.match(/^(.*\S)\s+(\d{1,2})$/);
            if (amountMatch) {
                const parsedAmount = parseInt(amountMatch[2], 10);
                searchQuery = amountMatch[1].trim();
                amount = isSticker
                    ? Math.min(Math.max(parsedAmount, 1), MAX_STICKER_AMOUNT)
                    : Math.min(Math.max(parsedAmount, 1), 15);
            }

            const searchApis = [
                `https://api.siputzx.my.id/api/s/pinterest?query=${encodeURIComponent(searchQuery)}`,
                `https://api.vreden.web.id/api/pinterest?query=${encodeURIComponent(searchQuery)}`,
                `https://api.ryzendesu.vip/api/search/pinterest?query=${encodeURIComponent(searchQuery)}`,
                `https://widipe.com/pinterest?text=${encodeURIComponent(searchQuery)}`
            ];

            let results = [];

            for (const searchUrl of searchApis) {
                try {
                    const res = await axios.get(searchUrl, {
                        timeout: 10000,
                        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36' }
                    });
                    const data = res.data;

                    let rawList = [];
                    if (Array.isArray(data)) rawList = data;
                    else if (Array.isArray(data.result)) rawList = data.result;
                    else if (Array.isArray(data.data)) rawList = data.data;
                    else if (Array.isArray(data.results)) rawList = data.results;
                    else if (Array.isArray(data.images)) rawList = data.images;
                    else if (data.result && Array.isArray(data.result.images)) rawList = data.result.images;
                    else if (data.result && Array.isArray(data.result.data)) rawList = data.result.data;

                    if (rawList && rawList.length > 0) {
                        results = rawList;
                        break;
                    }
                } catch (e) {
                    continue;
                }
            }

            if (!results || results.length === 0) {
                throw new Error("No pins found across all search endpoints.");
            }

            results = shuffleArray(results).slice(0, Math.min(results.length, amount * 4, 40));

            await sock.sendMessage(targetJid, {
                text: line(`🔍 Searching for "${searchQuery}"~ hang tight!`)
            }, { quoted });

            let sentCount = 0;
            const captionText = SUCCESS_FOOTER;

            for (const item of results) {
                if (sentCount >= amount) break;

                const isPinPage = (v) => typeof v === 'string' && /pinterest\.com\/pin\//i.test(v);
                const looksLikeImage = (v) => typeof v === 'string' && v.startsWith('http') && !isPinPage(v) &&
                    (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(v) || v.includes('pinimg.com'));

                let imgUrl = null;
                if (typeof item === 'string') {
                    imgUrl = item;
                } else {
                    const candidates = [
                        item.image, item.image_url, item.imageUrl, item.thumbnail,
                        item.media, item.media_url, item.direct_link, item.direct_url, item.img,
                        Array.isArray(item.images) ? item.images[0] : null,
                        item.images && typeof item.images === 'object' ? Object.values(item.images).find(v => typeof v === 'string') : null
                    ];
                    imgUrl = candidates.find(v => looksLikeImage(v));

                    if (!imgUrl) {
                        imgUrl = Object.values(item).find(v => looksLikeImage(v));
                    }
                }

                if (imgUrl && typeof imgUrl === 'string' && imgUrl.startsWith('http')) {
                    try {
                        const imgRes = await axios.get(imgUrl, {
                            responseType: 'arraybuffer',
                            timeout: 10000,
                            headers: {
                                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36',
                                'Referer': 'https://www.pinterest.com/'
                            }
                        });

                        const buffer = Buffer.from(imgRes.data);
                        const contentType = imgRes.headers['content-type'] || '';

                        if (contentType.includes('text') || contentType.includes('json') || !isValidImageBuffer(buffer)) {
                            continue;
                        }

                        if (isSticker) {
                            const tempDir = path.join(process.cwd(), 'temp');
                            if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
                            const tempInput = path.join(tempDir, `ps_in_${Date.now()}_${sentCount}.jpg`);

                            try {
                                fs.writeFileSync(tempInput, buffer);
                                await sendAsSticker({ sock, targetJid, quoted, sourcePath: tempInput, isVideo: false, msg });
                            } finally {
                                cleanup(tempInput);
                            }
                        } else {
                            await sock.sendMessage(targetJid, {
                                image: buffer,
                                mimetype: 'image/jpeg',
                                caption: captionText
                            });
                        }
                        sentCount++;

                    } catch (e) {
                        continue;
                    }
                }
            }

            if (sentCount === 0) throw new Error("All image links returned invalid or corrupted image data.");
            if (!isSticker) {
                await sock.sendMessage(targetJid, {
                    text: line(`✅ Sent ${sentCount} image${sentCount > 1 ? 's' : ''} for you~`)
                });
            }
            await sock.sendMessage(targetJid, { react: { text: "✅", key: msg.key } }).catch(() => {});

        } catch (err) {
            console.error("Pinterest Search Error:", err.message);
            await sock.sendMessage(targetJid, {
                text: line('(╥﹏╥) Couldn\'t find anything for that, senpai. Try different words?')
            }, { quoted });
            await sock.sendMessage(targetJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }
    }
};

module.exports = {
    name: 'pinterest',
    aliases: ['pin', 'pindl', 'pinsearch', 'ps'],
    command: ['pinterest', 'pin', 'pindl', 'pinsearch', 'ps'],
    category: 'downloader',
    description: 'Downloads or searches Pinterest media — .ps sends results straight as stickers.',
    tool: {
        natural: true, fast: true, needs: 'text',
        usage: 'pinterest <search words or pin link>',
        does: 'finds Pinterest pictures and sends them as stickers',
        keywords: ['pic', 'pics', 'picture', 'pictures']
    },
    enabled: true,

    exec: runPinterest,
    execute: runPinterest
};
