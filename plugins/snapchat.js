const { line } = require('../utils/ui');
const axios = require('axios');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


const getUrl = (param, args, msg) => {
    let raw = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();

    if (!raw) {
        raw = msg?.quoted?.body || '';
    }

    if (!raw) return null;

    const pattern = /https?:\/\/(?:www\.)?snapchat\.com\/[^\s]+/i;
    const match = raw.match(pattern) || raw.match(/https?:\/\/[^\s]+/i);
    return match ? match[0] : null;
};

const downloadSnapchat = async (url) => {
    const fallbackApis = [
        `https://api.siputzx.my.id/api/d/snapchat?url=${encodeURIComponent(url)}`,
        `https://api.ryzendesu.vip/api/downloader/snapchat?url=${encodeURIComponent(url)}`,
        `https://api.vreden.web.id/api/snapchat?url=${encodeURIComponent(url)}`,
        `https://api.nexray.web.id/downloader/snapchat?url=${encodeURIComponent(url)}`
    ];

    for (const api of fallbackApis) {
        try {
            const res = await axios.get(api, { timeout: 12000, headers: { 'User-Agent': 'Mozilla/5.0' } });
            const d = res.data?.data || res.data?.result || res.data;

            let candidate = d?.url || d?.download_url || d?.video || (Array.isArray(d) ? d[0] : null);

            if (Array.isArray(candidate)) {
                const firstStr = candidate.find(item => typeof item === 'string' && item.startsWith('http'));
                if (firstStr) {
                    candidate = firstStr;
                } else if (candidate[0]) {
                    candidate = candidate[0]?.url || candidate[0]?.download_url || candidate[0]?.link || candidate[0];
                }
            }

            if (typeof candidate === 'object' && candidate !== null) {
                candidate = candidate.url || candidate.download_url || candidate.link;
            }

            if (typeof candidate === 'string' && candidate.startsWith('http')) {
                return { url: candidate };
            }
        } catch (e) {}
    }
    throw new Error("All Snapchat API endpoints failed to fetch video.");
};

const runSnapchat = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const quoteOption = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const prefixStr = PREFIX || prefix || '.';
    const rawUrl = getUrl(param, args, msg);

    if (!rawUrl) {
        return await sock.sendMessage(
            chatJid,
            { text: line(`(￢_￢) Give me a valid Snapchat URL.\nUsage: ${prefixStr}snapchat <url>\nOr reply to a message containing a link.`) },
            quoteOption
        );
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});
    }

    try {
        const { url: videoUrl } = await downloadSnapchat(rawUrl);

        await sock.sendMessage(
            chatJid,
            {
                video: { url: videoUrl },
                mimetype: 'video/mp4',
                caption: SUCCESS_FOOTER
            },
            quoteOption
        );

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error(`snapchat download error:`, err.message);

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

        await sock.sendMessage(
            chatJid,
            { text: line('(╥﹏╥) Couldn\'t download that Snapchat video. Try again.') },
            quoteOption
        );
    }
};

module.exports = {
    name: 'snapchat',
    aliases: ['snap', 'snapdl'],
    category: 'downloader',
    description: 'Downloads a Snapchat spotlight or story video from a link.',
    enabled: true,
    exec: async (ctx) => runSnapchat(ctx),
    execute: async (ctx) => runSnapchat(ctx)
};
