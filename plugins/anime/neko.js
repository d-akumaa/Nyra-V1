const { line, FOOTER } = require('../../utils/ui');
const axios = require('axios');


async function fetchNekosiaUrl() {
    const res = await axios.get('https://api.nekosia.cat/api/v1/images/catgirl', {
        params: { rating: 'safe' },
        timeout: 12000
    });
    const url = res.data?.image?.original?.url || res.data?.image?.compressed?.url;
    if (!url) throw new Error('nekosia.cat returned no url');
    return url;
}

const runNeko = async ({ sock, msg, remoteJid }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '🐱', key: msg.key } }).catch(() => {});
    }

    try {
        const imageUrl = await fetchNekosiaUrl();
        await msg.reply({
            image: { url: imageUrl },
            caption: FOOTER
        });
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error('neko error:', err.message || err);
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await msg.reply(line("(╥﹏╥) Couldn't fetch an image right now. Try again in a moment."));
    }
};

module.exports = {
    name: 'neko',
    aliases: [],
    category: 'anime',
    description: 'Sends a random SFW catgirl/neko image.',
    cooldown: 5,
    enabled: true,

    exec: runNeko,
    execute: runNeko
};
