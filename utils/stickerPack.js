// utils/stickerPack.js
//
// Reading someone else's native WhatsApp sticker pack (the "View sticker pack" card) so
// .take can re-publish it under a new name and author.
//
// A pack message carries a download path and a media key. The file behind it is a zip,
// encrypted the same way sp.js encrypts the packs it builds:
//   HKDF-SHA256(mediaKey, info "WhatsApp Sticker Pack Keys") -> iv | cipherKey | macKey,
//   AES-256-CBC, followed by a 10-byte HMAC of (iv + ciphertext).

const crypto = require('crypto');
const zlib = require('zlib');

const PACK_INFO = 'WhatsApp Sticker Pack Keys';
const MAC_LENGTH = 10;
const MAX_ENCRYPTED_BYTES = 60 * 1024 * 1024;   // refuse to download more than this
const MAX_UNPACKED_BYTES = 120 * 1024 * 1024;   // zip-bomb guard
const MAX_ENTRIES = 300;
const DEFAULT_HOST = 'https://mmg.whatsapp.net';

// ---- decrypt ------------------------------------------------------------------

function decryptPack(encrypted, mediaKey, info = PACK_INFO) {
    const key = Buffer.from(mediaKey || []);
    if (key.length !== 32) throw new Error('pack has no valid media key');
    if (!encrypted || encrypted.length <= MAC_LENGTH) throw new Error('pack download is empty');

    const expanded = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), Buffer.from(info), 112));
    const iv = expanded.subarray(0, 16);
    const cipherKey = expanded.subarray(16, 48);
    const macKey = expanded.subarray(48, 80);

    const body = encrypted.subarray(0, encrypted.length - MAC_LENGTH);
    const mac = encrypted.subarray(encrypted.length - MAC_LENGTH);
    const expected = crypto.createHmac('sha256', macKey).update(iv).update(body).digest().subarray(0, MAC_LENGTH);
    if (!crypto.timingSafeEqual(mac, expected)) throw new Error('pack download is corrupt (MAC mismatch)');

    const decipher = crypto.createDecipheriv('aes-256-cbc', cipherKey, iv);
    return Buffer.concat([decipher.update(body), decipher.final()]);
}

// ---- unzip --------------------------------------------------------------------

// Minimal zip reader: stored (0) and deflated (8) entries, no encryption, no zip64.
function readZip(buf) {
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file');

    const count = buf.readUInt16LE(eocd + 10);
    let pos = buf.readUInt32LE(eocd + 16);
    if (count > MAX_ENTRIES) throw new Error(`zip has too many files (${count})`);

    const out = [];
    let total = 0;
    for (let n = 0; n < count; n++) {
        if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('zip directory is damaged');
        const method = buf.readUInt16LE(pos + 10);
        const compSize = buf.readUInt32LE(pos + 20);
        const size = buf.readUInt32LE(pos + 24);
        const nameLen = buf.readUInt16LE(pos + 28);
        const extraLen = buf.readUInt16LE(pos + 30);
        const commentLen = buf.readUInt16LE(pos + 32);
        const localPos = buf.readUInt32LE(pos + 42);
        const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
        pos += 46 + nameLen + extraLen + commentLen;

        if (name.endsWith('/')) continue; // folder
        total += size;
        if (total > MAX_UNPACKED_BYTES) throw new Error('zip is too large when unpacked');

        if (localPos + 30 > buf.length || buf.readUInt32LE(localPos) !== 0x04034b50) throw new Error('zip entry is damaged');
        const dataStart = localPos + 30 + buf.readUInt16LE(localPos + 26) + buf.readUInt16LE(localPos + 28);
        const raw = buf.subarray(dataStart, dataStart + compSize);

        let data;
        if (method === 0) data = Buffer.from(raw);
        else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: MAX_UNPACKED_BYTES });
        else throw new Error(`unsupported zip method ${method} for ${name}`);
        out.push({ name, data });
    }
    return out;
}

// ---- download -------------------------------------------------------------------

