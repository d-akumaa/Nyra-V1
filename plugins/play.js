const { line } = require('../utils/ui');
const http = require('../utils/http'); // IPv4-only + DNS fallback (see utils/http.js)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { resolveYoutubeDownloadCandidates } = require('../utils/ytDownload');
const mirrors = require('../utils/mirrorHealth');
const ytdlp = require('../utils/ytdlp');
const playLinks = require('../utils/playLinks');
let ytdlCore;
try { ytdlCore = require('@distube/ytdl-core'); } catch (e) { ytdlCore = null; }
let ytSearch;
try {
    ytSearch = require('yt-search');
} catch (e) {
    ytSearch = null;
}

const MAX_AUDIO_BYTES = 40 * 1024 * 1024;   // refuse files bigger than this
const DOWNLOAD_TIMEOUT_MS = 60000;
const MAX_DURATION_SEC = 20 * 60;          // refuse videos longer than 20 minutes

const MAX_VIDEO_BYTES = 80 * 1024 * 1024;   // fallback path downloads the video, then extracts the sound
const FFMPEG_TIMEOUT_MS = 60000;

function run(bin, args) {
    return new Promise((resolve, reject) => {
        execFile(bin, args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) return reject(new Error(String(stderr || err.message).slice(-300)));
            resolve();
        });
    });
}

// Pull the audio track out of a downloaded video. Copying the AAC track is
// instant; re-encoding is the fallback if the container won't allow a copy.
async function extractAudio(videoBuffer) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-play-'));
    const input = path.join(dir, 'in.mp4');
    const output = path.join(dir, 'out.m4a');
    try {
        fs.writeFileSync(input, videoBuffer);
        try {
            await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-c:a', 'copy', '-f', 'ipod', output]);
        } catch {
            await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-c:a', 'aac', '-b:a', '128k', '-f', 'ipod', output]);
        }
        const out = fs.readFileSync(output);
        if (!out.length) throw new Error('empty audio output');
        return out;
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
}

// Third-party "mp3" endpoints sometimes hand back a lossless or very high bitrate file
// (a 3-minute song arrived as 26-32 MB; a 128k mp3 is about 3 MB). Anything above this
// is re-encoded to 128k mp3 before sending. If the re-encode fails we send the original.
const REENCODE_ABOVE_BYTES = 8 * 1024 * 1024;

async function shrinkAudio(buffer) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-play-'));
    const input = path.join(dir, 'in.bin');
    const output = path.join(dir, 'out.mp3');
    try {
        fs.writeFileSync(input, buffer);
        await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', output]);
        const out = fs.readFileSync(output);
        if (!out.length) throw new Error('empty audio output');
        return out;
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
}

function pickLink(data) {
    const candidate =
        data?.data?.dl ||
        data?.data?.download ||
        data?.data?.url ||
        data?.data?.downloadUrl ||
        data?.download ||
        data?.url ||
        data?.result?.download_url ||
        data?.result?.download?.url ||
        data?.result?.audio ||
        data?.result?.url ||
        (typeof data?.result === 'string' ? data.result : null);
    return typeof candidate === 'string' && candidate.startsWith('http') ? candidate : null;
}

// "3:45" or "1:02:03" -> seconds (null if unknown)
function toSeconds(text) {
    if (!text || typeof text !== 'string' || !/^\d+(:\d+){1,2}$/.test(text)) return null;
    return text.split(':').reduce((acc, p) => acc * 60 + Number(p), 0);
}


function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;

    if (!key) return undefined;
    if (!message) {
        message = { conversation: msg.body || msg.text || '' };
    }
    return { key, message };
}

