const FOOTER = `> © 𝚴𝚾𝚸𝨨:零 • ᴀᴋᴜᴍᴀ零`;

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
    name: 'id',
    aliases: ['whois', 'jid', 'lid'],
    category: 'utility',
    description: 'Shows the chat JID, and the sender or target user\'s JID and LID.',
    ownerOnly: false,
    enabled: true,

    exec: async ({ sock, msg, remoteJid }) => {
        const targetJid = remoteJid || msg.from || msg.key?.remoteJid;
        const quoted = getSafeQuoted(msg);

        const contextInfo = msg.message?.extendedTextMessage?.contextInfo || msg.raw?.message?.extendedTextMessage?.contextInfo;

        let targetUser = '';
        let targetLid = 'N/A';

        if (contextInfo?.mentionedJid && contextInfo.mentionedJid.length > 0) {
            targetUser = contextInfo.mentionedJid[0];
        }
        else if (contextInfo?.participant) {
            targetUser = contextInfo.participant;
        }
        else {
            targetUser = msg.key?.participant || msg.participant || msg.key?.remoteJid || 'Unknown';
        }

        if (targetUser.includes('@lid')) {
            targetLid = targetUser;
        } else {
            targetLid = msg.participantLid || msg.key?.participantLid || 'Not present in payload';
        }

        const isGroup = targetJid?.endsWith('@g.us');

        const text =
            `『 ᴄʜᴀᴛ & ᴜꜱᴇʀ ɪᴅ 』\n` +
            `───────────────\n` +
            `▸ Chat Type  : ${isGroup ? 'Group Chat' : 'Private Chat'}\n` +
            `▸ Chat JID   : \`${targetJid}\`\n` +
            `▸ Target JID : \`${targetUser}\`\n` +
            `▸ Target LID : \`${targetLid}\`\n` +
            `───────────────\n\n` +
            `${FOOTER}`;

        if (sock && targetJid) {
            await sock.sendMessage(targetJid, { text, mentions: [targetUser] }, { quoted });
        } else if (msg.reply) {
            await msg.reply(text);
        }
    }
};
