const { line } = require('../utils/ui');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { upscaleImage } = require('../utils/imageProviders');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


const runEnhance = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;
    const prefixStr = PREFIX || prefix || '.';

    const isImage = !!msg?.message?.imageMessage;
    const isQuotedImage = msg?.quoted?.isMedia && msg?.quoted?.type === 'imageMessage';

    if (!isImage && !isQuotedImage) {
        return await msg.reply(line(`(￢_￢) Send an image with ${prefixStr}enhance, or reply to one, to upscale it.`));
    }

    if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});

    try {
        const imageMsg = isImage ? msg.message.imageMessage : msg.quoted.message.imageMessage;

        const stream = await downloadContentFromMessage(imageMsg, 'image');
        let buffer = Buffer.from([]);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }
        if (!buffer.length) throw new Error('Failed to download image');

        const resultBuffer = await upscaleImage(buffer);

        await msg.reply({ image: resultBuffer, caption: SUCCESS_FOOTER });

        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('Enhance Plugin Error:', err.message || err);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});

        const noKeys = /No API keys configured/i.test(err.message || '');
        await msg.reply(line(
            noKeys
                ? '(・_・;) No upscaling API keys are configured yet. Add CLIPDROP_API_KEYS or DEEPAI_API_KEYS to .env.'
                : '(╥﹏╥) Failed to enhance the image. All configured providers are currently unavailable or out of quota.'
        ));
    }
};

module.exports = {
    name: 'enhance',
    aliases: ['upscale', 'hd', 'remini'],
    command: ['enhance', 'upscale', 'hd', 'remini'],
    category: 'tools',
    description: 'Upscales and enhances image quality. (Temporarily disabled — pending a reliable provider.)',
    enabled: false,

    exec: async (ctx) => runEnhance(ctx),
    execute: async (ctx) => runEnhance(ctx)
};
