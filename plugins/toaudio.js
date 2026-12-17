const { line } = require('../utils/ui');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const audioSticker = require('../utils/audioSticker');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;
const FFMPEG_TIMEOUT_MS = 30000;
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

const runToAudio = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';

    const isVideo = !!msg?.message?.videoMessage;
    const isAudio = !!msg?.message?.audioMessage;
    const isQuotedVideo = msg?.quoted?.isMedia && msg?.quoted?.type === 'videoMessage';
    const isQuotedAudio = msg?.quoted?.isMedia && msg?.quoted?.type === 'audioMessage';

    const stickerSrc = msg?.message?.stickerMessage
        || (msg?.quoted?.type === 'stickerMessage' ? msg.quoted.message.stickerMessage : null);
    const stickerSound = stickerSrc ? audioSticker.audioFor(stickerSrc) : null;

    if (!isVideo && !isAudio && !isQuotedVideo && !isQuotedAudio && !stickerSound) {
        if (stickerSrc) return await msg.reply(line('(・_・;) That sticker has no sound in it, so there is nothing to extract.'));
        return await msg.reply(line(`(￢_￢) Send a video/audio with ${prefixStr}toaudio, or reply to one, to convert it into MP3.`));
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    let mediaContent, mediaKind;
    if (stickerSound && !isVideo && !isAudio && !isQuotedVideo && !isQuotedAudio) { mediaContent = stickerSound; mediaKind = 'audio'; }
    else if (isVideo) { mediaContent = msg.message.videoMessage; mediaKind = 'video'; }
    else if (isAudio) { mediaContent = msg.message.audioMessage; mediaKind = 'audio'; }
    else if (isQuotedVideo) { mediaContent = msg.quoted.message.videoMessage; mediaKind = 'video'; }
    else { mediaContent = msg.quoted.message.audioMessage; mediaKind = 'audio'; }

    const timestamp = Date.now();
    const tempDir = path.join(__dirname, '..');
    const inputExt = mediaKind === 'video' ? 'mp4' : 'ogg';
    const tempInput = path.join(tempDir, `temp_toaudio_in_${timestamp}.${inputExt}`);
    const tempOutput = path.join(tempDir, `temp_toaudio_out_${timestamp}.mp3`);

    try {
        let buffer = Buffer.from([]);
        if (mediaContent === stickerSound) {
            buffer = await audioSticker.downloadAudio(stickerSound);
        } else {
            const stream = await downloadContentFromMessage(mediaContent, mediaKind);
            for await (const chunk of stream) {
                buffer = Buffer.concat([buffer, chunk]);
            }
        }
        if (!buffer.length) throw new Error('Failed to download media buffer.');

        fs.writeFileSync(tempInput, buffer);

        const cmd = `ffmpeg -i "${tempInput}" -vn -acodec libmp3lame -q:a 2 -y "${tempOutput}"`;
        await runFfmpeg(cmd);

        const audioBuffer = fs.readFileSync(tempOutput);

        await msg.reply({
            audio: audioBuffer,
            mimetype: 'audio/mpeg',
            ptt: false,
            caption: SUCCESS_FOOTER
        });

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }
        cleanup(tempInput, tempOutput);

    } catch (error) {
        console.error('toaudio Plugin Error:', error.message || error);
        cleanup(tempInput, tempOutput);
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await msg.reply(line('(╥﹏╥) Failed to convert that to audio. Make sure ffmpeg is installed on the host.'));
    }
};

module.exports = {
    name: 'toaudio',
    aliases: ['tomp3', 'mp3', 'audio'],
    command: ['toaudio', 'tomp3', 'mp3', 'audio'],
    category: 'converter',
    description: 'Converts a video, audio message or sound sticker into an MP3 track.',
    tool: {
        natural: true, needs: 'reply',
        usage: 'toaudio',
        does: 'turns the video or voice note they replied to into an mp3',
        keywords: ['mp3', 'to audio', 'as audio', 'extract audio', 'voice note']
    },
    enabled: true,

    exec: async (ctx) => runToAudio(ctx),
    execute: async (ctx) => runToAudio(ctx)
};
