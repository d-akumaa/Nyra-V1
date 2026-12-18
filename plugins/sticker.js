const { line } = require('../utils/ui');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { promisify } = require('util');
const crypto = require('crypto');
const os = require('os');
const { isAnimatedWebp, extractFrames } = require('../utils/animSticker');
const { parseCropDir } = require('../utils/cropDir');
const { detectContentBox, trimFilter, cropChain } = require('../utils/stickerTrim');
const WebP = require('node-webpmux');


const FFMPEG_TIMEOUT_MS = 20000;
const FFMPEG_MAX_BUFFER = 1024 * 1024;

// Pack name is Nyra. Author is the sender's WhatsApp name; if they have none it falls back to 𝚴𝚾𝚸𝚨:零.
// Both come from utils/stickerMeta.js, like every other sticker plugin (it also treats the
// placeholder name 'User' as "no name").
const { PACKNAME: DEFAULT_PACKNAME, authorFor } = require('../utils/stickerMeta');

const ALIAS_FLAGS = {
    s: {}, sticker: {},
    sc: { crop: true },
    sl: { low: true },
    slc: { low: true, crop: true },
    scl: { low: true, crop: true }
};


// ---------------------------------------------------------------------------
// AUTO MODE: ".s auto" turns every image you send into a sticker until ".s auto finish".
// ".spm auto <packname>" does the same but collects them into a sticker pack (see spm.js).
// ---------------------------------------------------------------------------
const execP = promisify(exec);
const AUTO_IDLE_MS = 15 * 60 * 1000;   // auto mode switches itself off after 15 min without an image
const AUTO_SEND_GAP_MS = 300;          // small pause between stickers so a big batch doesn't get flagged as spam
const autoSessions = new Map();        // `${chat}|${senderDigits}` -> { sock, chat, count, at, timer }
let autoQueue = Promise.resolve();     // one conversion at a time, in the order the images arrived

