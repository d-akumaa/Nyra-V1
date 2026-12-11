const { line } = require('../utils/ui');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const crypto = require('crypto');
const WebP = require('node-webpmux');


const { PACKNAME: DEFAULT_PACKNAME, authorFor } = require('../utils/stickerMeta');
const http = require('../utils/http');
const stickerPack = require('../utils/stickerPack');
const FFMPEG_TIMEOUT_MS = 20000;
const FFMPEG_MAX_BUFFER = 1024 * 1024;


const MAX_TAKEN_STICKERS = 60;   // same cap as .sp packs
const MIN_PACK = 3;               // WhatsApp's smallest sticker pack; fewer are sent loose

async function stampSticker(webp, { packname, author, emoji, packId }) {
    try {
        const img = new WebP.Image();
        await img.load(webp);
        img.exif = stickerPack.buildStickerExif({ packname, author, emoji, packId });
        return await img.save(null);
    } catch (e) {
        console.error('[take] could not re-stamp a pack sticker, keeping the original:', e.message);
        return webp;
    }
}

// Reply to a native sticker pack: download it, re-stamp every sticker, send it back as a new pack.
async function takePack({ sock, msg, chatJid, quoteOption, pack, packname, author }) {
    const react = (text) => (msg?.key?.id ? sock.sendMessage(chatJid, { react: { text, key: msg.key } }).catch(() => {}) : null);
    const tmpFiles = [];
    let SP = null;
    try {
        SP = require('./sp')._internals;
    } catch (e) {
        console.error('[take] pack sender (sp.js) failed to load:', e.message);
    }
    try {
        if (!SP || !SP.sendNativePack) throw new Error('the pack sender is not available');
        await react('⏳');

        const zip = await stickerPack.downloadPackZip(pack, http);
        const { stickers: found, tray } = stickerPack.extractStickers(stickerPack.readZip(zip), pack);
        if (!found.length) throw new Error('there were no stickers in that pack');

        const stickers = found.slice(0, MAX_TAKEN_STICKERS);
        const packId = crypto.randomBytes(32).toString('hex');
        for (const s of stickers) s.webp = await stampSticker(s.webp, { packname, author, emoji: s.emoji, packId });

        if (stickers.length < MIN_PACK) {
            for (const s of stickers) await sock.sendMessage(chatJid, { sticker: s.webp }, quoteOption);
        } else {
            // preview collage + cover come from static stickers (ffmpeg cannot decode animated WebP)
            fs.mkdirSync(SP.TEMP_DIR, { recursive: true });
            const statics = [...stickers.filter((s) => !s.animated), ...stickers.filter((s) => s.animated)].slice(0, 4);
            const srcs = statics.map((s, i) => {
                const f = path.join(SP.TEMP_DIR, `take_${Date.now()}_${i}.webp`);
                fs.writeFileSync(f, s.webp);
                tmpFiles.push(f);
                return f;
            });
            let coverWebp = tray || stickers[0].webp;
            if (!tray) { try { coverWebp = await SP.makeCover(srcs[0], statics[0].webp); } catch (e) { /* keep the first sticker */ } }
            let thumbJpeg = null;
            try { thumbJpeg = await SP.makeThumb(srcs); } catch (e) { /* send without a preview */ }

            await SP.sendNativePack({
                sock, chat: chatJid,
                quoted: msg?.key && msg?.message ? { key: msg.key, message: msg.message } : undefined,
                name: packname,
                description: `Taken by ${author}`,
                stickers, coverWebp, thumbJpeg, publisher: author
            });
        }

        await react('✅');
        if (found.length > MAX_TAKEN_STICKERS) {
            await sock.sendMessage(chatJid, { text: line(`(´･ω･\`) That pack has ${found.length} stickers, I took the first ${MAX_TAKEN_STICKERS}.`) }, quoteOption);
        }
    } catch (err) {
        console.error('[take] pack failed:', err);
        await react('❌');
        await sock.sendMessage(chatJid, {
            text: line(`(╥﹏╥) Couldn't take that pack: ${String(err.message || err).slice(0, 140)}`)
        }, quoteOption);
    } finally {
        for (const f of tmpFiles) { try { fs.unlinkSync(f); } catch (e) { /* already gone */ } }
    }
}

