const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');
const { resolveTarget, checkTarget, REFUSALS } = require('../../utils/modGuards');
const groupStore = require('../../services/groupStore');
const { bestMention } = require('../../utils/jidResolver');

// Group removal command. (".kick" is the anime reaction gif in react.js.)
module.exports = {
    name: 'remove',
    aliases: ['r'],
    category: 'group',
    description: 'Removes a mentioned or quoted user from the group. Group admins and bot mods can use it.',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg, args }) => {
        const adminState = await checkAdminStatus(sock, msg, { allowStaff: true });
        if (!adminState) return;

        const t = resolveTarget(msg, args);
        if (!t) {
            return await msg.reply(line('(￢_￢) Mention a user, reply to their message, or type their number.'));
        }

        const check = checkTarget({ sock, participants: adminState.participants, jids: [t.jid, t.raw] });
        if (!check.ok) return await msg.reply(REFUSALS[check.reason]);

        // Use the id exactly as the group lists the participant (phone JID or LID).
        const groupId = check.participant.id;

        try {
            await sock.groupParticipantsUpdate(msg.from, [groupId], 'remove');
            groupStore.logAction(msg.from, {
                action: 'remove', by: msg.sender, target: t.jid, reason: t.rest.join(' ') || null
            });
            const m = bestMention(groupId, t.raw, t.jid);
            await msg.reply(line(`👋 Removed ${m.tag} from the group.`), { mentions: [m.jid] });
        } catch (err) {
            await msg.reply(line('(╥﹏╥) Failed to remove that user.'));
        }
    }
};
