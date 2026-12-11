const { line } = require('../utils/ui');
/**
 * soundsticker.js — WhatsApp "sound sticker" (audio sticker) creator for NYRA.
 *
 * Wire format (confirmed by several independent bot projects, Nov 2026):
 *   Message.audioStickerMessage            field 134  (FutureProofMessage)
 *     └─ .message                          field 1    (Message)
 *          └─ .stickerMessage              field 26
 *               └─ .audioMessage           field 26   (new, not in Baileys 6.7 WAProto)
 *
 * Baileys' bundled WAProto doesn't know field 134 / StickerMessage.audioMessage,
 * so the normal sendMessage() path can't send it. This plugin therefore:
 *   1. builds + uploads the WebP sticker and the OGG/Opus audio with Baileys' own
 *      prepareWAMessageMedia (so encryption/upload are handled natively),
 *   2. hand-assembles the protobuf bytes of the 134 wrapper,
 *   3. installs a tiny, idempotent wrapper around proto.Message.encode that appends
 *      those bytes when it sees our one-shot marker,
 *   4. sends through sock.relayMessage (the stanza goes out as type="text", which is
 *      what phones accept; type="media" gets silently dropped).
 *
 * If WAProto is ever upgraded to include audioStickerMessage natively, this still
 * works (we bypass it), and you can later swap step 2-4 for a plain sendMessage.
 *
 * Usage:
 *   Video + caption .sa  (or reply to a video with .sa)  → animated sticker + its own sound
 *   Image + caption .sa, replying to a voice note/audio  → static sticker + that audio
 *   Reply to a voice note/audio with .sa                 → saves it for 3 min
 *   Reply to an image/sticker with .sa                   → uses the saved audio
 *   Flags: crop (square; add up/down/left/right to choose which part is kept), low (smaller file), a number = seconds (video / animated sticker max 20, default 10; still image max 10)
 */

const { parseCropDir, squareCrop } = require('../utils/cropDir');
const { downloadContentFromMessage, prepareWAMessageMedia, generateMessageID, getContentType, proto } =
    require('@whiskeysockets/baileys');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const WebP = require('node-webpmux');
const { isAnimatedWebp, extractFrames } = require('../utils/animSticker');

// ───────────────────────── settings ─────────────────────────

const { authorFor } = require('../utils/stickerMeta');
const DEFAULT_PACKNAME = '❀𝑬𝒍 𝒔𝒐𝒏𝒊𝒅𝒐 𝒅𝒆 𝑨𝒌𝒖𝒎𝒂❀';   // its own special pack name; only the author is shared

const MAX_STICKER_BYTES = 950 * 1000;        // WhatsApp's sticker ceiling is ~1 MB; keep a margin
const MAX_INPUT_BYTES = 25 * 1024 * 1024;    // refuse absurd downloads
const MAX_PENDING_AUDIO_BYTES = 5 * 1024 * 1024;
const PENDING_TTL_MS = 3 * 60 * 1000;

const IMAGE_AUDIO_DEFAULT_SEC = 10;          // WhatsApp's own limit for image stickers
const IMAGE_AUDIO_MAX_SEC = 10;
const VIDEO_DEFAULT_SEC = 10;                // WhatsApp keeps ~5s for video-made stickers
const VIDEO_MAX_SEC = 20;                    // longer clips are squeezed harder to stay under ~1 MB

const AUDIO_PTT = false;                     // flip to true if you want it flagged as a voice note
const AUDIO_MIME = 'audio/ogg; codecs=opus';
const FFMPEG_TIMEOUT_MS = 45000;

// ───────────────────────── tiny protobuf helpers ─────────────────────────
const MARK = 'NYRA_SOUND_STICKER:';
const registry = new Map();                  // marker -> { bytes, at }

function varint(n) {
    const out = [];
    while (n > 0x7f) { out.push((n & 0x7f) | 0x80); n >>>= 7; }
    out.push(n);
    return Buffer.from(out);
}
function field(num, payload) {               // length-delimited field
    return Buffer.concat([varint((num << 3) | 2), varint(payload.length), payload]);
}

