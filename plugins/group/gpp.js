const { line } = require('../../utils/ui');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { checkAdminStatus } = require('../../utils/adminCheck');

module.exports = {
    name: 'gpp',
    aliases: ['setgpp', 'grouppic'],
    category: 'group',
    description: 'Updates the group profile picture by replying to or sending an image.',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg }) => {
        const adminState = await checkAdminStatus(sock, msg);
        if (!adminState) return;

        const quotedMsg = msg.quoted?.message;
        const imageMessage = quotedMsg?.imageMessage || (msg.type === 'imageMessage' ? msg.message?.imageMessage : null);

        if (!imageMessage) {
            return await msg.reply(line('(￢_￢) Reply to an image with `.gpp`!'));
        }

        let statusMsg = null;
        try {
            statusMsg = await msg.reply(line('⚡ Updating group picture...'));

            const stream = await downloadContentFromMessage(imageMessage, 'image');
            let buffer = Buffer.from([]);
            for await (const chunk of stream) {
                buffer = Buffer.concat([buffer, chunk]);
            }

            await sock.updateProfilePicture(msg.from, buffer);

            if (statusMsg?.key) {
                await sock.sendMessage(msg.from, {
                    text: '✅ Group profile picture updated!',
                    edit: statusMsg.key
                });
            } else {
                await msg.reply(line('✅ Group profile picture updated!'));
            }
        } catch (err) {
            console.error('GPP ERROR:', err);
            await msg.reply(line('(╥﹏╥) Failed to update the group picture. Make sure the bot is an admin.'));
        }
    }
};
