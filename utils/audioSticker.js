/**
 * utils/audioSticker.js — read the sound out of RECEIVED WhatsApp audio stickers.
 *
 * Wire format (see plugins/soundsticker.js):
 *   Message.audioStickerMessage(134) → .message(1) → .stickerMessage(26) → .audioMessage(26)
 *
 * Baileys 6.7's WAProto doesn't know field 134 (nor StickerMessage.audioMessage), and
 * protobuf decoding silently drops unknown fields — so the sticker AND its sound vanish.
 * We wrap proto.Message.decode once: when the raw bytes contain field 134 we parse it
 * ourselves, then
 *   • expose the sticker as a normal `stickerMessage` (so it looks like any sticker), and
 *   • remember the sound in a small in-memory registry keyed by the sticker's fileSha256.
 * Replying to an audio sticker re-delivers it inside contextInfo.quotedMessage, which goes
 * through the same decode, so the registry fills again at the moment it's needed.
 *
 *   install()                    idempotent; call once at startup
 *   audioFor(stickerMessage)     → AudioMessage-like object or null
 *   downloadAudio(audioMessage)  → Buffer (ogg/opus)
 */

const TAG_134 = Buffer.from([0xb2, 0x08]);   // (134 << 3) | 2 as a varint
const MAX_ENTRIES = 300;

const registry = new Map();                   // key -> audioMessage (insertion order = LRU-ish)
let installed = false;

function readVarint(buf, i) {
    let n = 0, mul = 1, b;
    do {
        b = buf[i++];
        if (b === undefined) return null;
        n += (b & 0x7f) * mul;
        mul *= 128;
    } while (b & 0x80);
    return [n, i];
}

/** Top-level protobuf fields → [{ fn, wt, data }] (data only for length-delimited). Never throws. */
function fields(buf) {
    const out = [];
    let i = 0;
    while (i < buf.length) {
        const t = readVarint(buf, i); if (!t) break;
        const [tag, afterTag] = t; i = afterTag;
        const wt = tag & 7, fn = Math.floor(tag / 8);
        if (wt === 0) { const v = readVarint(buf, i); if (!v) break; i = v[1]; }
        else if (wt === 1) i += 8;
        else if (wt === 5) i += 4;
        else if (wt === 2) {
            const l = readVarint(buf, i); if (!l) break;
            const [len, start] = l;
            if (start + len > buf.length) break;
            out.push({ fn, wt, data: buf.subarray(start, start + len) });
            i = start + len;
        } else break;
    }
    return out;
}

const lastField = (buf, fn) => {
    const hits = fields(buf).filter(f => f.fn === fn && f.wt === 2);
    return hits.length ? hits[hits.length - 1].data : null;
};

function keyOf(sticker) {
    const v = sticker && (sticker.fileSha256 || sticker.mediaKey);
    if (!v) return null;
    if (typeof v === 'string') return Buffer.from(v, 'base64').toString('hex');
    return Buffer.from(v).toString('hex');
}

/** Pull sticker + audio out of the raw bytes of a Message that carries field 134. */
function parse(raw, proto) {
    const wrapper = lastField(raw, 134);                 // FutureProofMessage
    const inner = wrapper && lastField(wrapper, 1);      // Message
    const stickerBytes = inner && lastField(inner, 26);  // StickerMessage
    if (!stickerBytes) return null;
    const audioBytes = lastField(stickerBytes, 26);      // StickerMessage.audioMessage
    const sticker = proto.Message.StickerMessage.decode(stickerBytes);
    const audio = audioBytes ? proto.Message.AudioMessage.decode(audioBytes) : null;
    return { sticker, audio };
}

function remember(key, audio) {
    registry.delete(key);
    registry.set(key, audio);
    while (registry.size > MAX_ENTRIES) registry.delete(registry.keys().next().value);
}

function install(proto) {
    if (installed) return true;
    try {
        proto = proto || require('@whiskeysockets/baileys').proto;
        const orig = proto.Message.decode;
        proto.Message.decode = function decode(reader, length, error) {
            let raw = null;
            try {
                if (reader instanceof Uint8Array) raw = reader;
                else if (reader && reader.buf) {
                    const end = length === undefined ? reader.len : reader.pos + length;
                    raw = reader.buf.subarray(reader.pos, end);
                }
            } catch (_) { raw = null; }
            const msg = orig.apply(this, arguments);
            try {
                if (raw && Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).includes(TAG_134)) {
                    const got = parse(Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength), proto);
                    if (got) {
                        if (!msg.stickerMessage) msg.stickerMessage = got.sticker;
                        const k = keyOf(got.sticker);
                        if (k && got.audio) remember(k, got.audio);
                    }
                }
            } catch (_) { /* never break message decoding */ }
            return msg;
        };
        installed = true;
    } catch (_) { installed = false; }
    return installed;
}

function audioFor(stickerMessage) {
    const k = keyOf(stickerMessage);
    return (k && registry.get(k)) || null;
}

async function downloadAudio(audio) {
    const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
    let lastErr;
    for (const kind of ['audio', 'sticker']) {   // media-key HKDF label: audio is expected, sticker as fallback
        try {
            const stream = await downloadContentFromMessage(audio, kind);
            const chunks = [];
            for await (const c of stream) chunks.push(c);
            const buf = Buffer.concat(chunks);
            if (buf.length) return buf;
        } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('empty audio download');
}

module.exports = { install, audioFor, downloadAudio, _internals: { fields, lastField, parse, keyOf, registry } };
