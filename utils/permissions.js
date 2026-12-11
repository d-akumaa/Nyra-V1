const config = require('../config');
const { participantMatches } = require('./jidResolver');

/**
 * Personal-bot permissions: there is exactly one owner, the account the bot runs on (messages the bot's own
 * number sends are "fromMe"). Optional extra trusted numbers can be listed in BOT_OWNERS. Everyone else is a USER.
 * Roles: 'OWNER' | 'USER'. (Old MOD / SUPER_MOD requirements are treated as OWNER.)
 */
const digitsOf = jid => String(jid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');

const selfDigits = new Set();
/** Remember the bot's own phone number and LID so messages from them count as the owner. Call with the live socket. */
function noteSelf(sock) {
    for (const j of [sock?.user?.id, sock?.user?.lid]) { const d = digitsOf(j); if (d) selfDigits.add(d); }
}

function getOwnerNumbers() {
    let raw = config.owners || [];
    if (typeof raw === 'string') raw = raw.split(',');
    return [].concat(raw).map(digitsOf).filter(Boolean);
}

/** True for the bot's own account (and any number in BOT_OWNERS). */
function isOwner(senderJid, extra = []) {
    const d = digitsOf(senderJid);
    if (!d) return false;
    return selfDigits.has(d) || getOwnerNumbers().includes(d) || (Array.isArray(extra) ? extra : []).map(digitsOf).includes(d);
}

function getUserRole(senderJid, dbData = {}) {
    return isOwner(senderJid, dbData.owners) ? 'OWNER' : 'USER';
}

/** Lightweight yes/no: is this sender a WhatsApp group admin of that group? */
async function isGroupAdmin(sock, chatId, senderJid) {
    try {
        if (!chatId.endsWith('@g.us')) return false;
        const metadata = await sock.groupMetadata(chatId);
        const participant = metadata.participants.find(p => participantMatches(p, senderJid));
        return !!participant && (participant.admin === 'admin' || participant.admin === 'superadmin');
    } catch { return false; }
}

/** Exemption check for passive moderation (antilink, mute): the owner or a WhatsApp group admin. */
async function isStaffOrGroupAdmin(sock, groupJid, senderJids, metadata) {
    const jids = (Array.isArray(senderJids) ? senderJids : [senderJids]).filter(Boolean);
    if (jids.some(j => isOwner(j))) return { exempt: true, reason: 'owner' };
    try {
        const meta = metadata || await sock.groupMetadata(groupJid);
        const admin = (meta?.participants || []).some(p => (p.admin === 'admin' || p.admin === 'superadmin') && participantMatches(p, jids));
        if (admin) return { exempt: true, reason: 'admin' };
    } catch { /* metadata unavailable: fail closed so moderation still runs */ }
    return { exempt: false, reason: null };
}

/** Anything above USER (OWNER, and the old MOD / SUPER_MOD) needs the owner. */
function hasPermission(senderJid, requiredRole, dbData = {}) {
    const need = String(requiredRole || 'USER').toUpperCase();
    return need === 'USER' || getUserRole(senderJid, dbData) === 'OWNER';
}

module.exports = { isOwner, getUserRole, hasPermission, isGroupAdmin, isStaffOrGroupAdmin, noteSelf };
