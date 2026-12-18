'use strict';
/**
 * Identify a song from an audio clip with AudD (AUDD_API_TOKEN). Free trial, then paid.
 *   identify(buffer, deps?) -> { title, artist, album, year, links:[..] } | null      (null = no match)
 */
const defaultHttp = () => require('./http');

async function identify(buffer, deps = {}) {
    const env = deps.env || process.env;
    if (!env.AUDD_API_TOKEN) throw Object.assign(new Error('AUDD_API_TOKEN is not set'), { code: 'NOKEY' });
    const http = deps.http || defaultHttp();
    const f = new FormData();
    f.append('api_token', env.AUDD_API_TOKEN);
    f.append('return', 'apple_music,spotify');
    f.append('file', new Blob([buffer], { type: 'audio/mpeg' }), 'clip.mp3');
    const r = await http.post('https://api.audd.io/', f, { timeout: 40000, validateStatus: () => true });
    if (r.data?.status === 'error') throw new Error(r.data.error?.error_message || 'AudD error');
    const s = r.data?.result;
    if (!s) return null;
    const links = [s.spotify?.external_urls?.spotify, s.apple_music?.url, s.song_link].filter(Boolean);
    return { title: s.title || '', artist: s.artist || '', album: s.album || '', year: String(s.release_date || '').slice(0, 4), links: [...new Set(links)] };
}

module.exports = { identify };
