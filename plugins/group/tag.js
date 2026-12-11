const { checkAdminStatus } = require('../../utils/adminCheck');

module.exports = {
    name: 'tag',
    aliases: ['hidetag'],
    category: 'group',
    description: 'Tags all members in a single message without displaying individual user tags.',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg, args }) => {
        const adminState = await checkAdminStatus(sock, msg);
        if (!adminState) return;

        const allParticipants = adminState.participants.map(p => p.id);
        const text = args.join(' ') || msg.quoted?.body || '📢 *Group Announcement*';

        await sock.sendMessage(msg.from, {
            text,
            mentions: allParticipants
        });
    }
};
