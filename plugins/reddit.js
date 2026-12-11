const { line } = require('../utils/ui');
const axios = require('axios');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


// 🔍 Helper to extract clean URL from text, param, or quoted message
const getUrl = (param, args, msg) => {
    let raw = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();

    if (!raw) {
        raw = msg?.quoted?.body || '';
    }

    if (!raw) return null;

    const pattern = /https?:\/\/(?:www\.)?(?:reddit\.com|redd\.it)\/[^\s]+/i;
    const match = raw.match(pattern) || raw.match(/https?:\/\/[^\s]+/i);
    return match ? match[0] : null;
};

// 🤖 Reddit Downloader with Multi-API Fallbacks
const downloadReddit = async (url) => {
    const fallbackApis = [
        `https://api.siputzx.my.id/api/d/reddit?url=${encodeURIComponent(url)}`,
        `https://api.ryzendesu.vip/api/downloader/reddit?url=${encodeURIComponent(url)}`,
        `https://api.vreden.web.id/api/reddit?url=${encodeURIComponent(url)}`,
        `https://api.nexray.web.id/downloader/reddit?url=${encodeURIComponent(url)}`
    ];

    for (const api of fallbackApis) {
        try {
            const res = await axios.get(api, { timeout: 12000, headers: { 'User-Agent': 'Mozilla/5.0' } });
            const d = res.data?.data || res.data?.result || res.data;
            
            let candidate = d?.url || d?.download_url || d?.video || d?.media || (Array.isArray(d) ? d[0] : null);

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
                return { url: candidate, type: candidate.includes('.mp4') ? 'video' : 'image' };
            }
        } catch (e) {}
    }
    throw new Error("All Reddit API endpoints failed to fetch media.");
};

const runReddit = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const quoteOption = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const prefixStr = PREFIX || prefix || '.';
    const rawUrl = getUrl(param, args, msg);

    if (!rawUrl) {
        return await sock.sendMessage(
            chatJid,
            { text: line(`⚠️ Give me a valid Reddit URL.\nUsage: ${prefixStr}reddit <url>\nOr reply to a message containing a link.`) },
            quoteOption
        );
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});
    }

    try {
        const { url: mediaUrl, type } = await downloadReddit(rawUrl);

        if (type === 'video') {
            await sock.sendMessage(
                chatJid,
                {
                    video: { url: mediaUrl },
                    mimetype: 'video/mp4',
                    caption: SUCCESS_FOOTER
                },
                quoteOption
            );
        } else {
            await sock.sendMessage(
                chatJid,
                {
                    image: { url: mediaUrl },
                    caption: SUCCESS_FOOTER
                },
                quoteOption
            );
        }

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error(`reddit download error:`, err.message);

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

        await sock.sendMessage(
            chatJid,
            { text: line('❌ Couldn\'t download that Reddit post. Make sure it\'s a direct post link.') },
            quoteOption
        );
    }
};

module.exports = {
    name: 'reddit',
    aliases: ['redd', 'reddl'],
    category: 'downloader',
    description: 'Download videos and images from Reddit links',
    enabled: true,
    exec: async (ctx) => runReddit(ctx),
    execute: async (ctx) => runReddit(ctx)
};
