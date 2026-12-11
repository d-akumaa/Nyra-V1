const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');
const { jidNormalizedUser, areJidsSameUser } = require('@whiskeysockets/baileys');
const { awaitConfirmation, cancelPendingConfirmation } = require('../../utils/pendingConfirmations');

const CONFIRM_TIMEOUT_MS = 30000;
const pendingPurges = new Set();

// Matches the bot-identification logic already proven working in
// handlers/messageHandler.js's executeKick() — checks both the bot's
// phone-based JID and its LID, since groups can address participants
// (including the bot itself) via either depending on how WhatsApp is
// currently routing that group. The earlier version here only checked
// the phone-based side, which let the bot's own LID entry slip through
// and get included in a removal chunk — a self-kick mid-purge.
function isBotParticipant(p, sock) {
    if (!p.id) return false;

    const rawBotId = sock.user?.id || '';
    const botJid = rawBotId ? jidNormalizedUser(rawBotId) : '';
    const botNum = rawBotId.split('@')[0].split(':')[0];
    const botLid = sock.user?.lid ? sock.user.lid.split('@')[0].split(':')[0] : null;

    const pNum = p.id.split('@')[0].split(':')[0];

    return (
        areJidsSameUser(p.id, botJid) ||
        pNum === botNum ||
        (botLid && pNum === botLid)
    );
}

module.exports = {
    name: 'purge',
    aliases: ['nuke', 'purgegroup'],
    category: 'group',
    description: 'Removes all members from the group and leaves last, after a y/n confirmation.',
    ownerOnly: true,
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg }) => {
        const adminState = await checkAdminStatus(sock, msg);
        if (!adminState) return;

        const chatJid = msg.from;

        if (pendingPurges.has(chatJid)) {
            return await msg.reply(line('(￢_￢) There\'s already a purge waiting on your answer, senpai. Reply *y* or *n* first.'));
        }
        pendingPurges.add(chatJid);

        try {
            const initialTargetCount = adminState.participants.filter(p => !isBotParticipant(p, sock)).length;

            if (initialTargetCount === 0) {
                return await msg.reply(line('(・_・;) No other members found to purge.'));
            }

            await msg.reply(
                `(╬ Ò﹏Ó) *NANI?!* You want to nuke *${adminState.metadata.subject}*?!\n` +
                `This removes all *${initialTargetCount}* member(s) and I leave right after — no undo, baka.\n\n` +
                `Reply *y* to confirm or *n* to cancel. You've got 30 seconds~`
            );

            const requesterJid = msg.sender || msg.key?.participant || msg.key?.remoteJid;
            const confirmed = await awaitConfirmation(chatJid, requesterJid, CONFIRM_TIMEOUT_MS);

            if (confirmed === null) {
                return await msg.reply(line('(⌐■_■) No answer in time... standing down. Purge cancelled.'));
            }

            if (!confirmed) {
                return await msg.reply(line('(๑•̀ㅂ•́)و✧ Phew! Purge cancelled — crisis averted, senpai.'));
            }

            // Re-verify right before acting — up to 30s passed waiting on the
            // confirmation, and this is destructive enough to be worth
            // re-reading current membership instead of trusting a stale
            // snapshot from before the wait.
            const freshState = await checkAdminStatus(sock, msg);
            if (!freshState) return;

            const targetMembers = freshState.participants
                .filter(p => !isBotParticipant(p, sock))
                .map(p => p.id);

            if (targetMembers.length === 0) {
                return await msg.reply(line('(・_・;) No other members left to purge by the time you confirmed.'));
            }

            await msg.reply(line(`🚨 *PURGE INITIATED* 🚨\nRemoving ${targetMembers.length} members from *${freshState.metadata.subject}*...`));

            const chunkSize = 5;
            for (let i = 0; i < targetMembers.length; i += chunkSize) {
                const chunk = targetMembers.slice(i, i + chunkSize);
                try {
                    await sock.groupParticipantsUpdate(msg.from, chunk, 'remove');
                    await new Promise(resolve => setTimeout(resolve, 1000));
                } catch (err) {
                    console.error('[PURGE ERROR] Failed batch remove:', err);
                }
            }

            try {
                await sock.sendMessage(msg.from, { text: '💥 *Purge complete. Leaving group now...*' });
                await new Promise(resolve => setTimeout(resolve, 1000));
                await sock.groupLeave(msg.from);
            } catch (err) {
                console.error('[PURGE ERROR] Failed to leave group:', err);
            }
        } finally {
            pendingPurges.delete(chatJid);
            cancelPendingConfirmation(chatJid);
        }
    }
};
