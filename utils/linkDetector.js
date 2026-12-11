// Maps a recognized link to the downloader plugin command that already
// handles it. Deliberately does NOT duplicate any download logic — every
// plugin listed here already extracts its own URL from `param`/`args` and
// does its own domain validation; this only decides WHICH plugin to hand
// a bare (no-prefix) link to.
//
// Order matters only in that more specific patterns should come before
// broader ones — none of these currently overlap, but keep that in mind
// when adding new entries.
const LINK_PATTERNS = [
    { commandName: 'twitter',   pattern: /https?:\/\/(?:www\.)?(?:twitter|x)\.com\/\S+/i },
    { commandName: 'pinterest', pattern: /https?:\/\/(?:www\.)?(?:pinterest\.com|pin\.it)\/\S+/i },
    { commandName: 'instagram', pattern: /https?:\/\/(?:www\.)?instagram\.com\/\S+/i },
    { commandName: 'tiktok',    pattern: /https?:\/\/(?:[a-zA-Z0-9-]+\.)?tiktok\.com\/\S+/i },
    { commandName: 'facebook',  pattern: /https?:\/\/(?:www\.)?(?:facebook\.com|fb\.watch|fb\.me)\/\S+/i },
    { commandName: 'mediafire', pattern: /https?:\/\/(?:www\.)?mediafire\.com\/\S+/i },
    { commandName: 'snapchat',  pattern: /https?:\/\/(?:www\.)?snapchat\.com\/\S+/i },
    { commandName: 'spotify',   pattern: /https?:\/\/(?:www\.)?open\.spotify\.com\/\S+/i },
    { commandName: 'reddit',    pattern: /https?:\/\/(?:www\.)?(?:reddit\.com|redd\.it)\/\S+/i }
];

/**
 * Scans `text` for the first recognized downloader link.
 * Returns { commandName, url } or null if nothing matched.
 */
function detectDownloaderLink(text) {
    if (!text || typeof text !== 'string') return null;

    for (const { commandName, pattern } of LINK_PATTERNS) {
        const match = text.match(pattern);
        if (match) {
            return { commandName, url: match[0] };
        }
    }
    return null;
}

module.exports = { detectDownloaderLink };
