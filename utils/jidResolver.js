/**
 * LID -> phone-number JID resolution.
 *
 * WhatsApp hands bots LIDs ("<digits>@lid") instead of phone JIDs in many
 * groups. A LID's digits are NOT a phone number, so the old serialize.js
 * trick of rewriting any sender to `<digits>@s.whatsapp.net` produced fake
 * phone JIDs that never matched owners, mods, or mute entries.
 *
 * Everything here is defensive: Baileys 6.7.x exposes different pieces of
 * the LID<->PN mapping depending on exact version, so we try every source
 * we know of and, if all fail, return the LID JID untouched (a *consistent*
 * identity beats a fake phone number).
 */

const GROUP_META_TTL = 3 * 60 * 1000;

const lidToPhone = new Map();   // lid digits -> phone digits
const groupMetaCache = new Map(); // groupJid -> { at, participants }

const digitsOf = jid => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const isLid = jid => String(jid || '').endsWith('@lid');

/** Strips the device suffix (":12") but keeps the domain. */
function cleanJid(jid) {
    if (!jid) return '';
    const [user, domain] = String(jid).split('@');
    const u = user.split(':')[0];
    if (!u) return '';
    return `${u}@${domain || 's.whatsapp.net'}`;
}

const phoneJid = d => `${d}@s.whatsapp.net`;

function remember(lid, pn) {
    const l = digitsOf(lid);
    const p = digitsOf(pn);
    if (l && p && !isLid(pn)) lidToPhone.set(l, p);
}

async function getParticipants(sock, groupJid) {
    if (!groupJid || !groupJid.endsWith('@g.us')) return [];
    const hit = groupMetaCache.get(groupJid);
    if (hit && Date.now() - hit.at < GROUP_META_TTL) return hit.participants;
    try {
        const meta = await sock.groupMetadata(groupJid);
        const participants = meta?.participants || [];
        groupMetaCache.set(groupJid, { at: Date.now(), participants });
        // Learn every pairing the metadata offers, not just the one we need.
        for (const p of participants) {
            const lid = isLid(p.id) ? p.id : p.lid;
            const pn = p.phoneNumber || p.jid || (!isLid(p.id) ? p.id : null);
            if (lid && pn) remember(lid, pn);
        }
        return participants;
    } catch {
        return [];
    }
}

/**
 * Resolves any JID to a phone JID when possible.
 * @param {object} sock
 * @param {string} jid        JID to resolve (phone JID is returned as-is, cleaned)
 * @param {object} [opts]
 * @param {string} [opts.groupJid]  group to consult for participant data
 * @param {string[]} [opts.alts]    hints that may already carry the phone JID
 *                                  (e.g. key.participantAlt / participantPn)
 * @returns {Promise<string>} phone JID, or the cleaned LID JID if unresolvable
 */
async function resolvePhoneJid(sock, jid, { groupJid, alts = [] } = {}) {
    const cleaned = cleanJid(jid);
    if (!cleaned) return '';
    if (!isLid(cleaned)) return cleaned;

    const key = digitsOf(cleaned);

    // 1) cache
    if (lidToPhone.has(key)) return phoneJid(lidToPhone.get(key));

    // 2) hints delivered with the message itself
    for (const alt of alts) {
        const a = cleanJid(alt);
        if (a && !isLid(a)) {
            remember(cleaned, a);
            return a;
        }
    }

    // 3) Baileys' LID mapping store (not present on every 6.7.x build)
    const map = sock?.signalRepository?.lidMapping;
    if (map?.getPNForLID) {
        for (const k of [cleaned, key]) {
            try {
                const pn = await map.getPNForLID(k);
                if (pn) {
                    remember(cleaned, pn);
                    return phoneJid(digitsOf(pn));
                }
            } catch { /* try next form */ }
        }
    }

    // 4) group participant list
    if (groupJid) {
        const participants = await getParticipants(sock, groupJid);
        const p = participants.find(x => cleanJid(x.id) === cleaned || cleanJid(x.lid) === cleaned);
        const pn = p && (p.phoneNumber || p.jid || (!isLid(p.id) ? p.id : null));
        if (pn) {
            remember(cleaned, pn);
            return phoneJid(digitsOf(pn));
        }
        if (lidToPhone.has(key)) return phoneJid(lidToPhone.get(key));
    }

    // 5) give up gracefully: keep the LID so identity stays self-consistent
    return cleaned;
}

/** Every identifier (digit string) a group participant object is known by. */
function participantDigits(p) {
    return [p?.id, p?.lid, p?.jid, p?.phoneNumber].map(digitsOf).filter(Boolean);
}

/** True if participant `p` is the same person as any of `jids`. */
function participantMatches(p, jids) {
    const want = new Set((Array.isArray(jids) ? jids : [jids]).map(digitsOf).filter(Boolean));
    if (!want.size) return false;
    // Also honour pairings we've learned, so a phone JID matches a LID-only entry.
    return participantDigits(p).some(d => want.has(d) || (lidToPhone.has(d) && want.has(lidToPhone.get(d))));
}

/**
 * Picks the JID to use when @-mentioning someone in a reply.
 * Pass candidates in priority order; the first non-empty one wins.
 *
 * Use the JID exactly as WhatsApp addressed the person (group participant id,
 * mentionedJid, quoted participant) FIRST — that is the form the client can
 * turn into the profile name. In LID groups that's the LID; a phone JID in
 * its place renders as a bare number. The visible text must be
 * `@${digits}` of the same JID.
 *
 * @returns {{jid: string, tag: string}}  tag is "@<digits>" for the message text
 */
function bestMention(...candidates) {
    const jid = candidates.filter(Boolean).map(cleanJid).find(Boolean) || '';
    return { jid, tag: `@${digitsOf(jid)}` };
}

module.exports = { bestMention, resolvePhoneJid, cleanJid, digitsOf, isLid, participantMatches, participantDigits };
