// utils/statusAck.js
//
// Fix for the "Stream Errored (ack)" drop every ~50 minutes.
//
// WhatsApp now delivers some content as a top-level <status> stanza (contacts'
// status updates, and group reactions). Baileys 6.7.24 registers no handler for
// that tag, so the stanza is never acknowledged. The server keeps the stanza
// pending and about 50 minutes after the socket opens it kills the stream with
// an ack error, then redelivers the same stanza on reconnect.
//
// This sends the missing acknowledgement, built the same way Baileys builds one
// for the stanza types it does handle (sendMessageAck): same id, addressed back
// to the sender, class = the stanza tag, with participant / recipient / type
// copied across when present. No error attribute, because a NACK would keep the
// stanza pending.
//
// It does NOT decode the stanza. Baileys already drops these today, so nothing
// that used to work stops working; the stanzas are simply acknowledged now.
//
// Kill switch: set ACK_STATUS_STANZAS=0 in .env to turn it off without a code change.

const ENV_NAME = 'ACK_STATUS_STANZAS';

function buildStatusAck(node) {
    const a = (node && node.attrs) || {};
    if (!a.id || !a.from) return null;

    const attrs = { id: a.id, to: a.from, class: 'status' };
    if (a.participant) attrs.participant = a.participant;
    if (a.recipient) attrs.recipient = a.recipient;
    if (a.type) attrs.type = a.type;

    return { tag: 'ack', attrs };
}

function isEnabled(env = process.env) {
    const v = String(env[ENV_NAME] === undefined ? '1' : env[ENV_NAME]).trim().toLowerCase();
    return !['0', 'false', 'off', 'no'].includes(v);
}

// Returns a stats object ({ acked, failed }) when attached, or null when skipped.
function attachStatusAck(sock, logger, env = process.env) {
    if (!isEnabled(env)) {
        logger.warn(`[ACK] top-level <status> ack is OFF (${ENV_NAME}=${env[ENV_NAME]}).`);
        return null;
    }

    const ws = sock && sock.ws;
    if (!ws || typeof ws.on !== 'function' || typeof sock.sendNode !== 'function') {
        logger.warn('[ACK] cannot attach: sock.ws.on or sock.sendNode is missing in this Baileys build — <status> stanzas stay unacked.');
        return null;
    }

    const stats = { acked: 0, failed: 0 };

    ws.on('CB:status', async (node) => {
        const ack = buildStatusAck(node);
        if (!ack) {
            stats.failed++;
            logger.warn('[ACK] <status> stanza had no id/from — could not ack it.');
            return;
        }
        try {
            await sock.sendNode(ack);
            stats.acked++;
            if (stats.acked <= 3 || stats.acked % 25 === 0) {
                logger.info(`[ACK] acked <status> stanza #${stats.acked} (id=${ack.attrs.id} type=${ack.attrs.type || '-'} from=${ack.attrs.to})`);
            }
        } catch (e) {
            stats.failed++;
            logger.warn(`[ACK] failed to ack <status> stanza ${ack.attrs.id}: ${e && e.message}`);
        }
    });

    logger.info('[ACK] top-level <status> stanza ack is ON.');
    return stats;
}

module.exports = { buildStatusAck, attachStatusAck, isEnabled };
