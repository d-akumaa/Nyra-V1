const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');

module.exports = {
    name: 'delete',
    aliases: ['del', 'd'],
    category: 'group',
    description: 'Deletes a quoted message.',
    permission: 'USER',
    enabled: true,

    exec: async ({ sock, msg, isOwner, userRole, remoteJid }) => {
        const chatJid = remoteJid || msg.from || msg.key?.remoteJid;
        const isGroup = chatJid.endsWith('@g.us');

        const quoted = msg.quoted || msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        if (!quoted) {
            return await msg.reply(line("(￢_￢) Reply to the message you want deleted."));
        }

        const isBotStaff = isOwner || ['MOD', 'SUPER_MOD', 'OWNER'].includes(userRole);
        const isBotMessage = Boolean(msg.quoted.key?.fromMe || msg.quoted.fromMe);

        let canDelete = false;

        if (isBotStaff && isBotMessage) {
            canDelete = true;
        }
        else if (isGroup && isBotMessage) {
            canDelete = true;
        }
        else if (isGroup) {
            const adminState = await checkAdminStatus(sock, msg);
            if (!adminState) return;
            canDelete = true;
        }
        else {
            return await msg.reply(line("❌ You can only delete bot messages in private chats if you're a bot moderator."));
        }

        if (!canDelete) {
            return await msg.reply(line("❌ You don't have permission to delete this message."));
        }

        try {
            if (typeof msg.quoted.delete === 'function') {
                return await msg.quoted.delete();
            }

            const isFromMe = msg.quoted.key?.fromMe ?? msg.quoted.fromMe ?? false;
            const messageId = msg.quoted.key?.id || msg.quoted.id || msg.quoted.stanzaId;
            const senderJid = msg.quoted.key?.participant || msg.quoted.senderRaw || msg.quoted.sender || msg.quoted.participant;

            const deleteKey = {
                remoteJid: chatJid,
                fromMe: Boolean(isFromMe),
                id: messageId
            };

            if (!deleteKey.fromMe && isGroup && senderJid) {
                deleteKey.participant = senderJid;
            }

            await sock.sendMessage(chatJid, { delete: deleteKey });

        } catch (err) {
            console.error("Delete plugin error:", err);
            await msg.reply(line("(╥﹏╥) Couldn't delete that message."));
        }
    }
};
