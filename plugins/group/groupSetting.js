const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');

module.exports = {
    name: 'close',
    aliases: ['open'],
    category: 'group',
    description: 'Opens or closes group messaging (admins only vs everyone).',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg }) => {
        const adminState = await checkAdminStatus(sock, msg);
        if (!adminState) return;

        const isCloseCmd = msg.body.toLowerCase().startsWith('.close');
        const setting = isCloseCmd ? 'announcement' : 'not_announcement';

        try {
            await sock.groupSettingUpdate(msg.from, setting);
            await msg.reply(isCloseCmd ? '🔒 Group closed. Only admins can send messages now.' : '🔓 Group opened. Everyone can send messages now.');
        } catch (err) {
            await msg.reply(line('(╥﹏╥) Failed to update the group settings.'));
        }
    }
};
