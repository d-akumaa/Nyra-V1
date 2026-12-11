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

const runToVid = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';
    const quotedType = msg?.quoted?.type;
    const isVideo = quotedType === 'videoMessage';
    const isSticker = quotedType === 'stickerMessage';

    if (!msg?.quoted?.isMedia || (!isVideo && !isSticker)) {
        return await msg.reply(line(`(￢_￢) Reply to a GIF, video or animated sticker with ${prefixStr}tovid to convert it into a standard video.`));
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-tovid-'));
    const tempOutput = path.join(dir, 'out.mp4');

    try {
        const stream = await downloadContentFromMessage(
            msg.quoted.message[quotedType],
            isSticker ? 'sticker' : 'video'
        );
        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }

        if (isSticker && isAnimatedWebp(buffer)) {
            await animatedWebpToMp4(buffer, tempOutput, dir);
        } else if (isSticker) {
            const tempInput = path.join(dir, 'in.webp');
            fs.writeFileSync(tempInput, buffer);
            await runFfmpeg(`ffmpeg -loop 1 -i "${tempInput}" -t 3 -vf "scale=512:-2:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p" -movflags +faststart -y "${tempOutput}"`);
        } else {
            const tempInput = path.join(dir, 'in.mp4');
            fs.writeFileSync(tempInput, buffer);
            await runFfmpeg(`ffmpeg -i "${tempInput}" -vf "scale=512:-2:force_original_aspect_ratio=decrease,format=yuv420p" -movflags +faststart -an -y "${tempOutput}"`);
        }

        const mp4Buffer = fs.readFileSync(tempOutput);
        await msg.reply({ video: mp4Buffer, caption: FOOTER });

        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (error) {
        console.error('tovid Plugin Error:', error.message);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await msg.reply(line('(╥﹏╥) Couldn\'t convert that. Try again.'));
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
};

module.exports = {
    name: 'tovid',
    aliases: ['tovideo', 'mp4'],
    command: ['tovid', 'tovideo', 'mp4'],
    category: 'converter',
    description: 'Converts a GIF, video or animated sticker into a standard MP4 video.',
    tool: {
        natural: true, needs: 'reply',
        usage: 'tovid',
        does: 'turns the sticker or GIF they replied to into a video',
        keywords: ['to video', 'to a video', 'as a video', 'into a video', 'to mp4']
    },
    enabled: true,

    exec: async (ctx) => runToVid(ctx),
    execute: async (ctx) => runToVid(ctx)
};
