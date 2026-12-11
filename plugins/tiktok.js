const { line } = require('../utils/ui');
const axios = require("axios");


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


const getTikTokUrl = (param, args, msg) => {
    let raw = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();

    if (!raw) {
        raw = msg?.quoted?.body || '';
    }

    if (!raw) return null;

    const match = raw.match(/https?:\/\/(?:[a-zA-Z0-9-]+\.)?tiktok\.com\/[^\s]+/i) || raw.match(/https?:\/\/[^\s]+/i);
    return match ? match[0] : null;
};

function findVideoUrl(data) {
    if (!data) return null;

    const candidates = [
        data?.result?.video,
        data?.result?.play,
        data?.result?.nowm,
        data?.result?.download,
        data?.result?.url,
        data?.data?.play,
        data?.data?.nowm,
        data?.data?.video,
        data?.data?.download,
        data?.data?.url,
        data?.video,
        data?.url,
        data?.play
    ];

    for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.startsWith("http")) {
            return candidate;
        }
    }
    return null;
}

const runTikTok = async ({ sock, msg, remoteJid, param, PREFIX, prefix, args }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const quoteOption = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const prefixStr = PREFIX || prefix || '.';

    const cleanUrl = getTikTokUrl(param, args, msg);

    if (!cleanUrl) {
        return await sock.sendMessage(
            chatJid,
            {
                text: line(`(￢_￢) Give me a TikTok link.\nUsage: ${prefixStr}tt <link>\nOr reply to a TikTok link with ${prefixStr}tt`)
            },
            quoteOption
        );
    }

    try {
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});
        }

        const apis = [
            `https://api-aswin-sparky.koyeb.app/api/downloader/tiktok?url=${encodeURIComponent(cleanUrl)}`,
            `https://jerrycoder.oggyapi.workers.dev/down/tiktok?url=${encodeURIComponent(cleanUrl)}`,
            `https://jerrycoder.oggyapi.workers.dev/down/tiktok-v1?url=${encodeURIComponent(cleanUrl)}`
        ];

        let videoUrl = null;
        let postCaption = "TikTok Video";

        for (const api of apis) {
            try {
                const res = await axios.get(api, { timeout: 20000 });
                if (res.data) {
                    const found = findVideoUrl(res.data);
                    if (found) {
                        videoUrl = found;
                        postCaption =
                            res.data?.result?.title ||
                            res.data?.result?.caption ||
                            res.data?.result?.desc ||
                            res.data?.data?.title ||
                            res.data?.data?.caption ||
                            res.data?.title ||
                            "TikTok Video";
                        console.log("TIKTOK API SUCCESS:", api);
                        break;
                    }
                }
            } catch (e) {
                console.log("TIKTOK API FAILED:", api);
            }
        }

        if (!videoUrl) {
            throw new Error("Could not resolve a valid video URL string from response.");
        }

        await sock.sendMessage(
            chatJid,
            {
                video: { url: videoUrl },
                caption: `${postCaption}\n\n${SUCCESS_FOOTER}`
            },
            quoteOption
        );

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
        }

    } catch (e) {
        console.error("TIKTOK ERROR:", e);

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

        await sock.sendMessage(
            chatJid,
            {
                text: line('(╥﹏╥) Couldn\'t download that TikTok video. Try again.')
            },
            quoteOption
        );
    }
};

module.exports = {
    name: "tiktok",
    aliases: ["tt", "ttdl"],
    command: ["tiktok", "tt", "ttdl"],
    category: "downloader",
    description: "Downloads a TikTok video without the watermark.",
    enabled: true,

    exec: async (ctx) => runTikTok(ctx),
    execute: async (ctx) => runTikTok(ctx)
};
