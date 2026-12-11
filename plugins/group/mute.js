const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');
const { resolveTarget, checkTarget, REFUSALS } = require('../../utils/modGuards');
const groupStore = require('../../services/groupStore');
const { bestMention } = require('../../utils/jidResolver');

module.exports = {
    name: 'mute',
    aliases: ['unmute'],
    category: 'group',
    description: 'Mutes or unmutes a member. Muted members have their messages auto-deleted. Group admins and bot mods can use it.',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg, args, commandName }) => {
        const adminState = await checkAdminStatus(sock, msg, { allowStaff: true });
        if (!adminState) return;

        const isUnmute = commandName === 'unmute';

        const t = resolveTarget(msg, args);
        if (!t) {
            return await msg.reply(line(`(￢_￢) Mention or reply to a user to ${isUnmute ? 'unmute' : 'mute'} them.`));
        }

        const lookup = checkTarget({
            sock, participants: adminState.participants, jids: [t.jid, t.raw], includeStaff: true
        });
        const m = bestMention(lookup.participant?.id, t.raw, t.jid);

        if (isUnmute) {
            groupStore.unmuteUser(msg.from, t.jid);
            groupStore.logAction(msg.from, { action: 'unmute', by: msg.sender, target: t.jid, reason: null });
            return await msg.reply(line(`🔊 ${m.tag} has been unmuted.`), { mentions: [m.jid] });
        }

        // Never mute the bot, the owner, group admins, or bot staff.
        // "not in group" is allowed so a member who left can still be pre-muted.
        if (!lookup.ok && lookup.reason !== 'not_in_group') {
            return await msg.reply(REFUSALS[lookup.reason]);
        }

        groupStore.muteUser(msg.from, t.jid);
        groupStore.logAction(msg.from, {
            action: 'mute', by: msg.sender, target: t.jid, reason: t.rest.join(' ') || null
        });
        await msg.reply(line(`🔇 ${m.tag} is now muted! Messages sent will be auto-deleted.`), { mentions: [m.jid] });
    }
};
