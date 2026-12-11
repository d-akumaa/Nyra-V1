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
// GROUP MESSAGES ARRIVE THIS WAY TOO. The logs show real group chat (type text / media /
// reaction, from=<id>@g.us, participant=<lid>, with the usual pkmsg + skmsg <enc> children) wrapped in a
// <status> stanza instead of <message>. Baileys drops it, so for those groups the bot saw nothing at all:
// no inbound log line, no commands, no chatbot, for the owner too. We now re-label such a stanza as a
// normal <message> and hand it to Baileys' own CB:message handler, which decrypts and delivers it like any
// other message. Contact status updates (from=status@broadcast) and newsletters are NOT relayed.
//
// Kill switches (.env): ACK_STATUS_STANZAS=0 turns the whole module off; RELAY_GROUP_STATUS=0 keeps the
// ack but stops relaying group stanzas as messages.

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

const isGroupJid = j => typeof j === 'string' && j.endsWith('@g.us');
const hasEnc = node => Array.isArray(node?.content) && node.content.some(c => c && c.tag === 'enc');

/** A <status> stanza that is really a group message: from a group, carrying encrypted payloads. */
function isRelayable(node) {
    return isGroupJid(node?.attrs?.from) && hasEnc(node);
}
/** The same stanza under the tag Baileys understands. Attributes and children are untouched. */
function asMessageNode(node) {
    return { ...node, tag: 'message' };
}

function isRelayEnabled(env = process.env) {
    const v = String(env.RELAY_GROUP_STATUS === undefined ? '1' : env.RELAY_GROUP_STATUS).trim().toLowerCase();
    return !['0', 'false', 'off', 'no'].includes(v);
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

    const stats = { acked: 0, failed: 0, relayed: 0 };
    const relay = isRelayEnabled(env);

    ws.on('CB:status', async (node) => {
        if (relay && isRelayable(node)) {
            try {
                ws.emit('CB:message', asMessageNode(node));
                stats.relayed++;
                if (stats.relayed <= 3 || stats.relayed % 50 === 0) {
                    logger.info(`[RELAY] group stanza handed to the message handler #${stats.relayed} (id=${node.attrs.id} type=${node.attrs.type || '-'} from=${node.attrs.from})`);
                }
            } catch (e) {
                logger.warn(`[RELAY] could not relay group stanza ${node.attrs.id}: ${e && e.message}`);
            }
        }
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

module.exports = { buildStatusAck, attachStatusAck, isEnabled, isRelayable, asMessageNode, isRelayEnabled };
