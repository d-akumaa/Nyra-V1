const { line, FOOTER } = require('../../utils/ui');
const axios = require('axios');
const { searchImageBuffer } = require('../../utils/animeImages');


async function fetchWaifuImUrl() {
    const res = await axios.get('https://api.waifu.im/images', {
        params: { included_tags: 'waifu', is_nsfw: 'false' },
        timeout: 12000
    });
    const url = res.data?.items?.[0]?.url || res.data?.images?.[0]?.url;
    if (!url) throw new Error('waifu.im returned no url');
    return url;
}

async function fetchNekosBestWaifuUrl() {
    const res = await axios.get('https://nekos.best/api/v2/waifu', {
        timeout: 12000,
        headers: { 'User-Agent': 'NYRA-WhatsApp-Bot/1.0' }
    });
    const url = res.data?.results?.[0]?.url;
    if (!url) throw new Error('nekos.best returned no url');
    return url;
}

async function fetchRandomWaifuUrl() {
    const sources = [fetchWaifuImUrl, fetchNekosBestWaifuUrl];

    const shuffled = sources
        .map(s => ({ s, sort: Math.random() }))
        .sort((a, b) => a.sort - b.sort)
        .map(({ s }) => s);

    let lastErr;
    for (const fn of shuffled) {
        try {
            return await fn();
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr;
}

const runWaifu = async ({ sock, msg, remoteJid, args }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const searchTerm = args && args.length ? args.join(' ').trim() : '';

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '🎴', key: msg.key } }).catch(() => {});
    }

    try {
        if (searchTerm) {
            const buffer = await searchImageBuffer('waifu', searchTerm);
            await msg.reply({
                image: buffer,
                mimetype: 'image/jpeg',
                caption: FOOTER
            });
        } else {
            const imageUrl = await fetchRandomWaifuUrl();
            await msg.reply({
                image: { url: imageUrl },
                caption: FOOTER
            });
        }

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error('waifu error:', err.message || err);
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await msg.reply(line("(╥﹏╥) Couldn't fetch an image right now. Try again in a moment."));
    }
};

module.exports = {
    name: 'waifu',
    aliases: [],
    category: 'anime',
    description: 'Sends a random anime waifu image, or a themed one when you name a character or style.',
    cooldown: 5,
    enabled: true,

    exec: runWaifu,
    execute: runWaifu
};
