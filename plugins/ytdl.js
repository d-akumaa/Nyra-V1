const { line } = require('../utils/ui');
const { resolveYoutubeDownload } = require('../utils/ytDownload');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


const runYtdl = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const jid = remoteJid || msg.from || msg.key?.remoteJid;
    const pref = prefix || PREFIX || '.';

    let rawInput = (param || (Array.isArray(args) ? args.join(' ') : '') || '').trim();

    if (!rawInput) {
        const quotedText = msg?.quoted?.body || '';
        const match = quotedText.match(/https?:\/\/[^\s]+/);
        if (match) rawInput = match[0];
    }

    const urlMatch = rawInput ? rawInput.match(/https?:\/\/[^\s]+/) : null;
    const targetUrl = urlMatch ? urlMatch[0] : null;

    if (!targetUrl || !targetUrl.includes('youtu')) {
        if (msg?.key?.id) {
            await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        return await msg.reply(line(
            `(￢_￢) Give me a valid YouTube link.\nUsage: ${pref}ytdl <url>\nOr reply to a message containing a YouTube link.`
        ));
    }

    if (msg?.key?.id) {
        await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    try {
        const { videoUrl, title } = await resolveYoutubeDownload(targetUrl);

        await msg.reply({
            video: { url: videoUrl },
            caption: `${title}\n\n${SUCCESS_FOOTER}`
        });

        if (msg?.key?.id) {
            await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }

    } catch (err) {
        console.error('[ytdl] error:', err.message || err);

        if (msg?.key?.id) {
            await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }

        await msg.reply(line("(╥﹏╥) Couldn't download that video. Try again."));
    }
};

module.exports = {
    name: 'ytdl',
    description: 'Downloads a YouTube video as an MP4.',
    tool: {
        natural: true, fast: true, needs: 'text',
        usage: 'ytdl <youtube link>',
        does: 'downloads a YouTube link as a video',
        keywords: ['mp4']
    },
    category: 'downloader',
    aliases: ['ytv', 'youtube', 'ytmp4', 'youtubedl'],
    enabled: true,

    exec: runYtdl,
    execute: runYtdl
};
