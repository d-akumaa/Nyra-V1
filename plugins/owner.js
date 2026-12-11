const config = require('../config');

const FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零`;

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
    name: 'owner',
    aliases: ['creator', 'dev'],
    category: 'general',
    description: 'Sends the bot owner\'s contact card.',
    ownerOnly: false,
    enabled: true,

    exec: async ({ sock, msg, remoteJid }) => {
        const targetJid = remoteJid || msg.from || msg.key?.remoteJid;
        const quoted = getSafeQuoted(msg);

        const number = String(sock?.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        const name = process.env.OWNER_NAME || 'Owner';
        if (!number) return msg.reply?.(`*Owner:* ${name}`);
        const vcard =
            'BEGIN:VCARD\n' +
            'VERSION:3.0\n' +
            `FN:${name}\n` +
            `TEL;type=CELL;type=VOICE;waid=${number}:+${number}\n` +
            'END:VCARD';

        if (sock && targetJid) {
            await sock.sendMessage(targetJid, { contacts: { displayName: name, contacts: [{ vcard }] } }, { quoted });
        } else if (msg.reply) {
            await msg.reply(`*Owner:* ${name}\n*Contact:* wa.me/${number}`);
        }
    }
};
