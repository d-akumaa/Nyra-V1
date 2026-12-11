const { line } = require('../utils/ui');
const axios = require('axios');


const runLyrics = async ({ sock, msg, args, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';
    const songQuery = args.join(' ').trim();

    if (!songQuery) {
        return await msg.reply(line(`(￢_￢) Give me a song title, baka.\nUsage: ${prefixStr}lyrics <song title>`));
    }

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '🎵', key: msg.key } }).catch(() => {});
    }

    try {
        const searchRes = await axios.get(`https://lrclib.net/api/search?q=${encodeURIComponent(songQuery)}`, {
            headers: { 'User-Agent': 'NyraBot (https://github.com/AkumaZero)' }
        });

        const tracks = searchRes.data;

        if (!tracks || tracks.length === 0) {
            return await msg.reply(line(`(・_・;) No lyrics found for **"${songQuery}"**.`));
        }

        const track = tracks[0];
        const lyricsText = track.plainLyrics || track.syncedLyrics;

        if (!lyricsText) {
            return await msg.reply(line(`(・_・;) Found **"${track.trackName}"** by ${track.artistName}, but no lyrics were available.`));
        }

        const formattedLyrics = lyricsText.length > 3900
            ? lyricsText.slice(0, 3900) + '\n\n*(Lyrics truncated due to length...)*'
            : lyricsText;

        const header = `『 ʟʏʀɪᴄꜱ : ${track.trackName.toUpperCase()} 』\n👤 **Artist:** ${track.artistName}\n\n`;

        await msg.reply(line(header + formattedLyrics));

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }

    } catch (err) {
        console.error('Lyrics Plugin Error:', err);
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await msg.reply(line('(╥﹏╥) Something went wrong fetching those lyrics. Try again later.'));
    }
};

module.exports = {
    name: 'lyrics',
    aliases: ['lyric', 'lyriics'],
    category: 'tools',
    description: 'Searches and returns song lyrics.',
    tool: {
        natural: true, fast: true, needs: 'text',
        usage: 'lyrics <song name or artist>',
        does: 'finds the lyrics of a song',
        keywords: ['lyric', 'words to']
    },
    cooldown: 5,
    enabled: true,

    exec: async (ctx) => runLyrics(ctx),
    execute: async (ctx) => runLyrics(ctx)
};
