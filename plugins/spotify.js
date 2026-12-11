const { line } = require('../utils/ui');
const axios = require('axios');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


const getUrl = (param, args, msg) => {
    let raw = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();

    if (!raw) {
        raw = msg?.quoted?.body || '';
    }

    if (!raw) return null;

    const pattern = /https?:\/\/(?:www\.)?open\.spotify\.com\/[^\s]+/i;
    const match = raw.match(pattern) || raw.match(/https?:\/\/[^\s]+/i);
    return match ? match[0] : null;
};

const downloadSpotify = async (url) => {
    const fallbackApis = [
        `https://api.siputzx.my.id/api/d/spotify?url=${encodeURIComponent(url)}`,
        `https://api.ryzendesu.vip/api/downloader/spotify?url=${encodeURIComponent(url)}`,
        `https://api.vreden.web.id/api/spotify?url=${encodeURIComponent(url)}`,
        `https://api.nexray.web.id/downloader/spotify?url=${encodeURIComponent(url)}`
    ];

    for (const api of fallbackApis) {
        try {
            const res = await axios.get(api, { timeout: 15000, headers: { 'User-Agent': 'Mozilla/5.0' } });
            const d = res.data?.data || res.data?.result || res.data;

            let downloadUrl = d?.url || d?.download_url || d?.audio || d?.link;
            let title = d?.title || d?.name || d?.trackName || 'Audio Track';
            let artist = d?.artist || d?.artists || '';

            if (typeof downloadUrl === 'string' && downloadUrl.startsWith('http')) {
                return {
                    url: downloadUrl,
                    title: title,
                    artist: artist
                };
            }
        } catch (e) {}
    }
    throw new Error("All Spotify API endpoints failed to fetch audio.");
};

const runSpotify = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const quoteOption = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const prefixStr = PREFIX || prefix || '.';
    const rawUrl = getUrl(param, args, msg);

    if (!rawUrl) {
        return await sock.sendMessage(
            chatJid,
            { text: line(`(￢_￢) Give me a valid Spotify track URL.\nUsage: ${prefixStr}spotify <url>\nOr reply to a message containing a Spotify link.`) },
            quoteOption
        );
    }

    if (rawUrl.includes('/playlist/') || rawUrl.includes('/album/')) {
        return await sock.sendMessage(
            chatJid,
            { text: line(`(・_・;) Full playlists and albums aren't supported, to keep the chat from getting spammed.\nPlease provide an individual track link instead.`) },
            quoteOption
        );
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});
    }

    try {
        const { url: audioUrl, title, artist } = await downloadSpotify(rawUrl);
        const artistStr = artist ? `by ${typeof artist === 'string' ? artist : artist.join(', ')}` : '';
        const caption = `🎵 *${title}* ${artistStr}\n\n${SUCCESS_FOOTER}`;

        await sock.sendMessage(
            chatJid,
            {
                audio: { url: audioUrl },
                mimetype: 'audio/mpeg',
                ptt: false,
                caption: caption
            },
            quoteOption
        );

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error(`spotify download error:`, err.message);

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

        await sock.sendMessage(
            chatJid,
            { text: line('(╥﹏╥) Couldn\'t download that Spotify track. Try again later.') },
            quoteOption
        );
    }
};

module.exports = {
    name: 'spotify',
    aliases: ['splay', 'spotifydl'],
    category: 'downloader',
    description: 'Downloads a single track from a Spotify link.',
    tool: {
        natural: true, fast: true, needs: 'text',
        usage: 'spotify <spotify track link>',
        does: 'downloads a Spotify track from its link',
        keywords: []
    },
    enabled: true,
    exec: async (ctx) => runSpotify(ctx),
    execute: async (ctx) => runSpotify(ctx)
};
