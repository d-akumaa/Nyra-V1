const { line, FOOTER } = require('../utils/ui');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');


function cleanup(...files) {
    files.forEach(file => {
        if (file && fs.existsSync(file)) {
            try { fs.unlinkSync(file); } catch (e) {}
        }
    });
}

const runToImg = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';
    const isQuotedSticker = msg?.quoted?.isMedia && msg?.quoted?.type === 'stickerMessage';

    if (!isQuotedSticker) {
        return await msg.reply(line(`⚠️ Reply to a sticker with ${prefixStr}toimg to convert it to a PNG image.`));
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    const timestamp = Date.now();
    const tempInput = path.join(__dirname, `../temp_toimg_in_${timestamp}.webp`);
    const tempOutput = path.join(__dirname, `../temp_toimg_out_${timestamp}.png`);

    try {
        const stream = await downloadContentFromMessage(msg.quoted.message.stickerMessage, 'sticker');
        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }
        fs.writeFileSync(tempInput, buffer);

        await new Promise((resolve, reject) => {
            exec(`ffmpeg -i "${tempInput}" -y "${tempOutput}"`, { timeout: 20000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
                if (err) return reject(new Error(stderr || err.message));
                resolve();
            });
        });

        const imgBuffer = fs.readFileSync(tempOutput);
        await msg.reply({ image: imgBuffer, caption: FOOTER });

        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        cleanup(tempInput, tempOutput);

    } catch (error) {
        console.error('toimg Plugin Error:', error.message);
        cleanup(tempInput, tempOutput);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await msg.reply(line('❌ Couldn\'t convert that sticker. Make sure it\'s a valid, non-animated sticker and try again.'));
    }
};

module.exports = {
    name: 'toimg',
    aliases: ['toimage', 'img'],
    command: ['toimg', 'toimage', 'img'],
    category: 'converter',
    description: 'Convert a WhatsApp sticker into a standard PNG image',
    tool: {
        natural: true, needs: 'reply',
        usage: 'toimg',
        does: 'turns the sticker they replied to into an image',
        keywords: ['to image', 'to an image', 'to a picture', 'to picture', 'to a photo', 'to photo', 'to png', 'as an image', 'as a picture']
    },
    enabled: true,

    exec: async (ctx) => runToImg(ctx),
    execute: async (ctx) => runToImg(ctx)
};