const digitsOf = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const autoKey = (chat, sender) => `${chat}|${digitsOf(sender)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enqueueAuto = (fn) => {
    autoQueue = autoQueue.then(fn).catch((e) => console.error('[AUTO STICKER]', e && e.message ? e.message : e));
    return autoQueue;
};

// Pack name / author for a sticker made for this message (same rules as a normal .s)
const namesFor = (msg, sender) => {
    const settings = global.userStickerSettings;
    const userConfig = settings && settings.get(sender);
    return {
        packname: userConfig?.packname || DEFAULT_PACKNAME,
        author: userConfig?.author || authorFor(msg)
    };
};

/**
 * Image buffer -> static 512x512 webp (no metadata). Promise based so auto mode can queue it.
 * With `qualities` (e.g. [80, 60, 40]) it makes a lossy webp and steps down until it fits in `maxBytes`.
 */
async function imageToWebp(buffer, { qualities, maxBytes } = {}) {
    const id = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const input = path.join(__dirname, `../temp_auto_${id}.jpg`);
    const output = path.join(__dirname, `../temp_auto_${id}_out.webp`);
    const vf = 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000';
    try {
        fs.writeFileSync(input, buffer);
        const steps = qualities && qualities.length ? qualities : [null];
        let out = null;
        for (const q of steps) {
            const compression = q === null ? '-c:v libwebp -lossless 1' : `-c:v libwebp -lossless 0 -q:v ${q}`;
            await execP(`ffmpeg -i "${input}" -vf "${vf}" ${compression} -y "${output}"`, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER });
            out = fs.readFileSync(output);
            if (!maxBytes || out.length <= maxBytes) break;
        }
        return out;
    } finally {
        cleanup(input, output);
    }
}

async function downloadImage(imageMessage) {
    const stream = await downloadContentFromMessage(imageMessage, 'image');
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
}

function touchAuto(key, a) {
    a.at = Date.now();
    if (a.timer) clearTimeout(a.timer);
    a.timer = setTimeout(() => {
        if (autoSessions.get(key) !== a) return;
        autoSessions.delete(key);
        a.sock.sendMessage(a.chat, {
            text: line(`(・_・;) Auto sticker switched itself off after 15 minutes without an image. ${a.count} converted.`)
        }).catch(() => {});
    }, AUTO_IDLE_MS);
    if (a.timer.unref) a.timer.unref();
}

/**
 * Called from handlers/message.js for every image message, before the prefix check.
 * Returns true when the image belongs to an active auto session (so the handler stops there).
 * The work itself is queued, so this returns straight away and never blocks other messages.
 */
function autoHandle(sock, msg, prefix) {
    const imageMessage = msg?.message?.imageMessage;
    if (!imageMessage) return false;

    const chat = msg.from || msg.key?.remoteJid;
    const key = autoKey(chat, msg.sender);
    const a = autoSessions.get(key);

    let spm = null;
    try { spm = require('./spm'); } catch (_) {}
    const packSession = spm && spm.getAutoSession ? spm.getAutoSession(chat, msg.sender) : null;
    if (!a && !packSession) return false;

    // An image captioned with a command (.s, .sc, .sl ...) goes through the normal command pipeline.
    const caption = String(msg.body || imageMessage.caption || '').trim();
    if (prefix && caption.startsWith(prefix)) return false;

    // When the bot runs on your own number, its own downloader results come back as "your" images.
    // They all end with the bot footer, so leave those alone.
    const fromMe = msg.fromMe || msg.key?.fromMe;
    if (fromMe && caption) {
        try {
            const { FOOTER } = require('../utils/ui');
            if (FOOTER && caption.includes(FOOTER.replace(/^>\s*/, ''))) return false;
        } catch (_) {}
    }

    // A running ".spm auto" pack takes priority: the sticker goes into the pack instead of the chat.
    if (packSession) {
        enqueueAuto(() => spm.autoAdd(sock, msg));
        return true;
    }

    touchAuto(key, a);
    enqueueAuto(async () => {
        try {
            const raw = await downloadImage(imageMessage);
            const webp = await imageToWebp(raw);
            const { packname, author } = namesFor(msg, msg.sender);
            const finalBuffer = await addMetadata(webp, packname, author);
            await sock.sendMessage(chat, { sticker: finalBuffer });
            a.count++;
            touchAuto(key, a);
            await sleep(AUTO_SEND_GAP_MS);
        } catch (e) {
            console.error('[AUTO STICKER] failed:', e && e.message ? e.message : e);
            await sock.sendMessage(chat, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
    });
    return true;
}

/** ".s auto", ".s auto finish", ".s auto status". Returns true when it handled the command. */
async function handleAutoCommand({ sock, msg, chatJid, argsList, prefixStr, quoteOption }) {
    if (argsList[0] !== 'auto') return false;
    const sub = argsList[1] || '';
    const key = autoKey(chatJid, msg?.sender || msg?.key?.participant || chatJid);
    const existing = autoSessions.get(key);
    const say = (text) => sock.sendMessage(chatJid, { text: line(text) }, quoteOption);

    if (['finish', 'stop', 'off', 'done', 'end'].includes(sub)) {
        if (!existing) { await say(`(・_・;) Auto sticker isn't on. Start it with ${prefixStr}s auto`); return true; }
        if (existing.timer) clearTimeout(existing.timer);
        autoSessions.delete(key);
        await say(`(＾▽＾) Auto sticker is off. ${existing.count} image(s) turned into stickers.`);
        return true;
    }

    if (sub === 'status') {
        if (!existing) { await say(`(￢_￢) Auto sticker is off.\n${prefixStr}s auto  — every image you send becomes a sticker`); return true; }
        const left = Math.max(0, existing.at + AUTO_IDLE_MS - Date.now());
        await say(`(＾▽＾) Auto sticker is on. ${existing.count} converted so far.\nSwitches off by itself in ${Math.ceil(left / 60000)} min without an image.\n${prefixStr}s auto finish  — turn it off`);
        return true;
    }

    if (existing) {
        touchAuto(key, existing);
        await say(`(＾▽＾) Auto sticker is already on (${existing.count} converted). Send ${prefixStr}s auto finish when you're done.`);
        return true;
    }

    const a = { sock, chat: chatJid, count: 0, at: Date.now(), timer: null };
    autoSessions.set(key, a);
    touchAuto(key, a);
    await say(
        `(＾▽＾) Auto sticker is on.\n` +
        `Every image you send in this chat becomes a sticker (images captioned with a command are left to that command).\n` +
        `${prefixStr}s auto finish  — turn it off\n` +
        `${prefixStr}s auto status  — see the count\n` +
        `Switches off by itself after 15 minutes without an image.`
    );
    return true;
}


