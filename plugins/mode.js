const { line } = require('../utils/ui');
const botState = require('../services/botState');
const config = require('../config');


function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;
    if (!key) return undefined;
    if (!message) {
        message = { conversation: msg.body || msg.text || "" };
    }
    return { key, message };
}

module.exports = {
    name: 'mode',
    description: 'Switches the bot between private and public mode.',
    category: 'owner',
    aliases: ['botmode', 'changemode'],
    enabled: true,

    exec: async ({ sock, msg, args, remoteJid }) => {
        const targetJid = remoteJid || msg.from || msg.key?.remoteJid;
        const prefix = config.defaultPrefix || config.prefix || '.';
        const quoted = getSafeQuoted(msg);

        const sendMessage = async (text) => {
            if (sock && targetJid) {
                return await sock.sendMessage(targetJid, { text }, { quoted });
            }
            return await msg.reply(text);
        };

        if (!msg.key?.fromMe) {
            return await sendMessage(
                line('(￢_￢) Only the bot owner can change the mode. Run this from your own chat with the bot.')
            );
        }

        const targetMode = args[0]?.toLowerCase();

        if (!targetMode || !['private', 'public'].includes(targetMode)) {
            const current = botState.getMode ? botState.getMode() : 'unknown';
            return await sendMessage(
                line(
                    `⚙️ Current mode: ${current.toUpperCase()}\n` +
                    `${prefix}mode private\n` +
                    `${prefix}mode public`
                )
            );
        }

        const success = botState.setMode ? botState.setMode(targetMode) : false;

        if (success) {
            return await sendMessage(
                line(`✅ Mode set to ${targetMode.toUpperCase()}.`)
            );
        } else {
            return await sendMessage(
                line(`(・_・;) That's not a valid mode. Use ${prefix}mode private or ${prefix}mode public.`)
            );
        }
    }
};
