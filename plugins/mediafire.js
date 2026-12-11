const { line } = require('../utils/ui');
const axios = require('axios');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


const getUrl = (param, args, msg) => {
    let raw = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();

    if (!raw) {
        raw = msg?.quoted?.body || '';
    }

    if (!raw) return null;

    const pattern = /https?:\/\/(?:www\.)?mediafire\.com\/[^\s]+/i;
    const match = raw.match(pattern) || raw.match(/https?:\/\/[^\s]+/i);
    return match ? match[0] : null;
};

const downloadMediafire = async (url) => {
    const { data: d } = await axios.get(`https://api-faa.my.id/faa/mediafire?url=${encodeURIComponent(url)}`, { timeout: 15000 });
    if (!d.status || !d.result) throw new Error(d.message || "MediaFire API error");

    const result = d.result;
    if (!result.download_url || typeof result.download_url !== 'string') {
        throw new Error("Invalid download URL string from MediaFire API");
    }
    return result;
};

const runMediafire = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const quoteOption = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const prefixStr = PREFIX || prefix || '.';
    const rawUrl = getUrl(param, args, msg);

    if (!rawUrl) {
        return await sock.sendMessage(
            chatJid,
            { text: line(`(￢_￢) Give me a valid MediaFire URL.\nUsage: ${prefixStr}mediafire <url>\nOr reply to a message containing a link.`) },
            quoteOption
        );
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});
    }

    try {
        const r = await downloadMediafire(rawUrl);
        const mfCaption = `${r.filename || 'File'}${r.size ? ` (${r.size})` : ''}\n\n${SUCCESS_FOOTER}`;

        await sock.sendMessage(
            chatJid,
            {
                document: { url: r.download_url },
                fileName: r.filename || 'file',
                mimetype: r.mime ? (r.mime.includes('/') ? r.mime : `application/${r.mime}`) : "application/octet-stream",
                caption: mfCaption
            },
            quoteOption
        );

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error(`mediafire download error:`, err.message);

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

        await sock.sendMessage(
            chatJid,
            { text: line('(╥﹏╥) Couldn\'t grab that MediaFire file. Try again.') },
            quoteOption
        );
    }
};

module.exports = {
    name: 'mediafire',
    aliases: ['mf'],
    category: 'downloader',
    description: 'Downloads a file from a MediaFire link.',
    enabled: true,
    exec: async (ctx) => runMediafire(ctx),
    execute: async (ctx) => runMediafire(ctx)
};
