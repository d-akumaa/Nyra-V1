const { isOwner, getUserRole } = require('./permissions');
const { participantMatches, participantDigits, digitsOf } = require('./jidResolver');

/**
 * Resolves the target of a moderation command.
 * Priority: replied-to user, then first @mention, then a typed number.
 *
 * @returns {{jid: string, raw: string, rest: string[]} | null}
 *   jid  resolved identity (what's stored / compared)
 *   raw  JID as WhatsApp addresses them (use for tags)
 *   rest remaining args (e.g. a warn reason)
 */
function resolveTarget(msg, args = []) {
    if (msg.quoted?.sender) {
        return { jid: msg.quoted.sender, raw: msg.quoted.senderRaw || msg.quoted.sender, rest: args };
    }
    if (msg.mentions?.[0]) {
        const i = args.findIndex(a => a.startsWith('@'));
        const rest = i === -1 ? args : args.filter((_, idx) => idx !== i);
        return { jid: msg.mentions[0], raw: msg.mentionsRaw?.[0] || msg.mentions[0], rest };
    }
    if (args[0]) {
        const num = args[0].replace(/[^0-9]/g, '');
        if (num.length >= 8) {
            const jid = `${num}@s.whatsapp.net`;
            return { jid, raw: jid, rest: args.slice(1) };
        }
    }
    return null;
}

function isBot(sock, jids, participant) {
    const botDigits = [sock.user?.id, sock.user?.lid].map(digitsOf).filter(Boolean);
    const theirs = [...jids.map(digitsOf), ...(participant ? participantDigits(participant) : [])];
    return theirs.some(d => botDigits.includes(d));
}

/**
 * Protects people moderation commands must never hit.
 * Order: bot, owner, group admin, (optionally) bot staff, then membership.
 *
 * @param {object} o
 * @param {object} o.sock
 * @param {object[]} o.participants  group participant list
 * @param {string[]} o.jids          resolved + raw JIDs of the target
 * @param {boolean} [o.includeStaff] also protect MOD / SUPER_MOD
 * @param {boolean} [o.protectAdmins=true] set false when group-admin status is irrelevant (bot-wide bans)
 * @returns {{ok: boolean, reason: string|null, participant: object|null}}
 *   reason: 'bot' | 'owner' | 'admin' | 'staff' | 'not_in_group'
 */
function checkTarget({ sock, participants, jids, includeStaff = false, protectAdmins = true }) {
    const ids = jids.filter(Boolean);
    const participant = participants.find(p => participantMatches(p, ids)) || null;
    const all = participant
        ? [...ids, participant.id, participant.lid, participant.jid, participant.phoneNumber].filter(Boolean)
        : ids;

    if (isBot(sock, ids, participant)) return { ok: false, reason: 'bot', participant };
    if (all.some(j => isOwner(j))) return { ok: false, reason: 'owner', participant };
    if (protectAdmins && participant && (participant.admin === 'admin' || participant.admin === 'superadmin')) {
        return { ok: false, reason: 'admin', participant };
    }
    if (includeStaff && all.some(j => getUserRole(j) !== 'USER')) {
        return { ok: false, reason: 'staff', participant };
    }
    if (!participant) return { ok: false, reason: 'not_in_group', participant };
    return { ok: true, reason: null, participant };
}

const REFUSALS = {
    bot: "(￢_￢) I'm not doing that to myself.",
    owner: "(￢_￢) That's the bot owner — hands off.",
    admin: "(￢_￢) That's a group admin.",
    staff: "(￢_￢) That's bot staff.",
    not_in_group: "(・_・;) I can't find that user in this group."
};

module.exports = { resolveTarget, checkTarget, REFUSALS };
