const { line } = require('../utils/ui');
const axios = require('axios');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;
const MAX_ITEMS = 6;
const SEND_DELAY_MS = 500;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


const getUrl = (param, args, msg) => {
    let raw = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();

    if (!raw) {
        raw = msg?.quoted?.body || '';
    }

    if (!raw) return null;

    const pattern = /https?:\/\/(?:www\.)?(?:twitter|x)\.com\/[^\s]+/i;
    const match = raw.match(pattern) || raw.match(/https?:\/\/[^\s]+/i);
    return match ? match[0] : null;
};

const getTweetId = (url) => url.match(/status(?:es)?\/(\d+)/)?.[1];

const extractCaption = (resData) => {
    if (!resData) return "";

    const candidates = [
        resData?.data?.caption,
        resData?.data?.title,
        resData?.data?.desc,
        resData?.data?.description,
        resData?.data?.text,
        resData?.data?.tweet?.text,
        resData?.result?.caption,
        resData?.result?.title,
        resData?.result?.desc,
        resData?.result?.description,
        resData?.result?.text,
        resData?.result?.tweet?.text,
        resData?.caption,
        resData?.title,
        resData?.desc,
        resData?.description,
        resData?.text,
        resData?.tweet
    ];

    for (const item of candidates) {
        if (typeof item === 'string' && item.trim().length > 0) {
            return item.trim();
        }
        if (typeof item === 'object' && item !== null) {
            const subText = item.text || item.caption || item.title || item.desc;
            if (typeof subText === 'string' && subText.trim().length > 0) {
                return subText.trim();
            }
        }
    }
    return "";
};

// Primary: fxtwitter returns ALL media in a post (photo / video / gif)
const fetchAllMedia = async (url) => {
    const id = getTweetId(url);
    if (!id) throw new Error('No tweet ID found in URL');

    const res = await axios.get(`https://api.fxtwitter.com/i/status/${id}`, {
        timeout: 12000,
        headers: { 'User-Agent': 'Mozilla/5.0' }
    });

    const tweet = res.data?.tweet;
    const media = tweet?.media?.all || [];
    if (!media.length) throw new Error('No media found');

    return {
        caption: (tweet.text || '').trim(),
        items: media
            .filter((m) => m?.url)
            .map((m) => ({ type: m.type, url: m.url })) // photo | video | gif
    };
};

// Fallback: your old single-media APIs
const oldDownloadTwitter = async (url) => {
    const fallbackApis = [
        `https://api.ryzendesu.vip/api/downloader/twitter?url=${encodeURIComponent(url)}`,
        `https://api.siputzx.my.id/api/d/twitter?url=${encodeURIComponent(url)}`,
        `https://api.vreden.web.id/api/twitter?url=${encodeURIComponent(url)}`,
        `https://api.nexray.web.id/downloader/twitter?url=${encodeURIComponent(url)}`
    ];

    for (const api of fallbackApis) {
        try {
            const res = await axios.get(api, { timeout: 12000, headers: { 'User-Agent': 'Mozilla/5.0' } });
            const d = res.data?.data || res.data?.result || res.data;
            let candidate = d?.video_hd || d?.hd || d?.video_sd || d?.sd || d?.video || d?.url || d?.download_url;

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
                const tweetCaption = extractCaption(res.data);
                return {
                    url: candidate,
                    caption: tweetCaption
                };
            }
        } catch (e) {}
    }
    throw new Error("All Twitter API endpoints failed to fetch video.");
};

const downloadTwitter = async (url) => {
    try {
        return await fetchAllMedia(url);
    } catch (e) {
        const single = await oldDownloadTwitter(url);
        return {
            caption: single.caption,
            items: [{ type: 'video', url: single.url }]
        };
    }
};

const runTwitter = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const quoteOption = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const prefixStr = PREFIX || prefix || '.';
    const rawUrl = getUrl(param, args, msg);

    if (!rawUrl) {
        return await sock.sendMessage(
            chatJid,
            { text: line(`(￢_￢) Give me a valid Twitter/X URL.\nUsage: ${prefixStr}twitter <url>\nOr reply to a message containing a link.`) },
            quoteOption
        );
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});
    }

    try {
        const { items, caption: tweetText } = await downloadTwitter(rawUrl);
        const toSend = items.slice(0, MAX_ITEMS);
        const finalCaption = tweetText ? `${tweetText}\n\n${SUCCESS_FOOTER}` : SUCCESS_FOOTER;

        let sent = 0;

        for (let i = 0; i < toSend.length; i++) {
            const item = toSend[i];
            // Caption only on the first item so the text/footer isn't spammed
            const cap = i === 0 ? finalCaption : '';

            try {
                if (item.type === 'photo') {
                    await sock.sendMessage(
                        chatJid,
                        { image: { url: item.url }, caption: cap },
                        quoteOption
                    );
                } else {
                    await sock.sendMessage(
                        chatJid,
                        {
                            video: { url: item.url },
                            mimetype: 'video/mp4',
                            gifPlayback: item.type === 'gif', // X gifs are mp4s; this makes them loop
                            caption: cap
                        },
                        quoteOption
                    );
                }
                sent++;
            } catch (sendErr) {
                console.error(`twitter send error (item ${i + 1}):`, sendErr.message);
            }

            if (i < toSend.length - 1) await sleep(SEND_DELAY_MS);
        }

        if (sent === 0) throw new Error('Failed to send any media.');

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error(`twitter download error:`, err.message);

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

        await sock.sendMessage(
            chatJid,
            { text: line('(╥﹏╥) Couldn\'t download that Twitter/X video. Try again.') },
            quoteOption
        );
    }
};

module.exports = {
    name: 'twitter',
    aliases: ['x', 'twt'],
    category: 'downloader',
    description: 'Downloads video, gifs or images from a Twitter/X link (supports multiple media per post).',
    enabled: true,
    exec: async (ctx) => runTwitter(ctx),
    execute: async (ctx) => runTwitter(ctx),
    _internals: { downloadTwitter, getUrl }   // used by plugins/xsticker.js
};
