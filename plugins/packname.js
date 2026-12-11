const { line } = require('../utils/ui');

const { PACKNAME: DEFAULT_PACKNAME } = require('../utils/stickerMeta');


const runPackname = async ({ sock, msg, args, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    const sender = msg?.key?.participant || msg?.participant || chatJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';
    const customName = args.join(' ').trim();

    if (!customName) {
        return await msg.reply(line(
            `(￢_￢) Give me a pack name, senpai.\n` +
            `Usage: ${prefixStr}packname <name>\n` +
            `Reset to default: ${prefixStr}packname reset`
        ));
    }

    const settings = global.userStickerSettings || (global.userStickerSettings = new Map());

    if (['reset', 'clear', 'default'].includes(customName.toLowerCase())) {
        settings.delete(sender);
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '🔄', key: msg.key } }).catch(() => {});
        }
        return await msg.reply(line(`🔄 Your sticker pack name has been reset back to default (**${DEFAULT_PACKNAME}**).`));
    }

    // Only the pack name is saved: the author always follows your current WhatsApp name.
    settings.set(sender, { packname: customName });

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
    }

    await msg.reply(line(`✅ Your custom sticker pack name has been updated to:\n**"${customName}"**`));
};

module.exports = {
    name: 'packname',
    aliases: ['setpackname'],
    category: 'converter',
    description: 'Sets or resets your custom sticker pack name.',
    enabled: true,

    exec: async (ctx) => runPackname(ctx),
    execute: async (ctx) => runPackname(ctx)
};
