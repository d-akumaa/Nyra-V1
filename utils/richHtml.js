/**
 * Sends interactive HTML pages (games, widgets) inside a WhatsApp message.
 *
 * How it works (unofficial - WhatsApp can change or remove it any time):
 * the page is wrapped in the same envelope Meta AI uses for its rich replies:
 *   botForwardedMessage -> richResponseMessage -> unifiedResponse (base64 JSON)
 *   -> a section whose primitive is "FOAHtmlPrimitiveDemoDONOTUSE"
 * and relayed as-is. The page then runs on the VIEWER's phone.
 *
 * Things to know:
 *  - Buttons in the page only change that page. They cannot message the bot.
 *  - Every person who opens the message gets their OWN copy (state is not shared).
 *  - If the installed Baileys doesn't know these protobuf fields, it silently
 *    sends an EMPTY message. checkSupport() detects that before we send.
 *
 * Envelope is the minimal one from the working "slots" sample. The heavier
 * variants (submessages / forwardedAiBotMessageInfo / botMetadata) are the ones
 * reported as broken on current WhatsApp, so they are intentionally NOT used.
 */
const crypto = require('crypto');

const MAX_HTML_BYTES = 400 * 1024; // sanity cap; samples that work are ~7-30 KB

function loadBaileys() {
    return require('@whiskeysockets/baileys');
}

/** The message content object passed to generateWAMessageFromContent. */
function buildContent(html) {
    const data = Buffer.from(JSON.stringify({
        __typename: 'GenAIUnifiedResponse',
        response_id: crypto.randomUUID(),
        sections: [{
            __typename: 'GenAIUnifiedResponseSection',
            view_model: {
                __typename: 'GenAISingleLayoutViewModel',
                primitive: {
                    __typename: 'FOAHtmlPrimitiveDemoDONOTUSE',
                    trusted_sources: [],
                    payload: html
                }
            }
        }]
    })).toString('base64');

    return {
        botForwardedMessage: {
            message: {
                richResponseMessage: {
                    messageType: 1,
                    unifiedResponse: { data },
                    contextInfo: { isForwarded: true, forwardOrigin: 4 }
                }
            }
        }
    };
}

/**
 * Encodes then decodes the message with the installed Baileys' protobuf.
 * If the rich fields survive, a real send will carry them too.
 */
function checkSupport() {
    let B;
    try { B = loadBaileys(); } catch (e) { return { ok: false, reason: `Baileys not loadable: ${e.message}` }; }
    const { generateWAMessageFromContent, proto } = B;
    if (typeof generateWAMessageFromContent !== 'function' || !proto?.Message) {
        return { ok: false, reason: 'This Baileys has no generateWAMessageFromContent/proto.' };
    }
    try {
        const msg = generateWAMessageFromContent('0@s.whatsapp.net', buildContent('<p>x</p>'), {});
        const decoded = proto.Message.decode(proto.Message.encode(msg.message).finish());
        const rich = decoded?.botForwardedMessage?.message?.richResponseMessage;
        const len = rich?.unifiedResponse?.data?.length || 0;
        if (!len) {
            return { ok: false, reason: 'Installed Baileys drops richResponseMessage (its protobuf is too old).' };
        }
        return { ok: true };
    } catch (e) {
        return { ok: false, reason: `Encode check failed: ${e.message}` };
    }
}

/**
 * Sends the page. Returns { method }. Throws an Error with a readable message
 * if it can't be sent, so callers can tell the user instead of sending nothing.
 */
async function sendHtml(sock, jid, html) {
    if (typeof html !== 'string' || !html.trim()) throw new Error('empty HTML');
    if (Buffer.byteLength(html) > MAX_HTML_BYTES) throw new Error('HTML is too large');
    if (typeof sock?.relayMessage !== 'function') throw new Error('no WhatsApp socket');

    const support = checkSupport();
    if (support.ok) {
        const { generateWAMessageFromContent } = loadBaileys();
        const msg = generateWAMessageFromContent(jid, buildContent(html), {});
        await sock.relayMessage(jid, msg.message, { messageId: msg.key.id });
        return { method: 'envelope' };
    }

    // Some forks (e.g. @vansnowi/baileys) ship their own helper.
    if (typeof sock.sendHtml === 'function') {
        await sock.sendHtml(jid, html);
        return { method: 'sock.sendHtml' };
    }

    throw new Error(support.reason);
}

module.exports = { sendHtml, checkSupport, buildContent };
