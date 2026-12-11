const { line, FOOTER } = require('../../utils/ui');
const axios = require('axios');
const { searchImageBuffer, isValidImageBuffer } = require('../../utils/animeImages');

// Sources tried in random order; `.husbando <name>` uses an image search instead.
async function nekosBestHusbando() {
    const res = await axios.get('https://nekos.best/api/v2/husbando', {
        timeout: 12000, headers: { 'User-Agent': 'NYRA-WhatsApp-Bot/1.0' }
    });
    const url = res.data?.results?.[0]?.url;
    if (!url) throw new Error('nekos.best returned no url');
    return url;
}

async function waifuImHusbando() {
    const res = await axios.get('https://api.waifu.im/images', {
        params: { included_tags: 'husbando', is_nsfw: 'false' }, timeout: 12000
    });
    const url = res.data?.items?.[0]?.url || res.data?.images?.[0]?.url;
    if (!url) throw new Error('waifu.im returned no url');
    return url;
}

async function randomHusbando() {
    const sources = [nekosBestHusbando, waifuImHusbando].sort(() => Math.random() - 0.5);
    for (const fn of sources) {
        try {
            const url = await fn();
            const img = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000 });
            const buf = Buffer.from(img.data);
            if (isValidImageBuffer(buf)) return buf;
        } catch (_) { /* next source */ }
    }
    // last resort: an image search
    return searchImageBuffer('anime husbando handsome male character', '');
}

const run = async ({ sock, msg, remoteJid, args }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;
    const term = args && args.length ? args.join(' ').trim() : '';
    const react = t => msg?.key?.id && sock.sendMessage(chatJid, { react: { text: t, key: msg.key } }).catch(() => {});

    await react('🎴');
    try {
        const buffer = term ? await searchImageBuffer('anime husbando male', term) : await randomHusbando();
        await msg.reply({ image: buffer, mimetype: 'image/jpeg', caption: FOOTER });
        await react('✅');
    } catch (err) {
        console.error('husbando error:', err.message || err);
        await react('❌');
        await msg.reply(line("(╥﹏╥) Couldn't fetch an image right now. Try again in a moment."));
    }
};

module.exports = {
    name: 'husbando',
    aliases: ['husband', 'hubby'],
    category: 'anime',
    description: 'Sends a random anime husbando image, or a themed one when you name a character.',
    cooldown: 5,
    enabled: true,
    exec: run,
    execute: run
};