const runSticker = async ({ sock, msg, remoteJid, param, PREFIX, prefix, args, commandName, command }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    const sender = msg?.key?.participant || msg?.participant || chatJid;
    if (!chatJid) return;

    const quoteOption = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const prefixStr = PREFIX || prefix || '.';
    const paramStr = param || (Array.isArray(args) ? args.join(' ') : '');

    try {
        // ".s auto" / ".s auto finish" / ".s auto status"
        if (await handleAutoCommand({ sock, msg, chatJid, argsList: paramStr.toLowerCase().trim().split(/\s+/).filter(Boolean), prefixStr, quoteOption })) return;

        const quoted = msg?.quoted?.message ||
                       msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage ||
                       msg?.quoted;

        const isQuotedImage = quoted?.imageMessage;
        const isQuotedVideo = quoted?.videoMessage;
        const isQuotedSticker = quoted?.stickerMessage;

        const isImage = !!msg?.message?.imageMessage;
        const isVideo = !!msg?.message?.videoMessage;

        if (!isImage && !isVideo && !isQuotedImage && !isQuotedVideo && !isQuotedSticker) {
            return await sock.sendMessage(chatJid, {
                text: line(
                    `(￢_￢) Send or reply to an image, video, or sticker (animated ones work too).\n` +
                    `${prefixStr}s / ${prefixStr}sticker — standard sticker\n` +
                    `${prefixStr}sc — square crop of the middle (or ${prefixStr}s crop). On a sticker it trims the blank edges first\n` +
                    `${prefixStr}sc up / down — keep the top / bottom part (left / right for wide pics)\n` +
                    `${prefixStr}sl — compressed, fixes oversized stickers (or ${prefixStr}s low)\n` +
                    `${prefixStr}slc — compressed + cropped (or ${prefixStr}s low crop)\n` +
                    `${prefixStr}s auto — every image you send becomes a sticker until ${prefixStr}s auto finish`
                )
            }, quoteOption);
        }

        const argsList = paramStr.toLowerCase().trim().split(/\s+/).filter(Boolean);
        const aliasFlags = ALIAS_FLAGS[(commandName || command || '').toLowerCase()] || {};
        const cropDir = parseCropDir(argsList);           // up / down / left / right
        const isCrop = aliasFlags.crop || argsList.includes('crop') || !!cropDir;
        const isLow = aliasFlags.low || argsList.includes('low');

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
        }

        let mediaMsg, type, downloadType;
        if (isImage || isVideo) {
            mediaMsg = msg.message;
            type = isImage ? 'imageMessage' : 'videoMessage';
            downloadType = isImage ? 'image' : 'video';
        } else if (isQuotedSticker) {
            mediaMsg = quoted;
            type = 'stickerMessage';
            downloadType = 'sticker';
        } else {
            mediaMsg = quoted;
            type = isQuotedImage ? 'imageMessage' : 'videoMessage';
            downloadType = isQuotedImage ? 'image' : 'video';
        }

        let stream = await downloadContentFromMessage(mediaMsg[type], downloadType);

        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }

        // Animated stickers can't be decoded by ffmpeg directly: split them into
        // transparent PNG frames first and feed those in as a normal video input.
        const animSticker = type === 'stickerMessage' && isAnimatedWebp(buffer);
        const isImageLike = !animSticker && (type === 'imageMessage' || type === 'stickerMessage');

        const ext = isImageLike ? (type === 'stickerMessage' ? 'webp' : 'jpg') : 'mp4';
        const timestamp = Date.now();
        let frameDir = null;
        let tempInput = path.join(__dirname, `../temp_${timestamp}.${ext}`);
        const tempOutput = path.join(__dirname, `../temp_${timestamp}_out.webp`); // never the same file as tempInput (static stickers are .webp too)
        let inputSpec;
        let inputArgs;                       // the same input as an argument list (used to look inside a sticker)
        let stickerSeconds = Infinity;

        if (animSticker) {
            frameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-sticker-'));
            const frames = await extractFrames(buffer, frameDir);
            stickerSeconds = frames.total;
            tempInput = null;
            inputSpec = `-f concat -safe 0 -i "${frames.list}"`;
            inputArgs = ['-f', 'concat', '-safe', '0', '-i', frames.list];
        } else {
            fs.writeFileSync(tempInput, buffer);
            inputSpec = `-i "${tempInput}"`;
            inputArgs = ['-i', tempInput];
        }
        const cleanupAll = () => {
            cleanup(tempInput, tempOutput);
            if (frameDir) { try { fs.rmSync(frameDir, { recursive: true, force: true }); } catch (_) {} }
        };

        const { packname, author } = namesFor(msg, sender);

        // Cropping an existing sticker: its 512x512 canvas is already square, so a plain crop would change nothing.
        // Trim the transparent padding first (looking at every frame of an animated one), then crop what is left.
        let trim = '';
        if (isCrop && type === 'stickerMessage') {
            trim = trimFilter(await detectContentBox(inputArgs));
        }

        const scaleSize = isLow ? '384' : '512';
        const fps = isLow ? '10' : '12';
        const duration = String(Math.max(0.5, Math.min(isLow ? 5 : 7, stickerSeconds)));

        if (isImageLike) {
            const vfImageFilter = isCrop
                ? cropChain({ trim, dir: cropDir, size: scaleSize })
                : `scale=${scaleSize}:${scaleSize}:force_original_aspect_ratio=decrease,format=rgba,pad=${scaleSize}:${scaleSize}:(ow-iw)/2:(oh-ih)/2:color=#00000000`;

            const imgCompression = isLow
                ? '-c:v libwebp -lossless 0 -q:v 40'
                : '-c:v libwebp -lossless 1';

            const cmd = `ffmpeg ${inputSpec} -vf "${vfImageFilter}" ${imgCompression} -y "${tempOutput}"`;

            exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, async (err, stdout, stderr) => {
                if (err) {
                    console.error('FFmpeg Error (Image):', stderr || err.message);
                    cleanupAll();
                    if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
                    return await sock.sendMessage(chatJid, {
                        text: line('(╥﹏╥) Couldn\'t make a sticker from that. Try again.')
                    }, quoteOption);
                }

                const finalBuffer = await addMetadata(fs.readFileSync(tempOutput), packname, author);
                await sock.sendMessage(chatJid, { sticker: finalBuffer }, quoteOption);
                if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
                cleanupAll();
            });

        } else {
            const vfVideoFilter = isCrop
                ? `${cropChain({ trim, dir: cropDir, size: scaleSize })},fps=${fps}`
                : `scale=${scaleSize}:${scaleSize}:force_original_aspect_ratio=decrease,format=rgba,pad=${scaleSize}:${scaleSize}:(ow-iw)/2:(oh-ih)/2:color=#00000000,fps=${fps}`;

            const vidCompression = isLow
                ? '-c:v libwebp -lossless 0 -q:v 25 -preset icon'
                : '-c:v libwebp -lossless 0 -q:v 55 -preset default';

            const cmd = `ffmpeg ${inputSpec} -t ${duration} -vf "${vfVideoFilter}" -loop 0 -an -vsync 0 ${vidCompression} -y "${tempOutput}"`;

            exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, async (err, stdout, stderr) => {
                if (err) {
                    console.error('FFmpeg Error (Video):', stderr || err.message);
                    cleanupAll();
                    if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
                    return await sock.sendMessage(chatJid, {
                        text: line('(╥﹏╥) Couldn\'t make a sticker from that. Try again.')
                    }, quoteOption);
                }

                const rawBuffer = fs.readFileSync(tempOutput);
                const finalBuffer = await addMetadata(rawBuffer, packname, author);

                if (finalBuffer.length > 1000000 && !isLow) {
                    cleanupAll();
                    if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
                    return await sock.sendMessage(chatJid, {
                        text: line(`(・_・;) That came out too large for a sticker. Try ${prefixStr}sl or ${prefixStr}slc.`)
                    }, quoteOption);
                }

                await sock.sendMessage(chatJid, { sticker: finalBuffer }, quoteOption);
                if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
                cleanupAll();
            });
        }

    } catch (error) {
        console.error('Sticker Plugin Error:', error);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(chatJid, {
            text: line('(╥﹏╥) Something went wrong making that sticker. Try again.')
        }, quoteOption);
    }
};

