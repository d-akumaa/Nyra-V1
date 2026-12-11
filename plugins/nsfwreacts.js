const { line, FOOTER } = require('../utils/ui');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const crypto = require('crypto');
const WebP = require('node-webpmux');


const PURR_BASE = 'https://api.purrbot.site/v2';
const FFMPEG_TIMEOUT_MS = 20000;
const FFMPEG_MAX_BUFFER = 1024 * 1024;

// Map user commands (without underscores) to PurrBot API categories
const CATEGORY_MAP = {
    anal: 'anal',
    blowjob: 'blowjob',
    cum: 'cum',
    fuck: 'fuck',
    pussylick: 'pussylick',
    solo: 'solo',
    solomale: 'solo_male',
    tsfff: 'threesome_fff',
    tsffm: 'threesome_ffm',
    tsmmf: 'threesome_mmf',
    yaoi: 'yaoi',
    yuri: 'yuri'
};

const NSFW_CATEGORIES = Object.keys(CATEGORY_MAP);

// Dynamically generate direct aliases and sticker counterparts (-s)
const ALL_ALIASES = NSFW_CATEGORIES
    .flatMap(cat => [cat, `${cat}-s`])
    .concat(['nsfwlist', 'nsfws']);

// Persisted via groupStore (same store .enable nsfw / .disable nsfw write
// to) instead of an in-memory Map — previously this reset to OFF on every
// restart, independently of the actual persisted setting.
const groupStore = require('../services/groupStore');


async function fetchPurrNsfwUrl(apiCategory) {
    const res = await axios.get(`${PURR_BASE}/img/nsfw/${apiCategory}/gif`, { timeout: 12000 });
    const link = res.data?.link;
    if (!link || res.data?.error) throw new Error(res.data?.message || 'purrbot returned no link');
    return link;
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
            'emojis': ['🔞']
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

function convertGifToWebpSticker(tempInput, tempOutput, isLow) {
    return new Promise((resolve, reject) => {
        const scaleSize = isLow ? '384' : '512';
        const fps = isLow ? '10' : '12';
        const duration = isLow ? '5' : '7';

        const vf = `scale=${scaleSize}:${scaleSize}:force_original_aspect_ratio=decrease,format=rgba,pad=${scaleSize}:${scaleSize}:(ow-iw)/2:(oh-ih)/2:color=#00000000,fps=${fps}`;
        const compression = isLow
            ? '-c:v libwebp -lossless 0 -q:v 25 -preset icon'
            : '-c:v libwebp -lossless 0 -q:v 55 -preset default';

        const cmd = `ffmpeg -i "${tempInput}" -t ${duration} -vf "${vf}" -loop 0 -an -vsync 0 ${compression} -y "${tempOutput}"`;

        exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, (err, stdout, stderr) => {
            if (err) return reject(new Error(stderr || err.message));
            resolve();
        });
    });
}

function convertGifToMp4(tempInput, tempOutput) {
    return new Promise((resolve, reject) => {
        const cmd = `ffmpeg -i "${tempInput}" -movflags faststart -pix_fmt yuv420p -vf "scale=trunc(iw/2)*2:trunc(ih/2)*2" -an -y "${tempOutput}"`;

        exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, (err, stdout, stderr) => {
            if (err) return reject(new Error(stderr || err.message));
            resolve();
        });
    });
}

function buildCategoryList(isEnabled) {
    return line(
        `🔒 *NSFW CATEGORIES*\n` +
        `*Status:* ${isEnabled ? '🟢 ENABLED' : '🔴 DISABLED'}\n\n` +
        NSFW_CATEGORIES.map(c => `• .${c}`).join('\n') +
        `\n\n*Usage:* Use a category directly, e.g. \`.cum\`\n` +
        `Sticker variant: \`.cum-s\``
    );
}