module.exports = {
    name: 'play',
    aliases: ['song', 'music'],
    category: 'downloader',
    description: 'Searches YouTube and sends back the result as an audio track.',
    tool: {
        natural: true, fast: true, needs: 'text',
        usage: 'play <song name or artist>',
        does: 'sends a song as an audio track',
        keywords: ['song', 'music', 'listen', 'track']
    },
    enabled: true,

    exec: async ({ sock, msg, args, param, prefix, PREFIX }) => {
        const jid = msg.from || msg.key?.remoteJid;
        const pref = prefix || PREFIX || '.';

        let query = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();
        if (!query) {
            query = msg?.quoted?.body || '';
        }
        query = query.trim();

        const quotedMsg = getSafeQuoted(msg);

        if (!query) {
            return await msg.reply(
                line(`(￢_￢) Oi, give me a song name or a YouTube link, baka!\n${pref}play <song name>`)
            );
        }

        try {
            await sock.sendMessage(jid, { react: { text: "🔍", key: msg.key } }).catch(() => {});
            console.log("[PLAY] request received");

            let url = null;
            let youtubeId = null;
            let videoMeta = {
                title: 'Unknown Title',
                duration: 'N/A',
                author: 'Unknown Artist',
                views: 'N/A',
                thumbnail: '',
                url: ''
            };

            const shortMatch = query.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
            if (shortMatch) {
                youtubeId = shortMatch[1];
                url = `https://youtu.be/${youtubeId}`;
            }

            if (!youtubeId) {
                const watchMatch = query.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
                if (watchMatch) {
                    youtubeId = watchMatch[1];
                    url = `https://www.youtube.com/watch?v=${youtubeId}`;
                }
            }

            if (ytSearch) {
                try {
                    const searchRes = await ytSearch(youtubeId ? { videoId: youtubeId } : query);
                    const video = youtubeId ? searchRes : searchRes?.videos?.[0];

                    if (video) {
                        url = video.url;
                        videoMeta = {
                            title: video.title || 'Unknown Title',
                            duration: video.timestamp || video.duration?.timestamp || 'N/A',
                            author: video.author?.name || 'Unknown Channel',
                            views: video.views ? Number(video.views).toLocaleString() : 'N/A',
                            thumbnail: video.thumbnail || video.image || `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
                            url: video.url
                        };
                    }
                } catch (e) {
                    console.log("ytSearch warning:", e.message);
                }
            }

            if (!url && !youtubeId) {
                try {
                    const hit = (await ytdlp.search(query, 1))[0];
                    if (hit) {
                        url = hit.url;
                        videoMeta = {
                            title: hit.title, duration: hit.timestamp, author: hit.author.name,
                            views: hit.views ? hit.views.toLocaleString() : 'N/A',
                            thumbnail: hit.thumbnail, url: hit.url
                        };
                    }
                } catch (e) {
                    console.log('[PLAY] yt-dlp search failed:', e.message);
                }
            }

            if (!url) {
                const searchRes = await http.get(`https://api.siputzx.my.id/api/s/youtube?query=${encodeURIComponent(query)}`, { timeout: 10000 });
                const results = searchRes.data?.data || searchRes.data?.result || searchRes.data;
                const video = Array.isArray(results) ? results[0] : results;
                if (!video || (!video.url && !video.link)) throw new Error("No results found.");

                url = video.url || video.link;
                videoMeta = {
                    title: video.title || query,
                    duration: video.duration || 'N/A',
                    author: video.channel || video.author || 'Unknown',
                    views: video.views || 'N/A',
                    thumbnail: video.thumbnail || video.image || '',
                    url: url
                };
            }

            if (!videoMeta.thumbnail && youtubeId) {
                videoMeta.thumbnail = `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`;
            }

            videoMeta.url = url;

            const durSec = toSeconds(String(videoMeta.duration));
            if (durSec && durSec > MAX_DURATION_SEC) {
                await sock.sendMessage(jid, { react: { text: "❌", key: msg.key } }).catch(() => {});
                return await msg.reply(line(`(＞﹏＜) That one's too long (${videoMeta.duration}). I only do tracks under ${MAX_DURATION_SEC / 60} minutes.`));
            }

            const captionText = line(
                `🎵 ${videoMeta.title}\n` +
                `Duration: ${videoMeta.duration}\n` +
                `Channel: ${videoMeta.author}\n` +
                `Views: ${videoMeta.views}\n` +
                `Downloading...`
            );

            if (videoMeta.thumbnail) {
                await sock.sendMessage(jid, {
                    image: { url: videoMeta.thumbnail },
                    caption: captionText
                }, { quoted: quotedMsg });
            } else {
                await msg.reply(captionText);
            }

            await sock.sendMessage(jid, { react: { text: "📥", key: msg.key } }).catch(() => {});

            // The APIs are happier with the short youtu.be/<id> form.
            const idMatch = url.match(/(?:v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
            const apiUrl = idMatch ? `https://youtu.be/${idMatch[1]}` : url;
            const enc = encodeURIComponent(apiUrl);
            const label = u => u.split('?')[0];

            // 1) Direct MP3 endpoints. Links are resolved in parallel (one slow or dead host
            //    no longer holds up the rest), then downloaded in order.
            // (xenoytdl-2.vercel.app and eliteprotech-apis.zone.id were removed: their Vercel
            //  deployments no longer exist. api.agatz.xyz was removed: 401 / JavaScript challenge.)
            const mp3Apis = [
                `https://jerrycoder.oggyapi.workers.dev/down/ytmp3-v1?url=${enc}`,
                `https://api.vreden.web.id/api/ytmp3?url=${enc}`,
                `https://api.siputzx.my.id/api/d/ytmp3?url=${enc}`
            ];

            let audioBuffer = null;
            let audioMime = 'audio/mpeg';

            // 0) yt-dlp: the reliable path. Everything below is only a fallback.
            try {
                const r = await ytdlp.downloadAudio(apiUrl);
                audioBuffer = r.buffer;
                audioMime = r.mimetype;
                console.log(`[PLAY] yt-dlp worked (${(audioBuffer.length / 1048576).toFixed(1)} MB)`);
            } catch (err) {
                console.log(`[PLAY] yt-dlp failed (${err.kind || 'error'}): ${err.message}`);
                if (err.kind === 'unavailable' || err.kind === 'toolarge') {
                    await sock.sendMessage(jid, { react: { text: "❌", key: msg.key } }).catch(() => {});
                    return await msg.reply(line(err.kind === 'toolarge'
                        ? '(＞﹏＜) That track is too big for me to send.'
                        : '(╥﹏╥) YouTube says that video isn\'t available (private, removed, age/region-locked).'));
                }
            }

            // Mirrors that failed recently are skipped for a while (utils/mirrorHealth.js), so a
            // dead one does not cost 12 seconds on every request.
            const skipped = [];
            const resolved = audioBuffer ? [] : (await Promise.all(mp3Apis.map(async (api) => {
                const key = mirrors.keyOf(api);
                if (mirrors.isDown(key)) { skipped.push(key); return null; }
                try {
                    const res = await http.get(api, {
                        timeout: 12000,
                        validateStatus: () => true,
                        headers: { "User-Agent": "Mozilla/5.0" }
                    });
                    const link = pickLink(res.data);
                    if (!link) {
                        console.log(`[PLAY] ${label(api)} -> HTTP ${res.status}, no usable link. Body: ${JSON.stringify(res.data).slice(0, 160)}`);
                        mirrors.fail(key, `HTTP ${res.status}`);
                        return null;
                    }
                    return { api, link, key };
                } catch (err) {
                    console.log(`[PLAY] ${label(api)} failed: ${err.response?.status || ''} ${err.message}`);
                    mirrors.fail(key, err.message);
                    return null;
                }
            }))).filter(Boolean);
            if (skipped.length) console.log(`[PLAY] skipping ${skipped.length} mirror(s) that failed recently: ${mirrors.describeSkipped(skipped)}`);
            // extra sources: Piped, RapidAPI (RAPIDAPI_KEY) and your own PLAY_API_URL, after the free mp3 APIs
            if (!audioBuffer && idMatch) {
                const extra = await playLinks.extraLinks({ videoId: idMatch[1], url: apiUrl, query }).catch(() => []);
                if (extra.length) console.log(`[PLAY] extra sources with a link: ${extra.map(e => e.api.replace('extra://', '')).join(', ')}`);
                resolved.push(...extra);
            }

            for (const { api, link, key } of resolved) {
                try {
                    const file = await http.get(link, {
                        responseType: "arraybuffer",
                        timeout: DOWNLOAD_TIMEOUT_MS,
                        maxRedirects: 10,
                        maxContentLength: MAX_AUDIO_BYTES,
                        maxBodyLength: MAX_AUDIO_BYTES,
                        validateStatus: () => true,
                        headers: { "User-Agent": "Mozilla/5.0" }
                    });

                    const type = String(file.headers?.['content-type'] || '').toLowerCase();
                    const looksLikeAudio = type.startsWith('audio/') || type.includes('octet-stream') || type.startsWith('video/');

                    if (file.status !== 200 || !looksLikeAudio || !file.data?.byteLength) {
                        console.log(`[PLAY] ${label(api)} -> file rejected (status ${file.status}, type '${type}')`);
                        mirrors.fail(key, `file HTTP ${file.status}`);
                        continue;
                    }

                    audioBuffer = Buffer.from(file.data);
                    if (type.startsWith('audio/')) audioMime = type.split(';')[0];
                    console.log(`[PLAY] ${label(api)} worked (${(audioBuffer.length / 1048576).toFixed(1)} MB)`);
                    mirrors.ok(key);
                    break;
                } catch (err) {
                    console.log(`[PLAY] ${label(api)} download failed: ${err.response?.status || ''} ${err.message}`);
                }
            }

            // 2) Fallback: the video downloaders .ytdl relies on. Grab the video and take its
            //    sound track with ffmpeg.
            if (!audioBuffer) {
                console.log('[PLAY] no MP3 endpoint worked — falling back to video download + ffmpeg');
                for await (const cand of resolveYoutubeDownloadCandidates(apiUrl)) {
                    try {
                        const file = await http.get(cand.videoUrl, {
                            responseType: "arraybuffer",
                            timeout: 90000,
                            maxRedirects: 10,
                            maxContentLength: MAX_VIDEO_BYTES,
                            maxBodyLength: MAX_VIDEO_BYTES,
                            validateStatus: () => true,
                            headers: { "User-Agent": "Mozilla/5.0" }
                        });
                        if (file.status !== 200 || !file.data?.byteLength) {
                            console.log(`[PLAY] fallback ${cand.source} -> file rejected (status ${file.status})`);
                            continue;
                        }
                        audioBuffer = await extractAudio(Buffer.from(file.data));
                        audioMime = 'audio/mp4';
                        console.log(`[PLAY] fallback ${cand.source} worked (${(audioBuffer.length / 1048576).toFixed(1)} MB audio)`);
                        break;
                    } catch (err) {
                        console.log(`[PLAY] fallback ${cand.source} failed: ${err.response?.status || ''} ${err.message}`);
                    }
                }
            }

            // 3) Last resort: download straight from YouTube (no third-party API). Needs
            //    "@distube/ytdl-core" in package.json; skipped silently if it isn't installed.
            if (!audioBuffer && ytdlCore && !ytdlp.isBlocked()) {   // same YouTube block as yt-dlp: no point
                console.log('[PLAY] trying direct YouTube download (ytdl-core)');
                try {
                    const info = await ytdlCore.getInfo(apiUrl);
                    let format;
                    try { format = ytdlCore.chooseFormat(info.formats, { quality: '140' }); }   // m4a/AAC
                    catch { format = ytdlCore.chooseFormat(info.formats, { filter: 'audioonly', quality: 'highestaudio' }); }

                    const chunks = [];
                    let total = 0;
                    const stream = ytdlCore.downloadFromInfo(info, { format, highWaterMark: 1 << 25 });
                    for await (const c of stream) {
                        total += c.length;
                        if (total > MAX_AUDIO_BYTES) { stream.destroy(); throw new Error('audio too large'); }
                        chunks.push(c);
                    }
                    audioBuffer = Buffer.concat(chunks);
                    audioMime = String(format.mimeType || 'audio/mp4').split(';')[0];
                    console.log(`[PLAY] ytdl-core worked (${(audioBuffer.length / 1048576).toFixed(1)} MB)`);
                } catch (err) {
                    console.log(`[PLAY] ytdl-core failed: ${err.message}`);
                }
            }

            // 4) YouTube blocked this server and every mirror is down: take the same song from
            //    SoundCloud. Only accepted when its length and name match; the user is told.
            let fromSoundCloud = null;
            if (!audioBuffer) {
                try {
                    const r = await ytdlp.downloadFromSoundCloud(videoMeta.title || query, { expectedSeconds: durSec || 0 });
                    audioBuffer = r.buffer;
                    audioMime = r.mimetype;
                    fromSoundCloud = r.matched;
                    console.log(`[PLAY] SoundCloud worked (${(audioBuffer.length / 1048576).toFixed(1)} MB): ${r.matched}`);
                } catch (err) {
                    console.log(`[PLAY] SoundCloud fallback failed: ${err.message}`);
                }
            }

            if (!audioBuffer) {
                throw new Error("Unable to get downloadable audio from any source.");
            }

            if (audioBuffer.length > REENCODE_ABOVE_BYTES) {
                const before = audioBuffer.length;
                try {
                    audioBuffer = await shrinkAudio(audioBuffer);
                    audioMime = 'audio/mpeg';
                    console.log(`[PLAY] re-encoded ${(before / 1048576).toFixed(1)} MB -> ${(audioBuffer.length / 1048576).toFixed(1)} MB (128k mp3)`);
                } catch (err) {
                    console.log(`[PLAY] re-encode failed, sending original (${(before / 1048576).toFixed(1)} MB): ${err.message}`);
                }
            }

            await sock.sendMessage(jid, {
                audio: audioBuffer,
                mimetype: audioMime,
                ptt: false
            }, { quoted: quotedMsg });

            await sock.sendMessage(jid, { react: { text: "🎧", key: msg.key } }).catch(() => {});

            if (fromSoundCloud) {
                await msg.reply(line(`(・_・;) YouTube is blocking me right now, so that one came from SoundCloud (${fromSoundCloud}). It might not be the exact version.`)).catch(() => {});
            }

        } catch (err) {
            console.error("\n========== PLAY ERROR ==========");
            console.error(err);
            await msg.reply(
                line('(╥﹏╥) Ehh, couldn\'t grab that track, senpai. Try again?')
            );
            await sock.sendMessage(jid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }
    }
};
