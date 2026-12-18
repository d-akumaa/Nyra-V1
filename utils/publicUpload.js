'use strict';
/**
 * Put a file on a temporary public link, because web-wide image search works from a URL, not a file.
 * Tries several free hosts in turn; returns the first direct link or throws.
 *   upload(buffer, { name, mime }, deps?) -> 'https://...'
 */
const defaultHttp = () => require('./http');

const HOSTS = [
    {   // catbox: plain text reply is the URL
        name: 'catbox',
        run: async (http, file) => {
            const f = new FormData(); f.append('reqtype', 'fileupload'); f.append('time', '1h');
            f.append('fileToUpload', file.blob, file.name);
            const r = await http.post('https://catbox.moe/user/api.php', f, { timeout: 30000, responseType: 'text' });
            return String(r.data || '').trim();
        }
    },
    {   // tmpfiles: JSON { data: { url: 'https://tmpfiles.org/123/x.jpg' } } -> direct link has /dl/
        name: 'tmpfiles',
        run: async (http, file) => {
            const f = new FormData(); f.append('file', file.blob, file.name);
            const r = await http.post('https://tmpfiles.org/api/v1/upload', f, { timeout: 30000 });
            return String(r.data?.data?.url || '').replace('tmpfiles.org/', 'tmpfiles.org/dl/');
        }
    },
    {   // 0x0: plain text reply is the URL
        name: '0x0',
        run: async (http, file) => {
            const f = new FormData(); f.append('file', file.blob, file.name); f.append('expires', '1');
            const r = await http.post('https://0x0.st', f, { timeout: 30000, responseType: 'text', headers: { 'User-Agent': 'nyra-bot/1.0' } });
            return String(r.data || '').trim();
        }
    }
];

async function upload(buffer, { name = 'image.jpg', mime = 'image/jpeg' } = {}, deps = {}) {
    const http = deps.http || defaultHttp();
    const hosts = deps.hosts || HOSTS;
    const file = { name, blob: new Blob([buffer], { type: mime }) };
    const errors = [];
    for (const h of hosts) {
        try {
            const url = await h.run(http, file);
            if (/^https?:\/\/\S+$/.test(url)) return url;
            errors.push(`${h.name}: odd reply`);
        } catch (e) { errors.push(`${h.name}: ${e.message}`); }
    }
    throw new Error(`no upload host worked (${errors.join('; ')})`);
}

module.exports = { upload, HOSTS };
