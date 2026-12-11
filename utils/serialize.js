const { jidNormalizedUser, getContentType, extractMessageContent } = require('@whiskeysockets/baileys');
const { resolvePhoneJid, cleanJid } = require('./jidResolver');

/**
 * Serializes raw Baileys message into a flattened, structured object.
 *
 * Async because identities are resolved LID -> phone JID. Fields:
 *   msg.sender        resolved phone JID (or the LID JID if unresolvable);
 *                     use for roles, mute, staff, ownership checks
 *   msg.senderRaw     JID exactly as WhatsApp addressed the sender (device
 *                     suffix stripped); use for tagging / group operations
 *   msg.mentions      resolved;  msg.mentionsRaw  original
 *   msg.quoted.sender resolved; msg.quoted.senderRaw original
 */
async function serializeMessage(sock, m) {
    if (!m || !m.message) return null;

    let messageContent = m.message;

    // 1. Unwrap deviceSentMessage (Self-messages container)
    if (messageContent.deviceSentMessage?.message) {
        messageContent = messageContent.deviceSentMessage.message;
    }
    const rawContent = extractMessageContent(messageContent) || messageContent;

    const msg = {};
    msg.key = m.key;
    msg.id = msg.key.id;
    msg.fromMe = Boolean(msg.key.fromMe);

    // 2. Normalize Bot Phone JID
    const rawUser = sock.user?.id || '';
    const botNum = rawUser.split(':')[0].split('@')[0];
    const botJid = botNum ? `${botNum}@s.whatsapp.net` : '';

    // 3. Preserve Remote JID Target
    msg.from = msg.key.remoteJid || '';
    msg.isGroup = msg.from.endsWith('@g.us');

    // 4. Sender Extraction (raw, as addressed) + resolution to a phone JID
    let senderRaw;
    if (msg.fromMe) {
        senderRaw = botJid;
    } else if (msg.isGroup) {
        senderRaw = cleanJid(msg.key.participant || m.participant || '');
    } else {
        senderRaw = cleanJid(msg.from);
    }
    msg.senderRaw = senderRaw;

    // Hints newer Baileys builds attach to the key when the sender is a LID.
    const senderAlts = [
        msg.key.participantAlt, msg.key.participantPn,
        msg.key.remoteJidAlt, m.participantAlt, m.participantPn
    ].filter(Boolean);

    msg.sender = msg.fromMe
        ? botJid
        : await resolvePhoneJid(sock, senderRaw, {
            groupJid: msg.isGroup ? msg.from : undefined,
            alts: senderAlts
        });

    msg.pushName = m.pushName || 'User';
    msg.timestamp = m.messageTimestamp;

    // 5. Type & Body Extraction
    msg.type = getContentType(rawContent);

    // Expose the raw content of a DIRECTLY-sent message (mirrors msg.quoted.message
    // below, which already does this for replies). Without this, plugins have no
    // way to reach msg.message.imageMessage / .videoMessage / .audioMessage etc.
    // for media that was sent directly rather than replied to.
    msg.message = rawContent;
    
    msg.body = 
        rawContent?.conversation ||
        rawContent?.extendedTextMessage?.text ||
        rawContent?.imageMessage?.caption ||
        rawContent?.videoMessage?.caption ||
        rawContent?.documentMessage?.caption ||
        rawContent?.buttonsResponseMessage?.selectedButtonId ||
        rawContent?.listResponseMessage?.singleSelectReply?.selectedRowId ||
        rawContent?.templateButtonReplyMessage?.selectedId ||
        '';

    msg.body = typeof msg.body === 'string' ? msg.body.trim() : '';

    // 6. Quoted Message Handling
    const contextInfo = rawContent?.[msg.type]?.contextInfo || rawContent?.contextInfo;
    msg.quoted = null;

    if (contextInfo && contextInfo.quotedMessage) {
        const qContent = extractMessageContent(contextInfo.quotedMessage) || contextInfo.quotedMessage;
        const qType = getContentType(qContent);
        
        const qBody = 
            qContent?.conversation ||
            qContent?.extendedTextMessage?.text ||
            qContent?.imageMessage?.caption ||
            qContent?.videoMessage?.caption ||
            '';

        const qSenderRaw = cleanJid(contextInfo.participant || '');

        msg.quoted = {
            id: contextInfo.stanzaId,
            senderRaw: qSenderRaw,
            sender: qSenderRaw
                ? await resolvePhoneJid(sock, qSenderRaw, { groupJid: msg.isGroup ? msg.from : undefined })
                : '',
            type: qType,
            body: qBody,
            isMedia: ['imageMessage', 'videoMessage', 'stickerMessage', 'audioMessage', 'documentMessage'].includes(qType),
            message: qContent
        };
    }

    // 7. Mentions & Media
    msg.mentionsRaw = (contextInfo?.mentionedJid || []).map(cleanJid).filter(Boolean);
    msg.mentions = await Promise.all(
        msg.mentionsRaw.map(j => resolvePhoneJid(sock, j, { groupJid: msg.isGroup ? msg.from : undefined }))
    );
    const mediaTypes = ['imageMessage', 'videoMessage', 'stickerMessage', 'audioMessage', 'documentMessage'];
    msg.isMedia = mediaTypes.includes(msg.type);
    msg.mediaType = msg.isMedia ? msg.type : (msg.quoted?.isMedia ? msg.quoted.type : null);

    // 8. Safe Reply Helper (Fixes WhatsApp dropping self-quoted DM replies)
    msg.reply = async (content, options = {}) => {
        const basePayload = typeof content === 'string' ? { text: content } : content;

        // Baileys reads `mentions` from the message payload, not from send
        // options. Plugins call msg.reply(text, { mentions }), so move it into
        // the payload here — otherwise "@123" is sent as plain, unlinked text.
        const { mentions: optMentions, ...restOptions } = options;
        options = restOptions;
        const sendPayload = optMentions && !basePayload.mentions
            ? { ...basePayload, mentions: optMentions }
            : basePayload;
        
        // Skip quoting if sending a self-reply in DMs to prevent WA protocol rejection
        const sendOptions = (msg.fromMe && !msg.isGroup) 
            ? { ...options } 
            : { quoted: m, ...options };

        return await sock.sendMessage(msg.from, sendPayload, sendOptions);
    };

    return msg;
}

module.exports = { serializeMessage };
