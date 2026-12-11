const { line } = require('../utils/ui');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { removeBackground } = require('../utils/imageProviders');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


const runRemoveBg = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;
    const prefixStr = PREFIX || prefix || '.';

    const isImage = !!msg?.message?.imageMessage;
    const isQuotedImage = msg?.quoted?.isMedia && msg?.quoted?.type === 'imageMessage';

    if (!isImage && !isQuotedImage) {
        return await msg.reply(line(`(￢_￢) Send an image with ${prefixStr}removebg, or reply to one with it.`));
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

        const resultBuffer = await removeBackground(buffer);

        await msg.reply({ image: resultBuffer, caption: SUCCESS_FOOTER });

        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('RemoveBG Plugin Error:', err.message || err);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});

        const noKeys = /No API keys configured/i.test(err.message || '');
        await msg.reply(line(
            noKeys
                ? '(・_・;) No background-removal API keys are configured yet. Add REMOVEBG_API_KEYS, CLIPDROP_API_KEYS, or PHOTOROOM_API_KEYS to .env.'
                : '(╥﹏╥) Failed to remove the background. All configured providers are currently unavailable or out of quota.'
        ));
    }
};

module.exports = {
    name: 'removebg',
    aliases: ['rmbg', 'nobg'],
    command: ['removebg', 'rmbg', 'nobg'],
    category: 'image',
    description: 'Removes the background from an image.',
    tool: {
        natural: true, needs: 'media',
        usage: 'removebg',
        does: 'removes the background from the image they replied to',
        keywords: ['background', 'cutout', 'cut out', 'transparent', 'remove bg']
    },
    enabled: true,

    exec: async (ctx) => runRemoveBg(ctx),
    execute: async (ctx) => runRemoveBg(ctx)
};
