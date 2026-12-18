const { line } = require('../utils/ui');
const mediaIn = require('../utils/mediaIn');
const { upload } = require('../utils/publicUpload');
const reverse = require('../utils/reverseImage');

/** .lens — reply to a picture (or sticker / video) and get where it comes from. */
const run = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const p = PREFIX || prefix || '.';
    const react = t => msg?.key ? sock.sendMessage(chat, { react: { text: t, key: msg.key } }).catch(() => {}) : null;

    const found = mediaIn.findMedia(msg, ['image', 'sticker', 'video']);
    if (!found) return msg.reply(line(`(￢_￢) Reply to a picture with ${p}lens and I'll look for where it comes from.`));
    if (!process.env.SERPAPI_KEY && !process.env.SAUCENAO_KEY) {
        // trace.moe still works without keys, so carry on, but tell the owner once what is missing
        console.log('[lens] SERPAPI_KEY is not set: only anime-screenshot search (trace.moe) is available');
    }

    await react('⏳');
    try {
        const raw = await mediaIn.download(found.node, found.kind);
        const jpg = await mediaIn.toJpeg(raw, found.kind);
        const url = await upload(jpg, { name: 'lens.jpg', mime: 'image/jpeg' });
        const res = await reverse.find(url);
        const text = reverse.format(res);
        if (!text) {
            await react('🤷');
            const why = process.env.SERPAPI_KEY ? '' : `\n(Whole-web search is off: the owner needs to set SERPAPI_KEY.)`;
            return msg.reply(line(`(・_・;) I couldn't find a source for that one.${why}`));
        }
        await react('✅');
        return msg.reply(line(text));
    } catch (e) {
        console.error('[lens] failed:', e.message);
        await react('❌');
        return msg.reply(line(`(╥﹏╥) Couldn't search that picture. Try again in a bit.`));
    }
};

module.exports = {
    name: 'lens',
    aliases: ['source', 'reverse', 'whereis'],
    category: 'tools',
    description: 'Reply to a picture to find where it comes from (reverse image search: whole web, plus art and anime sources).',
    enabled: true,
    exec: run,
    execute: run
};