// protobuf numbers can arrive as Long objects
function toNumber(v) {
    if (v && typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber();
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
}

// `http` is utils/http (axios-like). Returns the decrypted zip.
async function downloadPackZip(pack, http) {
    const direct = pack && pack.directPath;
    const url = pack && (pack.url || (direct ? `${DEFAULT_HOST}${direct}` : null));
    if (!url) throw new Error('that pack has no download path');
    const size = toNumber(pack.fileLength) || toNumber(pack.stickerPackSize);
    if (size > MAX_ENCRYPTED_BYTES) throw new Error('that pack is too big for me to take');

    const res = await http.get(url, {
        responseType: 'arraybuffer',
        timeout: 60000,
        maxContentLength: MAX_ENCRYPTED_BYTES,
        maxBodyLength: MAX_ENCRYPTED_BYTES,
        validateStatus: () => true
    });
    if (res.status !== 200) throw new Error(`WhatsApp refused the pack download (HTTP ${res.status})`);
    return decryptPack(Buffer.from(res.data), pack.mediaKey);
}

// ---- pack contents --------------------------------------------------------------

// Animated WebP: the VP8X chunk has the animation flag (bit 1).
function isAnimatedWebp(buf) {
    if (!buf || buf.length < 21 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return false;
    return buf.toString('ascii', 12, 16) === 'VP8X' && (buf[20] & 0x02) !== 0;
}

// Turns the unzipped files + the pack message into { stickers: [{webp, animated, emoji}], tray }.
function extractStickers(files, pack = {}) {
    const byName = new Map(files.map((f) => [f.name, f.data]));
    const trayName = pack.trayIconFileName;
    const tray = trayName ? byName.get(trayName) || null : null;

    let ordered;
    const listed = Array.isArray(pack.stickers) ? pack.stickers.filter((s) => s && s.fileName && byName.has(s.fileName)) : [];
    if (listed.length) {
        ordered = listed.map((s) => ({
            webp: byName.get(s.fileName),
            animated: typeof s.isAnimated === 'boolean' ? s.isAnimated : isAnimatedWebp(byName.get(s.fileName)),
            emoji: (Array.isArray(s.emojis) && s.emojis[0]) || '✨'
        }));
    } else {
        // the quoted copy of the message did not list the stickers: use every .webp except the tray icon
        ordered = files
            .filter((f) => /\.webp$/i.test(f.name) && f.name !== trayName)
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((f) => ({ webp: f.data, animated: isAnimatedWebp(f.data), emoji: '✨' }));
    }
    return { stickers: ordered, tray };
}

// ---- command text and metadata ----------------------------------------------------

function clean(text, max) {
    return Array.from(String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}

// ".take My Pack | My Name"  ->  { packname: 'My Pack', author: 'My Name' }   (either may be '')
function parseTakeArgs(text) {
    const raw = String(text || '');
    const bar = raw.indexOf('|');
    const left = bar === -1 ? raw : raw.slice(0, bar);
    const right = bar === -1 ? '' : raw.slice(bar + 1);
    return { packname: clean(left, 60), author: clean(right, 50) };
}

// The EXIF block WhatsApp reads for a sticker's pack name / author (same layout sticker.js writes).
function buildStickerExif({ packname, author, emoji = '✨', packId }) {
    const json = {
        'sticker-pack-id': packId || crypto.randomBytes(32).toString('hex'),
        'sticker-pack-name': packname,
        'sticker-pack-publisher': author,
        'emojis': [emoji]
    };
    const header = Buffer.from([
        0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
        0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x16, 0x00, 0x00, 0x00
    ]);
    const body = Buffer.from(JSON.stringify(json), 'utf8');
    const exif = Buffer.concat([header, body]);
    exif.writeUIntLE(body.length, 14, 4);
    return exif;
}

module.exports = {
    decryptPack, readZip, downloadPackZip, isAnimatedWebp, extractStickers,
    parseTakeArgs, buildStickerExif, toNumber, PACK_INFO
};
