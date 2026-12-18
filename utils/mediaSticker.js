'use strict';
/**
 * Any picture / video / GIF buffer -> a WhatsApp sticker WebP (512x512 canvas, no metadata), that always fits.
 *
 * WhatsApp refuses stickers over ~1 MB, so instead of failing we step down a ladder (same idea as .sl, then lower):
 *   video / gif   512 q55 -> 512 q40 -> 384 q25 (= .sl) -> 320 q18 -> 256 q12     (fewer fps / seconds each step)
 *   picture       lossless -> q80 -> q60 -> q40 (512) -> q40 (384)
 * and returns the first one that fits.
 *
 *   toSticker(buffer, { kind: 'photo'|'video'|'gif', crop, dir, maxBytes, run }) -> { buffer, rung, shrunk }
 *   crop: keep a centred square (dir = up/down/left/right chooses which part) instead of padding the whole picture
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { cropChain } = require('./stickerTrim');

const MAX_BYTES = 950 * 1000;        // WhatsApp's ceiling is ~1 MB; keep a margin for the metadata added later
const FFMPEG_TIMEOUT_MS = 40000;

const VIDEO_RUNGS = [
    { size: 512, fps: 12, sec: 7, q: 55, preset: 'default' },
    { size: 512, fps: 10, sec: 6, q: 40, preset: 'default' },
    { size: 384, fps: 10, sec: 5, q: 25, preset: 'icon' },
    { size: 320, fps: 8, sec: 4, q: 18, preset: 'icon' },
    { size: 256, fps: 8, sec: 3, q: 12, preset: 'icon' }
];
const PHOTO_RUNGS = [
    { size: 512, lossless: true },
    { size: 512, q: 80 }, { size: 512, q: 60 }, { size: 512, q: 40 }, { size: 384, q: 40 }
];

const defaultRun = args => new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
        (err, _o, stderr) => err ? reject(new Error(String(stderr || err.message).slice(-300))) : resolve());
});

/** The -vf chain: whole picture padded to a square (default) or a centred / directional square crop. */
function filterFor({ size, fps }, { crop, dir }) {
    const base = crop
        ? cropChain({ dir, size })
        : `scale=${size}:${size}:force_original_aspect_ratio=decrease,format=rgba,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=#00000000`;
    return fps ? `${base},fps=${fps}` : base;
}

function argsFor(input, output, rung, kind, opts) {
    const vf = filterFor(rung, opts);
    if (kind === 'photo') {
        return ['-i', input, '-vf', vf, '-c:v', 'libwebp', ...(rung.lossless ? ['-lossless', '1'] : ['-lossless', '0', '-q:v', String(rung.q)]), output];
    }
    return ['-i', input, '-t', String(rung.sec), '-vf', vf, '-loop', '0', '-an', '-vsync', '0',
        '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(rung.q), '-preset', rung.preset, output];
}

async function toSticker(buffer, { kind = 'video', crop = false, dir = null, maxBytes = MAX_BYTES, run = defaultRun } = {}) {
    const rungs = kind === 'photo' ? PHOTO_RUNGS : VIDEO_RUNGS;
    const dirPath = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-xs-'));
    const input = path.join(dirPath, 'in.bin');
    const output = path.join(dirPath, 'out.webp');
    try {
        fs.writeFileSync(input, buffer);
        let best = null, lastErr = null;
        for (let i = 0; i < rungs.length; i++) {
            try {
                try { fs.rmSync(output, { force: true }); } catch { /* none yet */ }
                await run(argsFor(input, output, rungs[i], kind, { crop, dir }));
                const out = fs.readFileSync(output);
                if (!out.length) throw new Error('ffmpeg made an empty file');
                if (!best || out.length < best.buffer.length) best = { buffer: out, rung: i };
                if (out.length <= maxBytes) return { buffer: out, rung: i, shrunk: i > 0 };
            } catch (e) { lastErr = e; }
        }
        if (best && best.buffer.length <= maxBytes * 1.04) return { ...best, shrunk: best.rung > 0 };   // within the margin we left
        throw lastErr || new Error('could not get it under the sticker size limit');
    } finally {
        try { fs.rmSync(dirPath, { recursive: true, force: true }); } catch { /* temp cleanup */ }
    }
}

module.exports = { toSticker, argsFor, filterFor, VIDEO_RUNGS, PHOTO_RUNGS, MAX_BYTES };
