'use strict';
// When Baileys throws while handling an incoming <message> it only logs 'error in handling message'.
// No receipt and no ack go out, so the server keeps the message pending, redelivers it on every
// reconnect, and ~50 minutes after each connect closes the stream with `Stream Errored (ack)`.
// This sends the missing delivery receipt ourselves for such a message (the content is lost either way:
// Baileys could not process it).
//
// Off switch: ACK_FAILED_MESSAGES=0 in .env.

const FAILED_TEXT = 'error in handling message';
const DECRYPT_TEXT = 'failed to decrypt message';
const NACK_PARSING_ERROR = 487;       // the same code Baileys itself uses for 'Key used already or never filled'
const NACK_DELAY_MS = 3000;           // lets Baileys' own retry receipt go out first

const ACK_LOG_MS = 10000;             // the "[ACK] told the server..." lines are summed up per 10 s, not one per message

const isEnabled = (env = process.env) => !['0', 'false', 'off', 'no'].includes(String(env.ACK_FAILED_MESSAGES === undefined ? '1' : env.ACK_FAILED_MESSAGES).trim().toLowerCase());

/** The pieces of a receipt for a <message> node, or null when the node is not usable. */
function receiptFor(node) {
    const a = node && node.attrs;
    if (!node || node.tag !== 'message' || !a || !a.id || !a.from) return null;
    return { jid: a.from, participant: a.participant || undefined, ids: [a.id] };
}

/** The <message> node to ack for a message that failed to decrypt, from the key Baileys logs, or null. */
function nodeForDecryptFailure(obj) {
    const k = obj && obj.key;
    if (!k || !k.id || !k.remoteJid || k.fromMe) return null;
    const attrs = { id: k.id, from: k.remoteJid };
    if (k.participant) attrs.participant = k.participant;
    return { tag: 'message', attrs, content: [] };
}

/**
 * Returns a hook for createBaileysLogger({ onError }). `getSock` returns the live socket.
 * Each message id is receipted at most once per process run.
 */
function createFailedMessageAcker({ getSock, logger = console, env = process.env, seen = new Set(), delayMs = NACK_DELAY_MS } = {}) {
    /**
     * A message that cannot be decrypted ('No session found', 'Bad MAC'...) only gets a retry receipt from Baileys,
     * and when the sender never answers it (a removed device, a member whose session is gone) the server keeps the
     * message unacknowledged: it comes again on every reconnect and ~50 minutes after each connect the stream is
     * closed with `Stream Errored (ack)` naming it. A NACK ack tells the server we are done with it.
     */
    let batch = null;                                     // { n, last, timer }
    const noteAcked = node => {
        if (!batch) {
            batch = { n: 0, last: node, timer: setTimeout(() => {
                const { n, last } = batch; batch = null;
                logger.info(`[ACK] told the server we are done with ${n} undecryptable message${n === 1 ? '' : 's'} (latest id=${last.attrs.id} from=${last.attrs.from})`);
            }, ACK_LOG_MS) };
            if (batch.timer.unref) batch.timer.unref();
        }
        batch.n++; batch.last = node;
    };

    function nackUndecryptable(obj) {
        const node = nodeForDecryptFailure(obj);
        if (!node || seen.has('d:' + node.attrs.id)) return false;
        seen.add('d:' + node.attrs.id);
        if (seen.size > 2000) seen.delete(seen.values().next().value);
        const timer = setTimeout(() => {
            const sock = getSock && getSock();
            if (!sock || typeof sock.sendMessageAck !== 'function') return;
            Promise.resolve()
                .then(() => sock.sendMessageAck(node, NACK_PARSING_ERROR))
                .then(() => noteAcked(node))
                .catch(e => logger.warn(`[ACK] could not NACK undecryptable message ${node.attrs.id}: ${e && e.message}`));
        }, delayMs);
        if (timer.unref) timer.unref();
        return true;
    }

    return function onBaileysError(obj, text) {
        if (!isEnabled(env)) return false;
        if (text === DECRYPT_TEXT) return nackUndecryptable(obj);
        if (text !== FAILED_TEXT) return false;
        const r = receiptFor(obj && obj.node);
        if (!r || seen.has(r.ids[0])) return false;
        seen.add(r.ids[0]);
        if (seen.size > 2000) seen.delete(seen.values().next().value);
        const sock = getSock && getSock();
        if (!sock || typeof sock.sendReceipt !== 'function') return false;
        Promise.resolve()
            .then(() => sock.sendReceipt(r.jid, r.participant, r.ids, undefined))
            .then(() => logger.info(`[ACK] sent the missing receipt for a message Baileys failed to handle (id=${r.ids[0]})`))
            .catch(e => logger.warn(`[ACK] could not receipt failed message ${r.ids[0]}: ${e && e.message}`));
        return true;
    };
}

module.exports = { createFailedMessageAcker, receiptFor, nodeForDecryptFailure, isEnabled, FAILED_TEXT, DECRYPT_TEXT };
