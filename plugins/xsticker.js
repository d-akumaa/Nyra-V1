const { line } = require('../utils/ui');
const axios = require('axios');
const { toSticker } = require('../utils/mediaSticker');
const { parseCropDir } = require('../utils/cropDir');
const { PACKNAME, authorFor } = require('../utils/stickerMeta');

/**
 * .x-s <twitter/x link>   every photo / video / GIF in the post, straight to stickers
 * .x-sc <link> [up|down|left|right]   the same, cropped to a square
 * Too big for a sticker? It is shrunk step by step (like .sl and lower) instead of failing.
 */
const MAX_ITEMS = 6;
const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024;
const SEND_DELAY_MS = 500;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const twitter = () => require('./twitter')._internals;

async function fetchBuffer(url) {
    const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 60000, maxRedirects: 8,
        maxContentLength: MAX_DOWNLOAD_BYTES, maxBodyLength: MAX_DOWNLOAD_BYTES, headers: { 'User-Agent': 'Mozilla/5.0' } });
    return Buffer.from(r.data);
}

const run = async ({ sock, msg, remoteJid, param, args, commandName, command, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;
    const quote = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const p = PREFIX || prefix || '.';
    const name = String(commandName || command || '').toLowerCase();
    const wordList = (param || (Array.isArray(args) ? args.join(' ') : '')).toLowerCase().split(/\s+/).filter(w => !/^https?:/.test(w));
    const dir = parseCropDir(wordList);
    const crop = /c$/.test(name) || wordList.includes('crop') || !!dir;      // x-sc / xsc, or "crop" / a direction

    const url = twitter().getUrl(param, args, msg);
    if (!url) {
        return sock.sendMessage(chatJid, { text: line(`(￢_￢) Give me a Twitter/X link.\n${p}x-s <link>  — every photo, video or GIF in the post as stickers\n${p}x-sc <link> [up|down|left|right]  — same, cropped square\nOr reply to a message that has the link.`) }, quote);
    }
    if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    try {
        const { addMetadata } = require('./sticker');
        const sender = msg?.sender;
        const settings = global.userStickerSettings && global.userStickerSettings.get(sender);
        const packname = settings?.packname || PACKNAME;
        const author = settings?.author || authorFor(msg);

        const { items } = await twitter().downloadTwitter(url);
        let sent = 0, shrunk = 0;
        const list = items.slice(0, MAX_ITEMS);
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            try {
                const kind = item.type === 'photo' ? 'photo' : item.type === 'gif' ? 'gif' : 'video';
                const raw = await fetchBuffer(item.url);
                const made = await toSticker(raw, { kind, crop, dir });
                if (made.shrunk) shrunk++;
                const finished = await addMetadata(made.buffer, packname, author);
                await sock.sendMessage(chatJid, { sticker: finished }, quote);
                sent++;
            } catch (e) {
                console.error(`[x-s] item ${i + 1} failed: ${e.message}`);
            }
            if (i < list.length - 1) await sleep(SEND_DELAY_MS);
        }
        if (!sent) throw new Error('no sticker could be made');
        if (shrunk) console.log(`[x-s] ${shrunk} of ${sent} sticker(s) were shrunk to fit`);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('[x-s] error:', err.message);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(chatJid, { text: line('(╥﹏╥) Couldn\'t turn that post into stickers. Check the link and try again.') }, quote);
    }
};

module.exports = {
    name: 'x-s',
    aliases: ['xs', 'x-sc', 'xsc', 'twts', 'twtsc'],
    command: ['x-s', 'xs', 'x-sc', 'xsc'],
    category: 'downloader',
    description: 'Twitter/X post straight to stickers (.x-s), or cropped square (.x-sc). Too big? It shrinks itself to fit.',
    enabled: true,
    exec: async ctx => run(ctx),
    execute: async ctx => run(ctx),
    _internals: { run }
};
