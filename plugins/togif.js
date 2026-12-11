const { line, FOOTER } = require('../utils/ui');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec } = require('child_process');
const { isAnimatedWebp, animatedWebpToMp4 } = require('../utils/animSticker');


const FFMPEG_TIMEOUT_MS = 20000;
const FFMPEG_MAX_BUFFER = 1024 * 1024;


function cleanup(...files) {
    files.forEach(file => {
        if (file && fs.existsSync(file)) {
            try { fs.unlinkSync(file); } catch (e) {}
        }
    });
}

function runFfmpeg(cmd) {
    return new Promise((resolve, reject) => {
        exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, (err, stdout, stderr) => {
            if (err) {
                const reason = err.killed
                    ? 'ffmpeg was killed (timeout or output limit exceeded)'
                    : (stderr || err.message);
                return reject(new Error(reason));
            }
            resolve();
        });
    });
}

const runToGif = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';
    const quotedType = msg?.quoted?.type;
    const isImage = quotedType === 'imageMessage';
    const isVideo = quotedType === 'videoMessage';
    const isSticker = quotedType === 'stickerMessage';

    if (!msg?.quoted?.isMedia || (!isImage && !isVideo && !isSticker)) {
        return await msg.reply(line(`(￢_￢) Reply to an image, video or sticker (animated ones too) with ${prefixStr}togif to convert it into a GIF.`));
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-togif-'));
    const tempOutput = path.join(dir, 'out.mp4');

    try {
        const stream = await downloadContentFromMessage(
            msg.quoted.message[quotedType],
            isImage ? 'image' : isSticker ? 'sticker' : 'video'
        );

        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }

        if (isSticker && isAnimatedWebp(buffer)) {
            await animatedWebpToMp4(buffer, tempOutput, dir);
        } else if (isImage || isSticker) {
            // still image / static sticker -> short looping clip
            const tempInput = path.join(dir, isSticker ? 'in.webp' : 'in.jpg');
            fs.writeFileSync(tempInput, buffer);
            await runFfmpeg(`ffmpeg -loop 1 -i "${tempInput}" -t 1.5 -vf "scale=512:-2:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p" -movflags +faststart -y "${tempOutput}"`);
        } else {
            const tempInput = path.join(dir, 'in.mp4');
            fs.writeFileSync(tempInput, buffer);
            await runFfmpeg(`ffmpeg -i "${tempInput}" -vf "scale=512:-2:force_original_aspect_ratio=decrease,format=yuv420p" -movflags +faststart -an -y "${tempOutput}"`);
        }

        const gifBuffer = fs.readFileSync(tempOutput);
        await msg.reply({ video: gifBuffer, gifPlayback: true, caption: FOOTER });

        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (error) {
        console.error('togif Plugin Error:', error.message);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await msg.reply(line('(╥﹏╥) Couldn\'t convert that. Try again.'));
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
};

module.exports = {
    name: 'togif',
    aliases: ['gif'],
    command: ['togif', 'gif'],
    category: 'converter',
    description: 'Converts an image, video or (animated) sticker into a playable WhatsApp GIF.',
    tool: {
        natural: true, needs: 'reply',
        usage: 'togif',
        does: 'turns the animated sticker or video they replied to into a GIF',
        keywords: ['to gif', 'to a gif', 'into a gif', 'as a gif', 'make a gif']
    },
    enabled: true,

    exec: async (ctx) => runToGif(ctx),
    execute: async (ctx) => runToGif(ctx)
};