/** FutureProofMessage bytes: { message(1): Message{ stickerMessage(26): Sticker{…, audioMessage(26)} } } */
function buildAudioStickerBytes(stickerMsg, audioMsg) {
    const stickerBytes = Buffer.concat([
        Buffer.from(proto.Message.StickerMessage.encode(stickerMsg).finish()),
        field(26, Buffer.from(proto.Message.AudioMessage.encode(audioMsg).finish()))
    ]);
    return field(1, field(26, stickerBytes));
}

function registerPayload(bytes) {
    const now = Date.now();
    for (const [k, v] of registry) if (now - v.at > 10 * 60 * 1000) registry.delete(k);
    if (registry.size > 100) registry.delete(registry.keys().next().value);
    const marker = MARK + generateMessageID();
    registry.set(marker, { bytes, at: now });
    return marker;
}

/** Idempotent. Returns true if the encode hook is active. */
function installEncodeHook() {
    try {
        const M = proto.Message;
        if (M.encode && M.encode.__nyraSoundSticker) return true;
        const orig = M.encode;
        const hooked = function encode(m, w) {
            const entry = (m && typeof m.conversation === 'string' && m.conversation.startsWith(MARK))
                ? registry.get(m.conversation) : null;
            if (!entry) return orig.call(this, m, w);
            // encode every other known field normally, minus our marker text…
            const copy = Object.assign(Object.create(Object.getPrototypeOf(m)), m);
            copy.conversation = undefined;
            const writer = orig.call(this, copy, w);
            // …then append field 134 (tag = 134<<3 | 2 = 1074)
            writer.uint32(1074).bytes(entry.bytes);
            return writer;
        };
        hooked.__nyraSoundSticker = true;
        M.encode = hooked;
        return true;
    } catch (e) {
        console.error('[soundsticker] could not install encode hook:', e.message);
        return false;
    }
}
const HOOK_OK = installEncodeHook();

// ───────────────────────── ffmpeg helpers ─────────────────────────
function run(bin, args, timeout = FFMPEG_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        execFile(bin, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) {
                const why = err.killed ? 'process timed out' : String(stderr || err.message).slice(-400);
                return reject(new Error(`${bin}: ${why}`));
            }
            resolve(String(stdout));
        });
    });
}

async function probe(file) {
    const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file], 15000);
    const j = JSON.parse(out || '{}');
    const streams = j.streams || [];
    return {
        hasAudio: streams.some(s => s.codec_type === 'audio'),
        hasVideo: streams.some(s => s.codec_type === 'video'),
        duration: parseFloat(j.format?.duration) || 0
    };
}

/** Audio → mono OGG/Opus. The extra opus flags are REQUIRED: without them the sticker shows but won't play. */
async function makeOpus(input, output, seconds) {
    await run('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y', '-i', input,
        '-vn', '-t', String(seconds), '-ac', '1', '-ar', '48000',
        '-c:a', 'libopus', '-b:a', '32k',
        '-vbr', 'on', '-compression_level', '10', '-frame_duration', '20',
        '-avoid_negative_ts', 'make_zero', '-f', 'ogg', output
    ]);
}

function scaleFilter(size, crop, dir) {
    return crop
        ? `${squareCrop(dir)},scale=${size}:${size},format=rgba`
        : `scale=${size}:${size}:force_original_aspect_ratio=decrease,format=rgba,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=#00000000`;
}

