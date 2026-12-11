const { line } = require('../utils/ui');
const { downloadContentFromMessage } = require("@whiskeysockets/baileys");


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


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

const runVV = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg.from || msg.key?.remoteJid;
    const prefixStr = PREFIX || prefix || ".";
    const quotedMsg = getSafeQuoted(msg);

    try {
        const actualMessage = msg.raw?.message?.ephemeralMessage?.message ||
                            msg.raw?.message?.viewOnceMessage?.message ||
                            msg.message?.ephemeralMessage?.message ||
                            msg.message?.viewOnceMessage?.message ||
                            msg.message;

        const quoted = actualMessage?.extendedTextMessage?.contextInfo?.quotedMessage ||
                       msg.quoted?.message ||
                       msg.quoted;

        if (!quoted) {
            return await sock.sendMessage(chatJid, {
                text: line(`(￢_￢) Reply to a View Once photo, video, or voice note with ${prefixStr}vv`)
            }, { quoted: quotedMsg });
        }

        const extracted = extractViewOnceMedia(quoted);

        if (!extracted || !extracted.media) {
            return await sock.sendMessage(chatJid, {
                text: line('(・_・;) That message doesn\'t contain any View Once media.')
            }, { quoted: quotedMsg });
        }

        const { media, type } = extracted;

        if (msg.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});
        }

        const stream = await downloadContentFromMessage(media, type);
        let buffer = Buffer.alloc(0);
        for await (const chunk of stream) {
            buffer = Buffer.concat([buffer, chunk]);
        }

        if (!buffer || buffer.length === 0) {
            throw new Error("Empty media buffer received.");
        }

        const baseCaption = media.caption ? `${media.caption}\n\n` : '';
        const caption = `${baseCaption}${SUCCESS_FOOTER}`;

        if (type === "image") {
            await sock.sendMessage(chatJid, { image: buffer, caption }, { quoted: quotedMsg });
        } else if (type === "video") {
            await sock.sendMessage(chatJid, { video: buffer, caption }, { quoted: quotedMsg });
        } else if (type === "audio") {
            await sock.sendMessage(chatJid, {
                audio: buffer,
                mimetype: media.mimetype || "audio/mp4",
                ptt: true
            }, { quoted: quotedMsg });
        }

        await sock.sendMessage(chatJid, {
            text: line('✅ Retrieved.')
        });
        if (msg.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
        }

    } catch (err) {
        console.error("VV ERROR:", err);

        if (msg.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

        await sock.sendMessage(chatJid, {
            text: line('(╥﹏╥) Couldn\'t retrieve that media.')
        }, { quoted: quotedMsg }).catch(() => {});
    }
};

module.exports = {
    name: "vv",
    aliases: ["viewonce", "retrieve"],
    command: ["vv", "viewonce", "retrieve"],
    category: "tools",
    description: "Reveals a View Once photo, video, or voice note back into the current chat.",
    enabled: true,

    exec: async (ctx) => runVV({ ...ctx, remoteJid: ctx.msg?.from || ctx.msg?.key?.remoteJid }),
    execute: async (ctx) => runVV({ ...ctx, remoteJid: ctx.remoteJid || ctx.msg?.from || ctx.msg?.key?.remoteJid })
};
