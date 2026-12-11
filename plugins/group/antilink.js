const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');
const groupStore = require('../../services/groupStore');

module.exports = {
    name: 'antilink',
    aliases: ['al'],
    category: 'group',
    description: 'Sets antilink mode (off | delete | warn | kick).',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg, args }) => {
        const adminState = await checkAdminStatus(sock, msg, { allowStaff: true });
        if (!adminState) return;

        const mode = args[0]?.toLowerCase();
        const validModes = ['off', 'delete', 'warn', 'kick'];

        if (!mode || !validModes.includes(mode)) {
            const current = groupStore.getAntilink(msg.from);
            return await msg.reply(line(`🛡️ *Antilink Mode:* ${current.toUpperCase()}\n\nUsage: \`.antilink <off|delete|warn|kick>\``));
        }

        groupStore.setAntilink(msg.from, mode);
        groupStore.logAction(msg.from, { action: 'antilink', by: msg.sender, target: msg.from, reason: `set to ${mode}` });
        await msg.reply(line(`🛡️ Antilink protection set to *${mode.toUpperCase()}*.`));
    }
};
