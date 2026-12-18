const { line } = require('../utils/ui');
const mediaIn = require('../utils/mediaIn');
const songId = require('../utils/songId');
const audioSticker = require('../utils/audioSticker');

/** .shazam — reply to an audio, voice note or video and name the song. */
const run = async ({ sock, msg, remoteJid, PREFIX, prefix }) => {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const p = PREFIX || prefix || '.';
    const react = t => msg?.key ? sock.sendMessage(chat, { react: { text: t, key: msg.key } }).catch(() => {}) : null;

    const found = mediaIn.findMedia(msg, ['audio', 'video', 'sticker']);
    let node = found?.node, kind = found?.kind;
    if (found?.kind === 'sticker') {            // only sound stickers carry audio
        node = audioSticker.audioFor(found.node); kind = 'audio';
    }
    if (!node) return msg.reply(line(`(￢_￢) Reply to a song, voice note or video with ${p}shazam and I'll name the track.`));
    if (!process.env.AUDD_API_TOKEN) return msg.reply(line(`(・_・;) Song search isn't set up yet. The owner needs to add AUDD_API_TOKEN.`));

    await react('⏳');
    try {
        const raw = kind === 'audio' && found.kind === 'sticker' ? await audioSticker.downloadAudio(node) : await mediaIn.download(node, kind);
        const clip = await mediaIn.toClip(raw);
        const song = await songId.identify(clip);
        if (!song) { await react('🤷'); return msg.reply(line(`(・_・;) I couldn't recognise that. Try a clearer part with less talking over it.`)); }
        await react('🎶');
        const meta = [song.album, song.year].filter(Boolean).join(' · ');
        return msg.reply(line(`*${song.title}*\n${song.artist}${meta ? `\n${meta}` : ''}${song.links.length ? `\n\n${song.links.join('\n')}` : ''}\n\nGrab it: ${p}play ${song.artist} ${song.title}`));
    } catch (e) {
        console.error('[shazam] failed:', e.message);
        await react('❌');
        return msg.reply(line(`(╥﹏╥) Couldn't identify that. Try again in a bit.`));
    }
};

module.exports = {
    name: 'shazam',
    aliases: ['shazan', 'whatsong', 'songid', 'identify'],
    category: 'tools',
    description: 'Reply to an audio, voice note or video to find out which song it is.',
    enabled: true,
    exec: run,
    execute: run
};