const runTake = async ({ sock, msg, args, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const quoteOption = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const prefixStr = PREFIX || prefix || '.';
    // ".take My Pack | My Name": pack name before the bar, author after it (both optional)
    const { packname: customPackName, author: customAuthor } = stickerPack.parseTakeArgs(args.join(' '));

    try {
        const quoted = msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage ||
                       msg?.quoted?.message ||
                       msg?.quoted;

        const quotedPack = quoted?.stickerPackMessage || msg?.message?.stickerPackMessage;
        if (quotedPack) {
            return await takePack({
                sock, msg, chatJid, quoteOption, pack: quotedPack,
                packname: customPackName || DEFAULT_PACKNAME,
                author: customAuthor || authorFor(msg)
            });
        }

        const isQuotedSticker = quoted?.stickerMessage;
        const isQuotedImage = quoted?.imageMessage;
        const isQuotedVideo = quoted?.videoMessage;

        const isSticker = !!msg?.message?.stickerMessage;
        const isImage = !!msg?.message?.imageMessage;
        const isVideo = !!msg?.message?.videoMessage;

        if (!isSticker && !isImage && !isVideo && !isQuotedSticker && !isQuotedImage && !isQuotedVideo) {
            return await sock.sendMessage(chatJid, {
                text: line(
                    `(￢_￢) Reply to a sticker, sticker pack, image, or video to take it!\n` +
                    `Usage:\n` +
                    `• ${prefixStr}take (author = your WhatsApp name, pack = ${DEFAULT_PACKNAME})\n` +
                    `• ${prefixStr}take <pack name> (author = your WhatsApp name)\n` +
                    `• ${prefixStr}take <pack name> | <author> (set both)\n` +
                    `Reply to a whole sticker pack to take all of it.`
                )
            }, quoteOption);
        }

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
        }

        const finalPackName = customPackName || DEFAULT_PACKNAME;
        const finalAuthor = customAuthor || authorFor(msg);

        let mediaMsg = (isSticker || isImage || isVideo) ? msg.message : quoted;
        let type = (isSticker || isQuotedSticker) ? 'stickerMessage' : (isImage || isQuotedImage) ? 'imageMessage' : 'videoMessage';

        let stream = await downloadContentFromMessage(
            mediaMsg[type],
            type === 'stickerMessage' ? 'sticker' : type === 'imageMessage' ? 'image' : 'video'
        );

        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }

        const timestamp = Date.now();
        const tempInput = path.join(__dirname, `../temp_take_${timestamp}.webp`);
        const tempOutput = path.join(__dirname, `../temp_take_out_${timestamp}.webp`);

        fs.writeFileSync(tempInput, buffer);

        if (type === 'stickerMessage') {
            const finalBuffer = await addMetadata(buffer, finalPackName, finalAuthor);
            await sock.sendMessage(chatJid, { sticker: finalBuffer }, quoteOption);
            if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
            cleanup(tempInput, tempOutput);
        } else {
            const ext = type === 'imageMessage' ? 'jpg' : 'mp4';
            const realInput = path.join(__dirname, `../temp_take_${timestamp}.${ext}`);
            fs.writeFileSync(realInput, buffer);
            fs.unlinkSync(tempInput);

            const cmd = `ffmpeg -i "${realInput}" -vf "scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000" -c:v libwebp -lossless 1 -y "${tempOutput}"`;

            exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, async (err, stdout, stderr) => {
                cleanup(realInput, tempOutput);
                if (err) {
                    if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
                    return await sock.sendMessage(chatJid, { text: line('(╥﹏╥) Couldn\'t take/convert that media.') }, quoteOption);
                }

                const finalBuffer = await addMetadata(fs.readFileSync(tempOutput), finalPackName, finalAuthor);
                await sock.sendMessage(chatJid, { sticker: finalBuffer }, quoteOption);
                if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
            });
        }

    } catch (error) {
        console.error('Take Plugin Error:', error);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(chatJid, {
            text: line('(╥﹏╥) Something went wrong taking that sticker.')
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
    name: 'take',
    aliases: ['steal'],
    category: 'converter',
    description: 'Re-tags a sticker, image, video or a whole sticker pack. .take <pack name> | <author> (author defaults to your WhatsApp name).',
    enabled: true,

    exec: async (ctx) => runTake(ctx),
    execute: async (ctx) => runTake(ctx)
};
