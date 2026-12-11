const logger = require('../services/logger');

/**
 * Universally resolves a JID from a string, message object, or raw payload.
 */
function resolveJid(target) {
    if (!target) return null;
    if (typeof target === 'string') return target;
    if (typeof target === 'object') {
        return target.chat || target.from || target.remoteJid || target.key?.remoteJid || target.raw?.key?.remoteJid || target.chatId || null;
    }
    return null;
}

/**
 * Sends an emoji reaction safely.
 */
async function sendReaction(sock, msg, emoji) {
    try {
        const jid = resolveJid(msg);
        const key = msg?.key || msg?.raw?.key;

        if (!jid || !key) {
            logger.warn('⚠️ sendReaction skipped: Missing JID or message key.');
            return;
        }

        await sock.sendMessage(jid, {
            react: { text: emoji, key }
        });
    } catch (err) {
        logger.error('❌ Failed to send reaction:', err.message);
    }
}

/**
 * Sends an image with caption, supporting URLs, Buffers, and quoted messages.
 */
async function sendImage(sock, jidOrMsg, imageSource, caption = '', quotedMsg = null) {
    try {
        const jid = resolveJid(jidOrMsg);
        if (!jid) {
            logger.error('❌ sendImage failed: Could not resolve a valid target JID from input.');
            throw new Error('sendImage requires a valid target JID.');
        }

        // Baileys natively supports { url: string } or raw Buffers
        const imagePayload = typeof imageSource === 'string' ? { url: imageSource } : imageSource;

        const options = {};
        if (quotedMsg) {
            options.quoted = quotedMsg.raw || quotedMsg;
        }

        return await sock.sendMessage(jid, {
            image: imagePayload,
            caption: caption
        }, options);
    } catch (err) {
        logger.error(`❌ Failed to send image: ${err.message}`);
        throw err;
    }
}

module.exports = {
    resolveJid,
    sendReaction,
    sendImage
};