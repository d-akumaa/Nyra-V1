const { line } = require('../utils/ui');
const axios = require('axios');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


const getUrl = (param, args, msg) => {
    let raw = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();

    if (!raw) {
        raw = msg?.quoted?.body || '';
    }

    if (!raw) return null;

    const pattern = /https?:\/\/(?:www\.)?(?:facebook\.com|fb\.watch|fb\.me)\/[^\s]+/i;
    const match = raw.match(pattern) || raw.match(/https?:\/\/[^\s]+/i);
    return match ? match[0] : null;
};

const extractCaption = (resData) => {
    if (!resData) return "";

    const candidates = [
        resData?.data?.caption,
        resData?.data?.title,
        resData?.data?.desc,
        resData?.data?.description,
        resData?.data?.text,
        resData?.result?.caption,
        resData?.result?.title,
        resData?.result?.desc,
        resData?.result?.description,
        resData?.result?.text,
        resData?.caption,
        resData?.title,
        resData?.desc,
        resData?.description,
        resData?.text
    ];

    for (const item of candidates) {
        if (typeof item === 'string' && item.trim().length > 0) {
            return item.trim();
        }
    }
    return "";
};

const downloadFacebook = async (url) => {
    const fallbackApis = [
        `https://api.siputzx.my.id/api/d/facebook?url=${encodeURIComponent(url)}`,
        `https://api.ryzendesu.vip/api/downloader/facebook?url=${encodeURIComponent(url)}`,
        `https://api.vreden.web.id/api/facebook?url=${encodeURIComponent(url)}`,
        `https://api.nexray.web.id/downloader/facebook?url=${encodeURIComponent(url)}`
    ];

    for (const api of fallbackApis) {
        try {
            const res = await axios.get(api, { timeout: 12000, headers: { 'User-Agent': 'Mozilla/5.0' } });
            const d = res.data?.data || res.data?.result || res.data;

            let candidate = d?.video_hd || d?.hd || d?.sd || d?.video_sd || d?.url || d?.download_url || (Array.isArray(d) ? d[0] : null);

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
                const fbCaption = extractCaption(res.data);
                return {
                    url: candidate,
                    caption: fbCaption
                };
            }
        } catch (e) {}
    }
    throw new Error("All Facebook API endpoints failed to fetch video.");
};

const runFacebook = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const quoteOption = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const prefixStr = PREFIX || prefix || '.';
    const rawUrl = getUrl(param, args, msg);

    if (!rawUrl) {
        return await sock.sendMessage(
            chatJid,
            { text: line(`(￢_￢) Give me a valid Facebook URL, baka.\nUsage: ${prefixStr}facebook <url>\nOr reply to a message containing a link.`) },
            quoteOption
        );
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});
    }

    try {
        const { url: videoUrl, caption: fbText } = await downloadFacebook(rawUrl);
        const finalCaption = fbText ? `${fbText}\n\n${SUCCESS_FOOTER}` : SUCCESS_FOOTER;

        await sock.sendMessage(
            chatJid,
            {
                video: { url: videoUrl },
                mimetype: 'video/mp4',
                caption: finalCaption
            },
            quoteOption
        );

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error(`facebook download error:`, err.message);

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

        await sock.sendMessage(
            chatJid,
            { text: line('(╥﹏╥) Couldn\'t pull that Facebook video, senpai. Try again.') },
            quoteOption
        );
    }
};

module.exports = {
    name: 'facebook',
    aliases: ['fb', 'fbdl'],
    category: 'downloader',
    description: 'Downloads a video from a Facebook link.',
    enabled: true,
    exec: async (ctx) => runFacebook(ctx),
    execute: async (ctx) => runFacebook(ctx)
};
