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

/** .x-s auto [on|off] — Twitter/X links sent in this group turn into stickers on their own. */
async function autoSwitch({ sock, msg, chatJid, args, p }) {
    const groupStore = require('../services/groupStore');
    const reply = t => sock.sendMessage(chatJid, { text: line(t) }, { quoted: msg });
    if (!msg.isGroup) return reply('(￢_￢) .x-s auto works in groups only.');
    const choice = String(args[1] || '').toLowerCase();
    const on = groupStore.getXsAuto(chatJid), dlOn = groupStore.getAutoDownload(chatJid);
    if (choice !== 'on' && choice !== 'off') {
        return reply(`🐦 *x-s auto:* ${on ? 'ON' : 'OFF'}${dlOn ? '  (auto-download is ON here, turn it off first)' : ''}\nWhen ON, every Twitter/X link sent in this group becomes stickers automatically.\n${p}x-s auto on / ${p}x-s auto off`);
    }
    const { isOwner } = require('../utils/permissions');
    const { isGroupAdmin } = require('../utils/permissions');
    const allowed = msg.fromMe || isOwner(msg.sender) || await isGroupAdmin(sock, msg.from, msg.sender);
    if (!allowed) return reply('❌ Only the bot owner or group admins can toggle this.');
    if (choice === 'on' && dlOn) return reply(`❌ Auto-download is ON in this group, so it would grab the links itself. Turn it off first with ${p}dl off, then ${p}x-s auto on.`);
    groupStore.setXsAuto(chatJid, choice === 'on');
    return reply(`🐦 x-s auto is now *${choice.toUpperCase()}* in this group.${choice === 'on' ? ' Twitter/X links become stickers on their own.' : ''}`);
}

const run = async ({ sock, msg, remoteJid, param, args, commandName, command, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;
    const quote = (msg && msg.key && msg.message) ? { quoted: msg } : {};
    const p = PREFIX || prefix || '.';
    const name = String(commandName || command || '').toLowerCase();
    if (/^auto$/i.test(String(args?.[0] || param || '').trim().split(/\s+/)[0])) return autoSwitch({ sock, msg, chatJid, args: Array.isArray(args) ? args : String(param || '').split(/\s+/), p });
    const wordList = (param || (Array.isArray(args) ? args.join(' ') : '')).toLowerCase().split(/\s+/).filter(w => !/^https?:/.test(w));
    const dir = parseCropDir(wordList);
    const crop = /c$/.test(name) || wordList.includes('crop') || !!dir;      // x-sc / xsc, or "crop" / a direction

    const url = twitter().getUrl(param, args, msg);
    if (!url) {
        return sock.sendMessage(chatJid, { text: line(`(￢_￢) Give me a Twitter/X link.\n${p}x-s <link>  — every photo, video or GIF in the post as stickers\n${p}x-sc <link> [up|down|left|right]  — same, cropped square\nOr reply to a message that has the link.\n${p}x-s auto on|off  — every Twitter/X link in the group becomes stickers (auto-download must be off)`) }, quote);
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
    description: 'Twitter/X post straight to stickers (.x-s), or cropped square (.x-sc). Too big? It shrinks itself. .x-s auto on|off: every Twitter/X link in the group becomes stickers (autodl must be off).',
    enabled: true,
    exec: async ctx => run(ctx),
    execute: async ctx => run(ctx),
    _internals: { run, autoSwitch }
};
