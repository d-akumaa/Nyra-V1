/**
 * Animated WebP (animated sticker) support, with no extra dependencies.
 *
 * ffmpeg can encode animated WebP but cannot DECODE it, so `ffmpeg -i sticker.webp`
 * fails for animated stickers. This module parses the RIFF container itself,
 * splits it into frames, lets ffmpeg decode each (static) frame, and composites
 * them onto a canvas (honouring offsets, blend and dispose flags).
 *
 *   extractFrames(buf, dir)      -> { width, height, frames:[{file, duration}], total, list }
 *   animatedWebpToMp4(buf, out)  -> mp4 file (transparent areas flattened onto `bg`)
 *
 * `list` is an ffmpeg concat-demuxer file: use it as
 *   ffmpeg -f concat -safe 0 -i <list> ...
 * and transparency is kept (frames are RGBA PNGs).
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const MAX_FRAMES = 150;
const MAX_SECONDS = 12;
const FFMPEG_TIMEOUT_MS = 30000;

function run(args, timeout = FFMPEG_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args],
            { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, _o, stderr) => {
                if (err) return reject(new Error(`ffmpeg: ${err.killed ? 'timed out' : String(stderr || err.message).slice(-300)}`));
                resolve();
            });
    });
}

const u24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);

/** True when `buf` is a WebP file that actually contains an animation. */
function isAnimatedWebp(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 21) return false;
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return false;
    if (buf.toString('ascii', 12, 16) !== 'VP8X') return false;
    return (buf[20] & 0x02) !== 0;   // animation flag
}

/** Walks the RIFF chunks and returns canvas size + raw ANMF frames. */
function parseAnimatedWebp(buf) {
    if (!isAnimatedWebp(buf)) throw new Error('NOT_ANIMATED_WEBP');
    const width = u24(buf, 24) + 1;
    const height = u24(buf, 27) + 1;
    const frames = [];
    let pos = 12;
    while (pos + 8 <= buf.length) {
        const id = buf.toString('ascii', pos, pos + 4);
        const size = buf.readUInt32LE(pos + 4);
        const start = pos + 8;
        const end = Math.min(start + size, buf.length);
        if (id === 'ANMF' && end - start > 16) {
            const flags = buf[start + 15];
            frames.push({
                x: u24(buf, start) * 2,
                y: u24(buf, start + 3) * 2,
                w: u24(buf, start + 6) + 1,
                h: u24(buf, start + 9) + 1,
                duration: u24(buf, start + 12),
                dispose: !!(flags & 1),      // 1 = clear to transparent after showing
                noBlend: !!(flags & 2),      // 1 = replace pixels instead of alpha-blending
                data: buf.subarray(start + 16, end)   // [ALPH] + VP8/VP8L sub-chunks
            });
        }
        pos = start + size + (size & 1);
    }
    if (!frames.length) throw new Error('NO_FRAMES');
    return { width, height, frames };
}

/** Wraps one frame's image chunks into a standalone, ffmpeg-decodable WebP (with alpha flag). */
function standaloneWebp(frame) {
    const vp8x = Buffer.alloc(18);
    vp8x.write('VP8X', 0, 'ascii');
    vp8x.writeUInt32LE(10, 4);
    vp8x[8] = 0x10;                                  // alpha present
    // layout: [0-3]'VP8X' [4-7]size [8]flags [9-11]rsvd [12-14]w-1 [15-17]h-1
    vp8x.writeUIntLE(frame.w - 1, 12, 3);
    vp8x.writeUIntLE(frame.h - 1, 15, 3);
    const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), vp8x, frame.data]);
    const head = Buffer.alloc(8);
    head.write('RIFF', 0, 'ascii');
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body]);
}

/**
 * Splits an animated WebP into full-canvas RGBA PNG frames inside `dir`.
 * @returns {{width:number,height:number,frames:{file:string,duration:number}[],total:number,list:string}}
 *          durations are seconds; `total` is the summed length (after caps).
 */
async function extractFrames(buf, dirIn, { maxFrames = MAX_FRAMES, maxSeconds = MAX_SECONDS } = {}) {
    const dir = path.resolve(dirIn);
    const { width, height, frames } = parseAnimatedWebp(buf);

    // canvas starts fully transparent
    let canvas = path.join(dir, 'canvas_0.png');
    await run(['-f', 'lavfi', '-i', `color=c=black@0:s=${width}x${height},format=rgba`, '-frames:v', '1', canvas]);

    const out = [];
    let total = 0;
    let prev = null;
    for (let i = 0; i < frames.length && out.length < maxFrames && total < maxSeconds; i++) {
        const fr = frames[i];
        const raw = path.join(dir, `raw_${i}.webp`);
        fs.writeFileSync(raw, standaloneWebp(fr));

        const next = path.join(dir, `frame_${String(i).padStart(4, '0')}.png`);
        const box = (r) => `drawbox=x=${r.x}:y=${r.y}:w=${r.w}:h=${r.h}:color=black@0:t=fill:replace=1`;
        const chain = [];
        if (prev && prev.dispose) chain.push(box(prev));    // previous frame asked to be cleared
        if (fr.noBlend) chain.push(box(fr));                // this frame replaces, not blends
        const base = chain.length ? `[0:v]${chain.join(',')}[b];[b][1:v]` : '[0:v][1:v]';
        await run([
            '-i', canvas, '-i', raw,
            '-filter_complex', `${base}overlay=x=${fr.x}:y=${fr.y}:format=auto,format=rgba`,
            '-frames:v', '1', next
        ]);
        try { fs.unlinkSync(raw); } catch (_) {}

        const dur = Math.max(0.02, (fr.duration || 100) / 1000);
        out.push({ file: next, duration: dur });
        total += dur;
        canvas = next;
        prev = fr;
    }
    if (!out.length) throw new Error('NO_FRAMES');

    // concat-demuxer list (last file repeated so its duration is honoured)
    const esc = p => p.replace(/'/g, `'\\''`);
    const lines = [];
    for (const f of out) lines.push(`file '${esc(f.file)}'`, `duration ${f.duration.toFixed(3)}`);
    lines.push(`file '${esc(out[out.length - 1].file)}'`);
    const list = path.join(dir, 'frames.txt');
    fs.writeFileSync(list, lines.join('\n') + '\n');

    return { width, height, frames: out, total, list };
}

/**
 * Animated sticker -> H.264 mp4 (no audio). Transparent areas become `bg`.
 * @param {Buffer} buf       animated webp
 * @param {string} outFile   .mp4 path
 * @param {string} workDir   scratch dir (must exist)
 */
async function animatedWebpToMp4(buf, outFile, workDir, { bg = 'black', fps = 15, size = 512 } = {}) {
    const { width, height, list } = await extractFrames(buf, workDir);
    await run([
        '-f', 'lavfi', '-i', `color=c=${bg}:s=${width}x${height}`,
        '-f', 'concat', '-safe', '0', '-i', list,
        '-filter_complex',
        `[0:v][1:v]overlay=shortest=1,fps=${fps},scale=${size}:-2:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-movflags', '+faststart', '-an', outFile
    ]);
    return outFile;
}

module.exports = { isAnimatedWebp, parseAnimatedWebp, extractFrames, animatedWebpToMp4 };
