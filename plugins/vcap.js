const { line, FOOTER } = require('../utils/ui');
const mediaIn = require('../utils/mediaIn');
const { captionVideo, MAX_SECONDS } = require('../utils/videoCaption');

const MAX_INPUT_BYTES = 40 * 1024 * 1024;

/** .vcap <text> — reply to a video or GIF; puts the text on a white banner on top (the Twitter meme look). */
const run = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const p = PREFIX || prefix || '.';
    const text = (param || (Array.isArray(args) ? args.join(' ') : '') || '').trim();
    const react = t => msg?.key ? sock.sendMessage(chat, { react: { text: t, key: msg.key } }).catch(() => {}) : null;

    const found = mediaIn.findMedia(msg, ['video']);
    if (!found) return msg.reply(line(`(・∀・) Reply to a video or GIF with your caption.\n${p}vcap when the wifi is bad\nClips longer than ${MAX_SECONDS}s are cut to the first ${MAX_SECONDS}s.`));
    if (!text) return msg.reply(line(`(￢_￢) You forgot the caption, baka.\n${p}vcap <text>`));
    if (Number(found.node.fileLength || 0) > MAX_INPUT_BYTES) return msg.reply(line('(・_・;) That file is too big for me. Send a smaller clip.'));

    await react('⏳');
    try {
        const raw = await mediaIn.download(found.node, 'video');
        const made = await captionVideo(raw, { text });
        await msg.reply({ video: made.buffer, mimetype: 'video/mp4', gifPlayback: !!found.node.gifPlayback,
            caption: made.trimmed ? `Trimmed to the first ${MAX_SECONDS}s.\n${FOOTER}` : FOOTER });
        await react('✅');
    } catch (e) {
        console.error('[vcap] failed:', e.message);
        await react('❌');
        await msg.reply(line('(╥﹏╥) Couldn\'t caption that video. Try a shorter clip.'));
    }
};

module.exports = {
    name: 'vcap',
    aliases: ['capv', 'vcaption', 'gcap', 'capgif'],
    category: 'image',
    description: `Adds a white caption banner on top of a replied video or GIF (Twitter meme style). Max ${MAX_SECONDS} seconds.`,
    cooldown: 10,
    enabled: true,
    exec: run,
    execute: run
};