async function makeWebp({ input, inputArgs, output, animated, crop, cropDir, seconds, low }) {
    const attempts = animated
        ? (low ? [{ s: 384, fps: 10, q: 30 }, { s: 320, fps: 8, q: 20 }, { s: 288, fps: 8, q: 15 }, { s: 256, fps: 6, q: 10 }]
               : [{ s: 512, fps: 12, q: 50 }, { s: 512, fps: 10, q: 35 }, { s: 384, fps: 10, q: 30 }, { s: 320, fps: 8, q: 20 },
                  { s: 288, fps: 8, q: 15 }, { s: 256, fps: 6, q: 10 }])
        : (low ? [{ s: 384, q: 40 }, { s: 320, q: 30 }]
               : [{ s: 512, q: 80 }, { s: 512, q: 60 }, { s: 512, q: 40 }, { s: 384, q: 40 }]);

    for (const a of attempts) {
        const vf = scaleFilter(a.s, crop, cropDir) + (animated ? `,fps=${a.fps}` : '');
        const args = ['-hide_banner', '-loglevel', 'error', '-y', ...(inputArgs || ['-i', input])];
        if (animated) args.push('-t', String(seconds), '-an', '-loop', '0');
        else args.push('-frames:v', '1');
        args.push('-vf', vf, '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(a.q), output);
        await run('ffmpeg', args);

        const raw = fs.readFileSync(output);
        const withMeta = raw; // metadata added by caller; leave ~10 KB headroom via MAX_STICKER_BYTES
        if (withMeta.length <= MAX_STICKER_BYTES - 10 * 1000) return { size: a.s };
    }
    throw new Error('STICKER_TOO_BIG');
}

async function addMetadata(webpBuffer, packname, author) {
    try {
        const img = new WebP.Image();
        await img.load(webpBuffer);
        const json = {
            'sticker-pack-id': crypto.randomBytes(32).toString('hex'),
            'sticker-pack-name': packname,
            'sticker-pack-publisher': author,
            'emojis': ['🔊']
        };
        const exifAttr = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
        const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8');
        const exif = Buffer.concat([exifAttr, jsonBuffer]);
        exif.writeUIntLE(jsonBuffer.length, 14, 4);
        img.exif = exif;
        return await img.save(null);
    } catch (e) {
        console.error('[soundsticker] metadata injection error:', e.message);
        return webpBuffer;
    }
}

// ───────────────────────── message helpers ─────────────────────────
async function download(node, kind) {
    if (node?.fileLength && Number(node.fileLength) > MAX_INPUT_BYTES) throw new Error('INPUT_TOO_BIG');
    const stream = await downloadContentFromMessage(node, kind);
    const chunks = [];
    let total = 0;
    for await (const c of stream) {
        total += c.length;
        if (total > MAX_INPUT_BYTES) throw new Error('INPUT_TOO_BIG');
        chunks.push(c);
    }
    const buf = Buffer.concat(chunks);
    if (!buf.length) throw new Error('EMPTY_DOWNLOAD');
    return buf;
}

/** Quoted content without its own nested contextInfo (same trim Baileys does when quoting). */
function slimQuoted(content) {
    if (!content) return content;
    const type = getContentType(content);
    const inner = type && content[type];
    if (inner && typeof inner === 'object' && inner.contextInfo) {
        const { contextInfo, ...rest } = inner;
        return { [type]: rest };
    }
    return content;
}

const pendingAudio = new Map(); // sender -> { buf, at }
function takePending(sender) {
    const p = pendingAudio.get(sender);
    if (!p) return null;
    pendingAudio.delete(sender);
    return Date.now() - p.at <= PENDING_TTL_MS ? p.buf : null;
}


const react = (sock, chat, msg, emoji) =>
    msg?.key?.id ? sock.sendMessage(chat, { react: { text: emoji, key: msg.key } }).catch(() => {}) : Promise.resolve();

// ───────────────────────── sender ─────────────────────────
async function sendSoundSticker(sock, jid, { webp, ogg, seconds, animated, msg }) {
    const upload = sock.waUploadToServer;
    const stk = await prepareWAMessageMedia({ sticker: webp }, { upload });
    const aud = await prepareWAMessageMedia({ audio: ogg, mimetype: AUDIO_MIME, ptt: AUDIO_PTT, seconds }, { upload });

    const sticker = stk.stickerMessage;
    sticker.isAnimated = !!animated;
    sticker.width = 512;
    sticker.height = 512;

    // Quote the command message + keep disappearing-chat timer (inside the sticker's own contextInfo)
    const ci = {};
    const expiration = msg?.message?.[msg?.type]?.contextInfo?.expiration;
    if (expiration) ci.expiration = expiration;
    if (msg?.key?.id && !(msg.fromMe && !msg.isGroup)) {
        ci.stanzaId = msg.key.id;
        ci.participant = msg.key.participant || msg.key.remoteJid;
        ci.quotedMessage = slimQuoted(msg.message);
    }
    if (Object.keys(ci).length) sticker.contextInfo = ci;

    const bytes = buildAudioStickerBytes(sticker, aud.audioMessage);
    const marker = registerPayload(bytes);
    const message = proto.Message.create({ conversation: marker });
    await sock.relayMessage(jid, message, { messageId: generateMessageID() });
}

// ───────────────────────── command ─────────────────────────
const runSoundSticker = async ({ sock, msg, remoteJid, param, PREFIX, prefix, commandName }) => {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const p = PREFIX || prefix || '.';
    const sender = msg?.key?.participant || msg?.participant || chat;   // same keying as .packname
    const userKey = msg?.sender || sender;

    const args = String(param || '').toLowerCase().split(/\s+/).filter(Boolean);
    const cropDir = parseCropDir(args);                       // up / down / left / right
    const crop = args.includes('crop') || args.includes('c') || !!cropDir;
    const low = args.includes('low') || args.includes('l');
    const numArg = args.map(Number).find(n => Number.isFinite(n) && n > 0);

    // classify what we were given
    const own = msg?.message || {};
    const q = msg?.quoted?.message || null;
    const direct = own.videoMessage ? { kind: 'video', node: own.videoMessage }
                 : own.imageMessage ? { kind: 'image', node: own.imageMessage } : null;
    const quotedMedia = q?.videoMessage ? { kind: 'video', node: q.videoMessage }
                      : q?.imageMessage ? { kind: 'image', node: q.imageMessage }
                      : q?.stickerMessage ? { kind: 'sticker', node: q.stickerMessage } : null;
    const quotedAudio = q?.audioMessage || null;
    const media = direct || quotedMedia;

    const help = () => msg.reply(line(
        `(￢_￢) Sound stickers — how to use:\n` +
        `• video (or reply to one) + ${p}sa → animated sticker with its own sound\n` +
        `• image + ${p}sa while replying to a voice note/audio → sticker with that sound\n` +
        `• or reply to a voice note with ${p}sa first, then reply to an image/sticker (animated ones too) with ${p}sa\n` +
        `Flags: crop (or up / down to keep the top / bottom) · low · a number for seconds (e.g. ${p}sa 6)`
    ));

    // Step 1 of the two-step flow: audio only → stash it
    if (!media && quotedAudio) {
        try {
            const buf = await download(quotedAudio, 'audio');
            if (buf.length > MAX_PENDING_AUDIO_BYTES) throw new Error('INPUT_TOO_BIG');
            pendingAudio.set(userKey, { buf, at: Date.now() });
            await react(sock, chat, msg, '🔊');
            return msg.reply(line(`(＾▽＾) Got the audio. Now reply to an image or sticker with ${p}sa within 3 minutes.`));
        } catch (e) {
            await react(sock, chat, msg, '❌');
            return msg.reply(line(`(╥﹏╥) Couldn't grab that audio (${e.message === 'INPUT_TOO_BIG' ? 'too large' : 'download failed'}).`));
        }
    }
    if (!media) return help();

    if (!HOOK_OK) {
        await react(sock, chat, msg, '❌');
        return msg.reply(line(`(╥﹏╥) This Baileys build doesn't let me hook sticker encoding, so sound stickers are unavailable. Check the console for "[soundsticker]".`));
    }
    // 'video' brings its own audio; an animated sticker is visual-only (audio comes from a voice note, like images)
    const isVideo = media.kind === 'video';
    let animated = isVideo;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-ss-'));
    const f = n => path.join(dir, n);

    try {
        await react(sock, chat, msg, '⏳');

        // ── resolve the audio source ──
        let audioFrom = null; // 'quoted' | 'pending' | 'video'
        let audioBuf = null;
        if (direct && quotedAudio) { audioBuf = await download(quotedAudio, 'audio'); audioFrom = 'quoted'; }
        else if (!direct && !isVideo) {
            const pend = takePending(userKey);
            if (pend) { audioBuf = pend; audioFrom = 'pending'; }
        }
        if (!audioBuf && !isVideo) {
            await react(sock, chat, msg, '⚠️');
            return help();
        }

        // ── image/video input ──
        const mediaBuf = await download(media.node, media.kind === 'sticker' ? 'sticker' : media.kind);
        let inputArgs = null;
        let stickerSeconds = Infinity;
        let inFile;
        if (media.kind === 'sticker' && isAnimatedWebp(mediaBuf)) {
            // animated sticker: split into transparent frames, then treat as an animated visual
            animated = true;
            const frames = await extractFrames(mediaBuf, dir, { maxFrames: 400, maxSeconds: VIDEO_MAX_SEC });
            stickerSeconds = frames.total;
            inputArgs = ['-f', 'concat', '-safe', '0', '-i', frames.list];
            inFile = frames.list;
        } else {
            inFile = f(isVideo ? 'in.mp4' : (media.kind === 'sticker' ? 'in.webp' : 'in.jpg'));
            fs.writeFileSync(inFile, mediaBuf);
        }

        let seconds;
        let audioSrcFile;
        if (isVideo) {
            const info = await probe(inFile);
            seconds = Math.min(numArg || VIDEO_DEFAULT_SEC, VIDEO_MAX_SEC, info.duration || VIDEO_MAX_SEC);
            if (audioBuf) { audioSrcFile = f('aud_in'); fs.writeFileSync(audioSrcFile, audioBuf); }
            else if (info.hasAudio) { audioSrcFile = inFile; audioFrom = 'video'; }
            else {
                await react(sock, chat, msg, '⚠️');
                return msg.reply(line(`(・_・;) That video has no sound. Reply to a voice note/audio when sending it, or use a clip with audio.`));
            }
        } else {
            audioSrcFile = f('aud_in');
            fs.writeFileSync(audioSrcFile, audioBuf);
            const info = await probe(audioSrcFile);
            if (!info.hasAudio) throw new Error('NO_AUDIO_STREAM');
            const cap = animated ? VIDEO_MAX_SEC : IMAGE_AUDIO_MAX_SEC;   // animated stickers get the longer limit
            seconds = Math.min(numArg || (animated ? VIDEO_DEFAULT_SEC : IMAGE_AUDIO_DEFAULT_SEC), cap, info.duration || cap);
        }
        seconds = Math.max(1, Math.round(seconds * 10) / 10);

        // ── encode ──
        const oggFile = f('out.ogg');
        const webpFile = f('out.webp');
        await makeOpus(audioSrcFile, oggFile, seconds);
        // an animated sticker plays on a loop, so the picture only needs its own length (capped by the audio length)
        const visualSeconds = Math.max(0.5, Math.min(seconds, stickerSeconds));
        await makeWebp({ input: inFile, inputArgs, output: webpFile, animated, crop, cropDir, seconds: visualSeconds, low });

        const cfg = global.userStickerSettings?.get(sender);
        const webp = await addMetadata(fs.readFileSync(webpFile), cfg?.packname || DEFAULT_PACKNAME, cfg?.author || authorFor(msg));
        if (webp.length > MAX_STICKER_BYTES) throw new Error('STICKER_TOO_BIG');
        const ogg = fs.readFileSync(oggFile);

        await sendSoundSticker(sock, chat, { webp, ogg, seconds: Math.ceil(seconds), animated, msg });
        await react(sock, chat, msg, '✅');
    } catch (e) {
        console.error('[soundsticker] error:', e.message);
        await react(sock, chat, msg, '❌');
        const reasons = {
            STICKER_TOO_BIG: `That came out too big. Try ${p}sa low, crop it, or use a shorter clip.`,
            INPUT_TOO_BIG: `That file is too large to process.`,
            EMPTY_DOWNLOAD: `I couldn't download that media. It may have expired — resend it.`,
            NO_AUDIO_STREAM: `That audio file couldn't be read.`
        };
        await msg.reply(line(`(╥﹏╥) ${reasons[e.message] || 'Something went wrong making that sound sticker. Make sure ffmpeg (with libopus + libwebp) is installed.'}`));
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
};

module.exports = {
    name: 'soundsticker',
    aliases: ['sa', 'sound', 'audiosticker', 'stickersound'],
    command: ['soundsticker', 'sa', 'sound', 'audiosticker', 'stickersound'],
    category: 'converter',
    description: 'Makes a WhatsApp sound sticker (sticker + tap-to-play audio) from a video, or an image + audio.',
    cooldown: 8,
    enabled: true,

    exec: async (ctx) => runSoundSticker(ctx),
    execute: async (ctx) => runSoundSticker(ctx),

    // exposed for tests only
    _internals: { buildAudioStickerBytes, installEncodeHook, registerPayload, registry, MARK }
};
