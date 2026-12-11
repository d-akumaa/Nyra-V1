const mirrors = require('./mirrorHealth');
const ytdlp = require('./ytdlp');
const http = require('./http'); // IPv4-only + DNS fallback

let ytdlCore;
try { ytdlCore = require('@distube/ytdl-core'); } catch (e) { ytdlCore = null; }

// Unofficial wrapper APIs, tried in parallel so one slow or dead host doesn't
// hold up the rest.
const DOWNLOAD_APIS = [
    url => `https://jerrycoder.oggyapi.workers.dev/down/ytmp4-v1?url=${encodeURIComponent(url)}`,
    url => `https://api.vreden.web.id/api/ytmp4?url=${encodeURIComponent(url)}`
];

function apiLabel(apiUrl) {
    return apiUrl.split('?')[0];
}

function extractVideoUrl(data) {
    return (
        data?.data?.dl ||
        data?.data?.url ||
        data?.data?.downloadUrl ||
        data?.result?.url ||
        data?.result?.video ||
        data?.result?.download?.url ||
        data?.url ||
        data?.download
    );
}

async function tryMirror(buildUrl, youtubeUrl) {
    const api = buildUrl(youtubeUrl);
    const key = mirrors.keyOf(api);
    if (mirrors.isDown(key)) return null;   // failed recently, see utils/mirrorHealth.js
    try {
        const { data } = await http.get(api, { timeout: 15000 });
        const video = extractVideoUrl(data);
        const title = data?.data?.title || data?.result?.title || data?.title || 'YouTube Video';

        if (typeof video === 'string' && video.startsWith('http')) {
            mirrors.ok(key);
            return { videoUrl: video, title, source: apiLabel(api) };
        }
        // A 200 with no usable link usually means a rate-limit/landing/JS-challenge
        // page instead of real JSON (seen from api.agatz.xyz, for example).
        console.log(`[ytDownload] ${apiLabel(api)} -> 200 but no usable video URL. Body: ${JSON.stringify(data).slice(0, 300)}`);
        mirrors.fail(key, '200 without a link');
    } catch (e) {
        console.log(`[ytDownload] ${apiLabel(api)} -> request failed: ${e.response?.status || ''} ${e.message}`);
        mirrors.fail(key, e.message);
    }
    return null;
}

/**
 * Pulls a progressive (video+audio) format straight from YouTube, no
 * third-party mirror involved. Needs "@distube/ytdl-core" in package.json;
 * skipped silently if it isn't installed.
 */
async function tryDirectYoutube(youtubeUrl) {
    if (!ytdlCore || ytdlp.isBlocked()) return null;   // blocked server: it would fail the same way
    try {
        const info = await ytdlCore.getInfo(youtubeUrl);
        let format;
        try {
            format = ytdlCore.chooseFormat(info.formats, { quality: 'highest', filter: 'videoandaudio' });
        } catch (e) {
            format = null;
        }
        if (!format?.url) return null;
        return {
            videoUrl: format.url,
            title: info.videoDetails?.title || 'YouTube Video',
            source: 'ytdl-core (direct)'
        };
    } catch (e) {
        console.log(`[ytDownload] ytdl-core (direct) -> failed: ${e.message}`);
        return null;
    }
}

/**
 * Async generator: yields { videoUrl, title, source } for EACH source that
 * returns a usable link. The wrapper-API mirrors are started in parallel
 * (so one slow/dead host no longer adds to the wait for the others) and
 * yielded in their original order; a direct YouTube pull via ytdl-core is
 * tried last if every mirror came up empty. Lets the caller move on to the
 * next candidate when a link resolves fine but the actual download is
 * rejected (403 etc).
 */
async function* resolveYoutubeDownloadCandidates(youtubeUrl) {
    const attempts = DOWNLOAD_APIS.map(buildUrl => tryMirror(buildUrl, youtubeUrl));

    let anyMirrorWorked = false;
    for (const attempt of attempts) {
        const result = await attempt;
        if (result) {
            anyMirrorWorked = true;
            console.log(`[ytDownload] ${result.source} -> OK`);
            yield result;
        }
    }

    const direct = await tryDirectYoutube(youtubeUrl);
    if (direct) {
        console.log(`[ytDownload] ${direct.source} -> OK`);
        yield direct;
    } else if (!anyMirrorWorked) {
        console.log('[ytDownload] every mirror and the direct YouTube pull came up empty');
    }
}

/**
 * Backwards-compatible: returns the first resolved link only (used by
 * .ytdl). Same behavior as before.
 */
async function resolveYoutubeDownload(youtubeUrl) {
    for await (const candidate of resolveYoutubeDownloadCandidates(youtubeUrl)) {
        return { videoUrl: candidate.videoUrl, title: candidate.title };
    }
    throw new Error('All YouTube downloader endpoints failed to resolve a video link.');
}

module.exports = { resolveYoutubeDownload, resolveYoutubeDownloadCandidates };
