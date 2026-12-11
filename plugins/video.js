const { line, FOOTER } = require('../utils/ui');
const yts = require('yt-search');
const axios = require('axios');
const { resolveYoutubeDownloadCandidates } = require('../utils/ytDownload');
const { registerPick } = require('../utils/pendingPicks');
const ytdlp = require('../utils/ytdlp');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;

const MAX_BYTES = 100 * 1024 * 1024;   // hard cap on download size
const INLINE_LIMIT_MB = 16;            // above this, send as a document
const MAX_SEARCH_RESULTS = 20;         // how many results to list
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';


async function fetchVideoBuffer(url) {
    const host = new URL(url).host;
    const headers = { 'User-Agent': UA, 'Accept': '*/*' };

    // Only googlevideo links want a YouTube referer; API-hosted links don't
    if (host.includes('googlevideo.com')) {
        headers['Referer'] = 'https://www.youtube.com/';
    }

    try {
        const res = await axios.get(url, {
            responseType: 'arraybuffer',
            timeout: 120000,
            maxContentLength: MAX_BYTES,
            maxBodyLength: Infinity,
            headers
        });
        const buf = Buffer.from(res.data);
        if (buf.length < 10 * 1024) {
            throw new Error(`Response too small (${buf.length} bytes), probably not a video`);
        }
        return buf;
    } catch (err) {
        const body = err.response?.data
            ? Buffer.from(err.response.data).toString().slice(0, 200)
            : '';
        console.error(`[video] download failed: host=${host} status=${err.response?.status || '-'} msg=${err.message} body=${body}`);
        throw err;
    }
}

function compactViews(n) {
    n = Number(n);
    if (!Number.isFinite(n)) return '? views';
    const f = (v, u) => `${(Math.round(v * 10) / 10).toString().replace(/\.0$/, '')}${u} views`;
    if (n >= 1e9) return f(n / 1e9, 'B');
    if (n >= 1e6) return f(n / 1e6, 'M');
    if (n >= 1e3) return f(n / 1e3, 'K');
    return `${n} views`;
}

const clip = (t, max = 100) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t; };

/** Downloads one chosen video and sends it as a reply to `msg`. */
async function downloadAndSend(sock, msg, video) {
    const jid = msg.from || msg.key?.remoteJid;
    if (msg?.key?.id) await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    try {
        let buffer = null;
        let resolvedTitle = null;

        // 1) yt-dlp: the reliable path
        try {
            const r = await ytdlp.downloadVideo(video.url, { maxBytes: MAX_BYTES });
            buffer = r.buffer;
            resolvedTitle = r.title;
            console.log('[video] success via yt-dlp');
        } catch (err) {
            console.error(`[video] yt-dlp failed (${err.kind || 'error'}): ${err.message}`);
            if (err.kind === 'toolarge') {
                if (msg?.key?.id) await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
                return await msg.reply(line("(＞﹏＜) That video is too big to send. Try a shorter one."));
            }
            if (err.kind === 'unavailable') {
                if (msg?.key?.id) await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
                return await msg.reply(line("(╥﹏╥) YouTube says that video isn't available (private, removed, age/region-locked). Pick another."));
            }
        }

        // 2) fallback: try EVERY download API's link for this video until one works
        if (!buffer) for await (const resolved of resolveYoutubeDownloadCandidates(video.url)) {
            try {
                buffer = await fetchVideoBuffer(resolved.videoUrl);
                resolvedTitle = resolved.title;
                console.log(`[video] success via ${resolved.source}`);
                break;
            } catch (_) {
                // already logged in fetchVideoBuffer; try the next API
            }
        }
        if (!buffer) throw new Error('Every download API link was rejected.');

        const title = resolvedTitle || video.title;
        const caption = [
            title,
            '',
            `👤 ${video.author?.name || 'Unknown'}  •  ⏱️ ${video.timestamp || '?'}  •  👁️ ${video.views?.toLocaleString?.() || '?'}`,
            '',
            SUCCESS_FOOTER
        ].join('\n');

        const sizeMB = buffer.length / (1024 * 1024);
        const payload = sizeMB <= INLINE_LIMIT_MB
            ? { video: buffer, mimetype: 'video/mp4', caption }
            : {
                document: buffer,
                mimetype: 'video/mp4',
                fileName: `${title.replace(/[\\/:*?"<>|]/g, '').slice(0, 80)}.mp4`,
                caption
            };

        await msg.reply(payload);
        if (msg?.key?.id) await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('[video] error:', err.message || err);
        if (msg?.key?.id) await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await msg.reply(line("(╥﹏╥) Couldn't fetch that one. Reply with another number, or try different words."));
    }
}

const YT_ID = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})/i;

const runVideo = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const jid = remoteJid || msg.from || msg.key?.remoteJid;
    const pref = prefix || PREFIX || '.';
    const query = (param || (Array.isArray(args) ? args.join(' ') : '') || '').trim();

    if (!query) {
        return await msg.reply(line(
            `(￢_￢) Give me something to search for.\nUsage: ${pref}video <search terms>\nThen reply to the list with a number to get that video.`
        ));
    }

    if (msg?.key?.id) {
        await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    try {
        // A direct YouTube link skips the list.
        const idMatch = query.match(YT_ID);
        if (idMatch) {
            const v = await yts({ videoId: idMatch[1] }).catch(() => null);
            const video = v?.videoId
                ? { ...v, url: `https://www.youtube.com/watch?v=${v.videoId}` }
                : { title: 'YouTube video', url: `https://www.youtube.com/watch?v=${idMatch[1]}` };
            return await downloadAndSend(sock, msg, video);
        }

        let results = [];
        try {
            results = ((await yts(query))?.videos || []).slice(0, MAX_SEARCH_RESULTS);
        } catch (e) {
            console.error('[video] yt-search failed:', e.message);
        }
        if (!results.length) {
            results = await ytdlp.search(query, MAX_SEARCH_RESULTS).catch(() => []);
        }
        if (!results.length) throw new Error('No search results found.');

        const body = results.map((v, i) => [
            `${i + 1} - ${clip(v.title)}`,
            `duration : ${v.timestamp || '?'}`,
            `views : ${compactViews(v.views)}`
        ].join('\n')).join('\n\n');

        const sent = await msg.reply(
            `Searched ${query}\nFound ${results.length} results\n\n${body}\n\n↩️ Reply to this message with a number to download it.\n\n${FOOTER}`
        );

        registerPick(jid, sent?.key?.id, {
            owners: [msg.sender, msg.senderRaw],
            count: results.length,
            onPick: (n, replyMsg) => downloadAndSend(sock, replyMsg, results[n - 1])
        });

        if (msg?.key?.id) await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('[video] error:', err.message || err);
        if (msg?.key?.id) await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await msg.reply(line("(╥﹏╥) Couldn't find anything for that. Try different words."));
    }
};

module.exports = {
    name: 'video',
    aliases: ['vid', 'ytplay'],
    category: 'downloader',
    description: 'Searches YouTube, lists the results, and downloads the one you reply to with its number.',
    tool: {
        natural: true, needs: 'text',
        usage: 'video <what to search for>',
        does: 'searches YouTube and lists videos they can pick to download',
        keywords: ['clip', 'watch']
    },
    enabled: true,

    exec: runVideo,
    execute: runVideo
};
