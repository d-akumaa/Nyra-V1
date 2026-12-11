const { jidNormalizedUser, areJidsSameUser } = require('@whiskeysockets/baileys');
const { participantMatches } = require('./jidResolver');
const { hasPermission } = require('./permissions');

/**
 * Verifies the request is in a group and whether the sender & bot have the
 * rights the command needs. Replies with the reason and returns null on failure.
 *
 * @param {object} sock
 * @param {object} msg
 * @param {object}  [opts]
 * @param {boolean} [opts.allowStaff=false]     bot staff (MOD and above) pass even if
 *                                              they are not WhatsApp group admins
 * @param {boolean} [opts.requireBotAdmin=true] set false for read-only commands
 */
async function checkAdminStatus(sock, msg, { allowStaff = false, requireBotAdmin = true } = {}) {
    if (!msg.isGroup) {
        await msg.reply('❌ This command can only be used in groups.');
        return null;
    }

    const metadata = await sock.groupMetadata(msg.from);
    const participants = metadata.participants || [];

    // Normalize Bot JIDs (Handles Phone JIDs, LIDs, and multi-device session IDs)
    const rawBotId = sock.user?.id || '';
    const rawBotLid = sock.user?.lid || '';

    const botJid = rawBotId ? jidNormalizedUser(rawBotId) : '';
    const botLid = rawBotLid ? jidNormalizedUser(rawBotLid) : '';
    const botPhoneDigits = rawBotId.split(':')[0].split('@')[0];

    // 1. Locate the Bot inside the participant list
    const botParticipant = participants.find(p => {
        if (!p.id) return false;
        const pPhoneDigits = p.id.split(':')[0].split('@')[0];
        return (
            areJidsSameUser(p.id, botJid) ||
            (botLid && areJidsSameUser(p.id, botLid)) ||
            (botPhoneDigits && pPhoneDigits === botPhoneDigits)
        );
    });

    const isBotAdmin = Boolean(
        botParticipant && (botParticipant.admin === 'admin' || botParticipant.admin === 'superadmin')
    );

    if (requireBotAdmin && !isBotAdmin) {
        await msg.reply('❌ I need to be a **Group Admin** to execute this command.');
        return null;
    }

    // 2. Check Sender: WhatsApp admin, or (opt-in) bot staff MOD and above
    let isSenderAdmin = false;
    let isSenderStaff = false;

    if (msg.fromMe) {
        // Message sent by the bot/owner session itself
        isSenderAdmin = true;
    } else {
        // msg.sender is the resolved phone JID, msg.senderRaw is how the group
        // addresses them (possibly a LID) — match on either.
        const senderParticipant = participants.find(p =>
            participantMatches(p, [msg.sender, msg.senderRaw])
        );

        isSenderAdmin = Boolean(
            senderParticipant && (senderParticipant.admin === 'admin' || senderParticipant.admin === 'superadmin')
        );

        isSenderStaff = allowStaff && hasPermission(msg.sender, 'MOD');
    }

    if (!isSenderAdmin && !isSenderStaff) {
        await msg.reply(
            allowStaff
                ? '❌ Only **Group Admins** or bot staff can use this command.'
                : '❌ Only **Group Admins** can use this command.'
        );
        return null;
    }

    return { metadata, participants, isBotAdmin, isSenderAdmin, isSenderStaff };
}

module.exports = { checkAdminStatus };
