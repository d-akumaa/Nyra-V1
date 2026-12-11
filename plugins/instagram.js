const { line } = require('../utils/ui');
const axios = require("axios");


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


module.exports = {
    name: 'instagram',
    description: 'Downloads photos or videos from an Instagram link.',
    category: 'downloader',
    aliases: ['insta', 'ig', 'igdl', 'instagramdl'],
    enabled: true,

    exec: async (arg1, arg2, arg3) => {
        let sock, msg, args, text, remoteJid;

        if (arg1 && typeof arg1 === 'object' && arg1.msg) {
            sock = arg1.sock || arg1.conn || arg1.client;
            msg = arg1.msg;
            args = arg1.args;
            text = arg1.text;
            remoteJid = arg1.remoteJid;
        } else {
            sock = arg1;
            msg = arg2;
            args = arg3;
        }

        if (!sock && msg) {
            sock = msg.sock || msg.conn || msg.client;
        }

        if (!msg || !msg.key) {
            console.error("INSTA ERROR: Message object is missing or invalid.");
            return;
        }

        const jid = remoteJid || msg.chat || msg.from || msg.key.remoteJid;

        const quoteObj = (msg.key && msg.message) ? msg : undefined;

        let url = "";
        const argsText = text || (Array.isArray(args) ? args.join(" ") : (typeof args === 'string' ? args : ""));
        const rawMsgText =
            msg.message?.conversation ||
            msg.message?.extendedTextMessage?.text ||
            msg.message?.imageMessage?.caption ||
            msg.message?.videoMessage?.caption ||
            "";

        const combinedText = `${argsText} ${rawMsgText}`;
        const match = combinedText.match(/https?:\/\/(?:www\.)?instagram\.com\/[^\s]+/i) || combinedText.match(/https?:\/\/[^\s]+/i);

        if (match) {
            url = match[0].replace(/[.,?!)]$/, '');
        }

        if (!url) {
            const context =
                msg.message?.extendedTextMessage?.contextInfo ||
                msg.message?.ephemeralMessage?.message?.extendedTextMessage?.contextInfo ||
                msg.message?.viewOnceMessage?.message?.extendedTextMessage?.contextInfo;

            const quoted = context?.quotedMessage;
            if (quoted) {
                const innerMsg = quoted.ephemeralMessage?.message || quoted.viewOnceMessage?.message || quoted;
                const quotedText =
                    innerMsg.conversation ||
                    innerMsg.extendedTextMessage?.text ||
                    innerMsg.imageMessage?.caption ||
                    innerMsg.videoMessage?.caption ||
                    "";

                const quotedMatch = quotedText.match(/https?:\/\/[^\s]+/i);
                if (quotedMatch) {
                    url = quotedMatch[0].replace(/[.,?!)]$/, '');
                }
            }
        }

        const sendText = async (txt) => {
            if (typeof msg.reply === 'function') {
                return await msg.reply(txt);
            } else if (sock && typeof sock.sendMessage === 'function') {
                return await sock.sendMessage(jid, { text: txt }, quoteObj ? { quoted: quoteObj } : {});
            }
        };

        if (!url || !url.includes("instagram.com")) {
            return await sendText(
                line('(￢_￢) Give me an Instagram link, baka.\n.insta <instagram link>')
            );
        }

        try {
            if (sock && typeof sock.sendMessage === 'function') {
                await sock.sendMessage(jid, { react: { text: "⏳", key: msg.key } }).catch(() => {});
            }

            const apis = [
                `https://apis.davidcyril.name.ng/api/download/instagram?url=${encodeURIComponent(url)}`,
                `https://api-aswin-sparky.koyeb.app/api/downloader/igdl?url=${encodeURIComponent(url)}`,
                `https://jerrycoder.oggyapi.workers.dev/down/insta-v2?url=${encodeURIComponent(url)}`,
                `https://jerrycoder.oggyapi.workers.dev/down/insta-v1?url=${encodeURIComponent(url)}`
            ];

            let data = null;

            for (const api of apis) {
                try {
                    const res = await axios.get(api, { timeout: 20000 });
                    const d = res.data;

                    const hasMedia =
                        (Array.isArray(d?.data) && d.data.length > 0) ||
                        (Array.isArray(d?.result) && d.result.length > 0) ||
                        d?.url ||
                        d?.video ||
                        d?.data?.url;

                    if (hasMedia) { data = d; break; }
                } catch (e) {}
            }

            if (!data) throw new Error("All Instagram gateways failed.");

            const postCaption =
                data?.caption ||
                data?.result?.caption ||
                data?.data?.caption ||
                "";

            let items = [];
            if (Array.isArray(data?.data)) {
                items = data.data;
            } else if (Array.isArray(data?.result)) {
                items = data.result;
            } else if (data?.url || data?.video) {
                items = [{ type: "video", url: data.url || data.video }];
            }

            if (!items.length) throw new Error("No media items found in response.");

            let index = 0;
            for (const item of items) {
                const mediaUrl = typeof item === 'string'
                    ? item
                    : (item?.url || item?.video || item?.download || item?.link);

                if (!mediaUrl || typeof mediaUrl !== 'string') continue;

                const mediaRes = await axios.get(mediaUrl, { responseType: 'arraybuffer' });
                const mediaBuffer = Buffer.from(mediaRes.data, 'binary');
                const isVideo = mediaUrl.includes('.mp4') || (item?.type && item.type.toLowerCase() === 'video');

                const caption = index === 0
                    ? (postCaption ? `${postCaption}\n\n${SUCCESS_FOOTER}` : SUCCESS_FOOTER)
                    : `${SUCCESS_FOOTER} · Slide ${index + 1}`;

                if (sock && typeof sock.sendMessage === 'function') {
                    const mediaPayload = isVideo
                        ? { video: mediaBuffer, caption }
                        : { image: mediaBuffer, caption };
                    await sock.sendMessage(jid, mediaPayload, quoteObj ? { quoted: quoteObj } : {});
                }
                index++;
            }

            if (sock && typeof sock.sendMessage === 'function') {
                await sock.sendMessage(jid, { react: { text: "✅", key: msg.key } }).catch(() => {});
            }

        } catch (err) {
            console.error("INSTA ERROR:", err?.message || err);

            await sendText(
                line('(╥﹏╥) Couldn\'t grab that. The post might be private, or try again later.')
            );

            if (sock && typeof sock.sendMessage === 'function') {
                await sock.sendMessage(jid, { react: { text: "❌", key: msg.key } }).catch(() => {});
            }
        }
    }
};
