const { line, FOOTER } = require('../utils/ui');
const axios = require('axios');
const ts = require('../utils/tiktokSearch');
const { registerPick } = require('../utils/pendingPicks');

const MAX_BYTES = 60 * 1024 * 1024;


/** Download one search result and send it as a video (used by "reply with a number" and by ".ttsearch <n>"). */
async function sendVideo(sock, msg, chat, item) {
    const react = t => msg?.key ? sock.sendMessage(chat, { react: { text: t, key: msg.key } }).catch(() => {}) : null;
    await react('⏳');
    try {
        const urls = [item.hd, item.url].filter(Boolean);
        let buf = null, lastErr;
        for (const u of urls) {
            try {
                const r = await axios.get(u, { responseType: 'arraybuffer', timeout: 60000, maxContentLength: MAX_BYTES, maxBodyLength: MAX_BYTES, headers: ts.downloadHeaders(u) });
                buf = Buffer.from(r.data); if (buf.length > 10000) break;
            } catch (e) { lastErr = e; }
        }
        if (!buf || buf.length < 10000) throw lastErr || new Error('empty download');
        await msg.reply({ video: buf, mimetype: 'video/mp4', caption: `${item.title ? item.title.slice(0, 200) + '\n' : ''}@${item.author}\n${FOOTER}` });
        return react('✅');
    } catch (e) {
        console.error('[ttsearch] download failed:', e.message);
        await react('❌');
        return msg.reply(line(`(╥﹏╥) Couldn't download that one. Try another number.`));
    }
}

/** .ttsearch <words>  -> numbered results;  .ttsearch <number>  -> sends that video. */
const run = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const p = PREFIX || prefix || '.';
    const text = (param || (Array.isArray(args) ? args.join(' ') : '') || '').trim();
    const key = `${chat}|${msg.sender || msg.senderRaw}`;
    const react = t => msg?.key ? sock.sendMessage(chat, { react: { text: t, key: msg.key } }).catch(() => {}) : null;

    if (!text) return msg.reply(line(`(・∀・) Search TikTok by words.\n${p}ttsearch funny cats\nThen reply to the list with a number to get that video.`));

    if (/^\d{1,2}$/.test(text)) {                                       // a pick from the last list
        const item = ts.recall(key, Number(text));
        if (!item) return msg.reply(line(`(・_・;) I don't have that one. Search first: ${p}ttsearch <words>, then pick a number from the list.`));
        return sendVideo(sock, msg, chat, item);
    }

    await react('🔎');
    try {
        const results = await ts.search(text, { count: 8 });
        if (!results.length) { await react('🤷'); return msg.reply(line(`(・_・;) No TikTok videos found for "${text}".`)); }
        ts.remember(key, results);
        await react('✅');
        const sent = await msg.reply(line(ts.format(text, results)));
        // reply to the list with a number to get that video (same as .video)
        registerPick(chat, sent?.key?.id, {
            owners: [msg.sender, msg.senderRaw],
            count: results.length,
            onPick: (n, replyMsg) => sendVideo(sock, replyMsg, chat, results[n - 1])
        });
        return sent;
    } catch (e) {
        console.error('[ttsearch] failed:', e.message);
        await react('❌');
        return msg.reply(line(e.kind === 'ratelimit'
            ? '(・_・;) TikTok search is rate limited right now (it\'s a free service). Try again in a minute.'
            : '(╥﹏╥) TikTok search isn\'t answering right now. Try again later.'));
    }
};

module.exports = {
    name: 'ttsearch',
    aliases: ['tiktoksearch', 'ttfind', 'tiktoks'],
    category: 'downloader',
    description: 'Search TikTok by keywords (free community search), then pick a result number to download it.',
    cooldown: 4,
    enabled: false,        // off for now: tikwm's bot check blocks the server (and Cloudflare Workers)
    exec: run,
    execute: run
};
