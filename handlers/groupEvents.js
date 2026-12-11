const groupStore = require('../services/groupStore');
const logger = require('../services/logger');
const { sendGreeting } = require('../utils/greetings');
const { cleanJid, digitsOf } = require('../utils/jidResolver');

const MAX_PER_EVENT = 5;       // a mass add/remove won't flood the group
const GAP_MS = 1500;           // pause between messages from one event
const DEDUPE_MS = 15000;       // WhatsApp sometimes repeats an event

const recent = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * 'group-participants.update' -> welcome (add) / goodbye (remove).
 * Participants are plain JID strings on most Baileys builds and objects
 * ({ id, phoneNumber, ... }) on newer ones; both are handled.
 */
async function handleParticipantsUpdate(sock, update) {
    const { id: groupJid, action, participants = [] } = update || {};
    if (!groupJid || (action !== 'add' && action !== 'remove')) return;

    const kind = action === 'add' ? 'welcome' : 'goodbye';
    if (!groupStore.getGreeting(groupJid, kind).enabled) return;

    const botDigits = [sock.user?.id, sock.user?.lid].map(digitsOf).filter(Boolean);
    const now = Date.now();
    for (const [k, t] of recent) if (now - t > DEDUPE_MS) recent.delete(k);

    let sent = 0;
    for (const p of participants) {
        const jid = cleanJid(typeof p === 'string' ? p : (p?.id || p?.jid));
        if (!jid) continue;
        if (botDigits.includes(digitsOf(jid))) continue; // the bot itself joined/left

        const key = `${groupJid}|${action}|${digitsOf(jid)}`;
        if (recent.has(key)) continue;
        recent.set(key, now);

        if (sent >= MAX_PER_EVENT) break;
        if (sent > 0) await sleep(GAP_MS);

        try {
            await sendGreeting(sock, kind, groupJid, jid);
            sent++;
        } catch (err) {
            logger.warn(`[${kind.toUpperCase()}] failed in ${groupJid}: ${err.message}`);
        }
    }
}

module.exports = { handleParticipantsUpdate };
