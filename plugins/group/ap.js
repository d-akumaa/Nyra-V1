const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');

module.exports = {
    name: 'ap',
    aliases: ['approve'],
    category: 'group',
    description: 'Approves pending join requests in the group.',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg, args }) => {
        const adminState = await checkAdminStatus(sock, msg);
        if (!adminState) return;

        try {
            const requests = await sock.groupRequestParticipantsList(msg.from);
            if (!requests || requests.length === 0) {
                return await msg.reply(line('(・_・;) No pending join requests found.'));
            }

            let targetJids = requests.map(r => r.jid);

            if (args[0]) {
                const cleanNum = args[0].replace(/[^0-9]/g, '');
                if (cleanNum) {
                    const match = targetJids.find(j => j.includes(cleanNum));
                    if (match) targetJids = [match];
                }
            }

            for (const jid of targetJids) {
                await sock.groupRequestParticipantsUpdate(msg.from, [jid], 'approve');
            }

            await msg.reply(line(`✅ Approved ${targetJids.length} pending request(s).`));
        } catch (err) {
            await msg.reply(line('(╥﹏╥) Failed to approve pending join requests.'));
        }
    }
};
