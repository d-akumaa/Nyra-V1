'use strict';
/** Get the media of a message (or the one it replies to) as a Buffer, plus small ffmpeg helpers. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const KINDS = { image: 'imageMessage', video: 'videoMessage', audio: 'audioMessage', sticker: 'stickerMessage' };

/** { kind, node } for the first wanted media on the message or on what it replies to; null when none. */
function findMedia(msg, kinds) {
    const places = [msg?.message, msg?.quoted?.message];
    for (const m of places) {
        if (!m) continue;
        for (const kind of kinds) { if (m[KINDS[kind]]) return { kind, node: m[KINDS[kind]] }; }
    }
    return null;
}

async function download(node, kind) {
    const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
    const stream = await downloadContentFromMessage(node, kind);
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
}

function ffmpeg(args, timeout = 40000) {
    return new Promise((resolve, reject) => execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args],
        { timeout, maxBuffer: 4 * 1024 * 1024 }, (e, _o, err) => e ? reject(new Error(String(err || e.message).slice(-300))) : resolve()));
}

function probeSeconds(file) {
    return new Promise(resolve => execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 15000 },
        (e, out) => resolve(e ? 0 : (parseFloat(out) || 0))));
}

/** Run fn(dir) in a throwaway temp dir. */
async function withTemp(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-in-'));
    try { return await fn(dir); } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* cleanup */ } }
}

/** Any image/sticker/video buffer -> JPEG buffer (video: a frame ~1s in; sticker: first frame). */
async function toJpeg(buffer, kind) {
    if (kind === 'image' && buffer.length < 4 * 1024 * 1024) return buffer;
    return withTemp(async dir => {
        const inp = path.join(dir, 'in.bin'), out = path.join(dir, 'out.jpg');
        fs.writeFileSync(inp, buffer);
        const seek = kind === 'video' ? ['-ss', '1'] : [];
        const vf = 'scale=1024:1024:force_original_aspect_ratio=decrease,format=yuvj420p';
        try { await ffmpeg([...seek, '-i', inp, '-frames:v', '1', '-vf', vf, out]); }
        catch (e) { await ffmpeg(['-i', inp, '-frames:v', '1', '-vf', vf, out]); }   // clip shorter than 1s
        return fs.readFileSync(out);
    });
}

/** Audio or video buffer -> ~15 s mono mp3 clip taken from the middle (best for song recognition). */
async function toClip(buffer, seconds = 15) {
    return withTemp(async dir => {
        const inp = path.join(dir, 'in.bin'), out = path.join(dir, 'clip.mp3');
        fs.writeFileSync(inp, buffer);
        const total = await probeSeconds(inp);
        const start = total > seconds + 2 ? Math.max(0, total / 2 - seconds / 2) : 0;
        await ffmpeg(['-ss', start.toFixed(1), '-i', inp, '-t', String(seconds), '-vn', '-ac', '1', '-ar', '44100', '-b:a', '128k', out]);
        return fs.readFileSync(out);
    });
}

module.exports = { findMedia, download, toJpeg, toClip, ffmpeg, probeSeconds, withTemp };