const runNsfw = async ({ sock, msg, remoteJid, commandName, command, args, isOwner, userRole }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const isGroup = chatJid.endsWith('@g.us');
    const typed = (commandName || command || '').toLowerCase();
    const isBotStaff = isOwner || ['MOD', 'SUPER_MOD', 'OWNER'].includes(userRole);
    
    // Fetch group toggle status (Default: false/disabled)
    const isChatEnabled = isGroup ? groupStore.getNsfw(chatJid) : true;

    // Admin/Staff Enable & Disable Toggles
    if (typed === 'nsfwreacts') {
        const subCommand = (args[0] || '').toLowerCase();

        if (subCommand === 'enable' || subCommand === 'on') {
            if (!isBotStaff) {
                return await msg.reply(line('❌ Only Bot Moderators and above can enable NSFW in groups.'));
            }
            groupStore.setNsfw(chatJid, true);
            return await msg.reply(line('🟢 NSFW commands have been **ENABLED** for this chat.'));
        }

        if (subCommand === 'disable' || subCommand === 'off') {
            if (!isBotStaff) {
                return await msg.reply(line('❌ Only Bot Moderators and above can disable NSFW in groups.'));
            }
            groupStore.setNsfw(chatJid, false);
            return await msg.reply(line('🔴 NSFW commands have been **DISABLED** for this chat.'));
        }

        return await msg.reply(buildCategoryList(isChatEnabled));
    }

    if (typed === 'nsfwlist' || typed === 'nsfws') {
        return await msg.reply(buildCategoryList(isChatEnabled));
    }

    // Check if NSFW is disabled in this group
    if (isGroup && !isChatEnabled) {
        return await msg.reply(line('🔒 NSFW commands are **DISABLED**, you perv. Go touch some grass and come back later.'));
    }

    const stickerMode = typed.endsWith('-s');
    const category = stickerMode ? typed.slice(0, -2) : typed;

    if (!CATEGORY_MAP[category]) {
        return await msg.reply(line(`⚠️ Unknown category "${category}".\nRun .nsfwreacts to see valid ones.`));
    }

    if (msg?.key?.id && sock?.sendMessage) {
        await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    const timestamp = Date.now();
    const tempInput = path.join(__dirname, `../temp_nsfw_${timestamp}.gif`);
    const tempOutput = path.join(__dirname, `../temp_nsfw_${timestamp}.${stickerMode ? 'webp' : 'mp4'}`);

    try {
        const apiCategory = CATEGORY_MAP[category];
        const gifUrl = await fetchPurrNsfwUrl(apiCategory);
        const buffer = await downloadBuffer(gifUrl);
        fs.writeFileSync(tempInput, buffer);

        if (stickerMode) {
            const { PACKNAME: packname, authorFor } = require('../utils/stickerMeta');
        const author = authorFor(msg);

            await convertGifToWebpSticker(tempInput, tempOutput, false);
            let rawBuffer = fs.readFileSync(tempOutput);
            let finalBuffer = await addMetadata(rawBuffer, packname, author);

            if (finalBuffer.length > 1000000) {
                cleanup(tempOutput);
                await convertGifToWebpSticker(tempInput, tempOutput, true);
                rawBuffer = fs.readFileSync(tempOutput);
                finalBuffer = await addMetadata(rawBuffer, packname, author);
            }

            await msg.reply({ sticker: finalBuffer });
        } else {
            await convertGifToMp4(tempInput, tempOutput);
            const videoBuffer = fs.readFileSync(tempOutput);

            await msg.reply({
                video: videoBuffer,
                gifPlayback: true,
                mimetype: 'video/mp4',
                caption: FOOTER
            });
        }

        if (msg?.key?.id && sock?.sendMessage) {
            await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error(`NSFW (${category}) error:`, err.message || err);
        if (msg?.key?.id && sock?.sendMessage) {
            await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await msg.reply(line("❌ Couldn't fetch that right now. Try again in a moment."));
    } finally {
        cleanup(tempInput, tempOutput);
    }
};

module.exports = {
    name: 'nsfwreacts',
    aliases: ALL_ALIASES,
    category: 'anime',
    description: 'NSFW anime reaction gifs/stickers via Purrbot. Direct commands supported (e.g. .cum, .cum-s). Toggleable per GC via .nsfwreacts enable/disable or .enable nsfw / .disable nsfw — same shared switch either way.',
    cooldown: 5,
    enabled: true,

    exec: async (ctx) => runNsfw(ctx),
    execute: async (ctx) => runNsfw(ctx)
};
