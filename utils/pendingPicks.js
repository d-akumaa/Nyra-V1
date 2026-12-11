/**
 * "Reply with a number" lists (e.g. .video search results).
 *
 * A plugin sends a numbered list, then registers it here keyed by the list
 * message's id. handlers/message.js calls resolvePick() for every message that
 * is a reply: if it quotes a registered list and the body is a number, the
 * stored onPick callback runs. Only the person who asked can pick. The list
 * stays valid until it expires, so they can pick several entries from it.
 */
const TTL_MS = 10 * 60 * 1000;
const MAX_LISTS = 200;
const lists = new Map();   // `${chat}|${listMsgId}` -> { owners, count, onPick, at }

const digits = j => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');

function registerPick(chatJid, listMsgId, { owners, count, onPick }) {
    if (!chatJid || !listMsgId) return;
    const now = Date.now();
    for (const [k, v] of lists) if (now - v.at > TTL_MS) lists.delete(k);
    while (lists.size >= MAX_LISTS) lists.delete(lists.keys().next().value);
    lists.set(`${chatJid}|${listMsgId}`, {
        owners: (owners || []).map(digits).filter(Boolean), count, onPick, at: now
    });
}

/**
 * @returns {null | {ok:boolean, n:number, count:number, onPick:Function}}
 *   null = not a pick reply (ignore). ok:false = number out of range.
 */
function resolvePick(chatJid, quotedId, senderJids, text) {
    if (!quotedId) return null;
    const entry = lists.get(`${chatJid}|${quotedId}`);
    if (!entry) return null;
    if (Date.now() - entry.at > TTL_MS) { lists.delete(`${chatJid}|${quotedId}`); return null; }
    if (!/^\d{1,3}$/.test(String(text || '').trim())) return null;
    const mine = (senderJids || []).map(digits).filter(Boolean);
    if (!mine.some(d => entry.owners.includes(d))) return null;
    const n = parseInt(text.trim(), 10);
    return { ok: n >= 1 && n <= entry.count, n, count: entry.count, onPick: entry.onPick };
}

module.exports = { registerPick, resolvePick };