async function addMetadata(webpBuffer, packname, author) {
    try {
        const img = new WebP.Image();
        await img.load(webpBuffer);

        const json = {
            'sticker-pack-id': crypto.randomBytes(32).toString('hex'),
            'sticker-pack-name': packname,
            'sticker-pack-publisher': author,
            'emojis': ['👑']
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

function cleanup(...files) {
    files.forEach(file => {
        if (file && fs.existsSync(file)) {
            try { fs.unlinkSync(file); } catch (e) {}
        }
    });
}

module.exports = {
    name: 'sticker',
    aliases: ['s', 'sc', 'sl', 'slc', 'scl'],
    command: ['s', 'sticker', 'sc', 'sl', 'slc', 'scl'],
    category: 'converter',
    description: 'Converts an image, video, or sticker into a custom WhatsApp sticker, with crop and compression options. .s auto turns every image you send into a sticker until .s auto finish.',
    tool: {
        natural: true, fast: true, needs: 'media',
        usage: 'sticker',
        does: 'turns the image or video they replied to into a sticker',
        keywords: []
    },
    enabled: true,

    exec: async (ctx) => runSticker(ctx),
    execute: async (ctx) => runSticker(ctx),

    // used by handlers/message.js (auto mode) and plugins/spm.js (.spm auto)
    autoHandle,
    imageToWebp,
    addMetadata          // pack name + author stamp, used by plugins/xsticker.js
};
