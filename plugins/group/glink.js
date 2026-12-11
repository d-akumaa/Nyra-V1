const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');

module.exports = {
    name: 'glink',
    aliases: ['grouplink'],
    category: 'group',
    description: 'Gets the invite link for the group.',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg }) => {
        const adminState = await checkAdminStatus(sock, msg);
        if (!adminState) return;

        try {
            const code = await sock.groupInviteCode(msg.from);
            await msg.reply(line(`🔗 https://chat.whatsapp.com/${code}`));
        } catch (err) {
            await msg.reply(line('(╥﹏╥) Couldn\'t fetch the group link. Make sure the bot is an admin.'));
        }
    }
};
