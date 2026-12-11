const { line } = require('../utils/ui');
const { downloadContentFromMessage } = require("@whiskeysockets/baileys");


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


/**
 * Safely extracts media object and media type from nested View-Once wrappers
 */
function extractViewOnceMedia(quoted) {
    if (!quoted) return null;

    let target = quoted;
    if (target.ephemeralMessage?.message) target = target.ephemeralMessage.message;
    if (target.viewOnceMessage?.message) target = target.viewOnceMessage.message;
    if (target.viewOnceMessageV2?.message) target = target.viewOnceMessageV2.message;
    if (target.viewOnceMessageV2Extension?.message) target = target.viewOnceMessageV2Extension.message;
    if (target.documentWithCaptionMessage?.message) target = target.documentWithCaptionMessage.message;

    if (target.imageMessage) return { media: target.imageMessage, type: "image" };
    if (target.videoMessage) return { media: target.videoMessage, type: "video" };
    if (target.audioMessage) return { media: target.audioMessage, type: "audio" };

    return null;
}

function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;

    if (!key) return undefined;
    if (!message) {
        message = { conversation: msg.body || msg.text || "" };
    }

    return { key, message };
}

const runVV2 = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const groupJid = remoteJid || msg.from || msg.key?.remoteJid;
    const dmJid = msg.sender || msg.key?.participant || (groupJid?.endsWith('@s.whatsapp.net') ? groupJid : null);
    const prefixStr = PREFIX || prefix || ".";
    const quotedMsg = getSafeQuoted(msg);

    if (!dmJid) {
        return await sock.sendMessage(groupJid, { 
            text: line('❌ Couldn\'t identify your private user ID. Try again.')
        }, { quoted: quotedMsg });
    }

    try {
        // 1. Locate quoted message structure
        const actualMessage = msg.raw?.message?.ephemeralMessage?.message ||
                            msg.raw?.message?.viewOnceMessage?.message ||
                            msg.message?.ephemeralMessage?.message ||
                            msg.message?.viewOnceMessage?.message ||
                            msg.message;

        const quoted = actualMessage?.extendedTextMessage?.contextInfo?.quotedMessage || 
                       msg.quoted?.message || 
                       msg.quoted;

        if (!quoted) {
            return await sock.sendMessage(dmJid, { 
                text: line(`⚠️ Reply to a View Once photo, video, or voice note with ${prefixStr}vv2`)
            });
        }

        // 2. Extract media payload & type
        const extracted = extractViewOnceMedia(quoted);

        if (!extracted || !extracted.media) {
            return await sock.sendMessage(dmJid, { 
                text: line('⚠️ That message doesn\'t contain any View Once media.')
            });
        }

        const { media, type } = extracted;

        // 3. Download media stream — fully silent in group
        const stream = await downloadContentFromMessage(media, type);
        let buffer = Buffer.alloc(0);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }

        if (!buffer || buffer.length === 0) {
            throw new Error("Empty media buffer received.");
        }

        // 4. Send unsealed media to DM only
        const baseCaption = media.caption ? `${media.caption}\n\n` : '';
        const caption = `${baseCaption}${SUCCESS_FOOTER}`;

        if (type === "image") {
            await sock.sendMessage(dmJid, { image: buffer, caption });
        } else if (type === "video") {
            await sock.sendMessage(dmJid, { video: buffer, caption });
        } else if (type === "audio") {
            await sock.sendMessage(dmJid, { 
                audio: buffer, 
                mimetype: media.mimetype || "audio/mp4", 
                ptt: true 
            });
        }

        // 5. Success message — in DM only, completely silent in group
        await sock.sendMessage(dmJid, {
            text: line('✅ Retrieved.')
        });

    } catch (err) {
        console.error("VV2 ERROR:", err);

        await sock.sendMessage(dmJid, { 
            text: line('❌ Couldn\'t retrieve that media.')
        }).catch(() => {});
    }
};

module.exports = {
    name: "vv2",
    aliases: ["viewonce2", "retrieve2", "vvdminfo"],
    command: ["vv2", "viewonce2", "retrieve2"],
    category: "tools",
    description: "Retrieve and unseal View Once media directly to user's private DM",
    enabled: true,

    exec: async (ctx) => runVV2({ ...ctx, remoteJid: ctx.msg?.from || ctx.msg?.key?.remoteJid }),
    execute: async (ctx) => runVV2({ ...ctx, remoteJid: ctx.remoteJid || ctx.msg?.from || ctx.msg?.key?.remoteJid })
};
