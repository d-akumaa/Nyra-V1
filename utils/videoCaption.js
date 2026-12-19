'use strict';
/**
 * Twitter / "meme page" style captions for videos and GIFs: a white banner on TOP with bold black text,
 * the clip underneath. (.cap does the classic Impact text on images; this is the other style, for video.)
 *
 *   captionVideo(buffer, { text, maxSeconds = 20 }) -> { buffer, seconds, trimmed, hasAudio }
 *
 * Long clips are cut to the first `maxSeconds` so one big upload can't tie the bot up.
 */
const fs = require('fs');
const path = require('path');
const mediaIn = require('./mediaIn');

const FONT_FILE = path.join(__dirname, '..', 'assets', 'fonts', 'LiberationSans-Bold.ttf');
const FONT_FAMILY = 'Nyra Caption';
const MAX_SECONDS = 20;
const MIN_W = 360, MAX_W = 720;
const MAX_LINES = 5;
const even = n => Math.max(2, Math.round(n / 2) * 2);

let fontReady = false;
function ensureFont(canvasMod) {
    if (fontReady) return;
    try { canvasMod.GlobalFonts.registerFromPath(FONT_FILE, FONT_FAMILY); fontReady = true; }
    catch (e) { console.error('[vcap] could not load caption font:', e.message); }
}

function wrap(ctx, text, maxWidth) {
    const lines = [];
    let cur = '';
    for (const word of String(text).split(/\s+/).filter(Boolean)) {
        const tryLine = cur ? `${cur} ${word}` : word;
        if (cur && ctx.measureText(tryLine).width > maxWidth) { lines.push(cur); cur = word; } else cur = tryLine;
    }
    if (cur) lines.push(cur);
    return lines;
}

/** Layout only (no drawing): font size, wrapped lines and banner height for this width. */
function layout(ctx, text, width) {
    const padX = Math.round(width * 0.045);
    let size = Math.max(18, Math.round(width * 0.068));
    let lines;
    for (;;) {
        ctx.font = `${size}px "${FONT_FAMILY}"`;
        lines = wrap(ctx, text, width - padX * 2);
        if (lines.length <= MAX_LINES || size <= 14) break;
        size -= 2;
    }
    const lineH = Math.round(size * 1.22), padY = Math.round(size * 0.6);
    return { size, lines, lineH, padX, padY, height: even(lines.length * lineH + padY * 2) };
}

/** White banner PNG with the caption: { png, height }. */
async function renderBanner(text, width, canvasMod = require('@napi-rs/canvas')) {
    ensureFont(canvasMod);
    const probe = canvasMod.createCanvas(width, 10).getContext('2d');
    const L = layout(probe, text, width);
    const canvas = canvasMod.createCanvas(width, L.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, width, L.height);
    ctx.fillStyle = '#000000'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.font = `${L.size}px "${FONT_FAMILY}"`;
    L.lines.forEach((ln, i) => ctx.fillText(ln, width / 2, L.padY + i * L.lineH));
    return { png: await canvas.encode('png'), height: L.height };
}

/** ffmpeg arguments: scale to the banner width, pad white room on top, lay the banner over it. */
function buildArgs({ input, banner, output, width, bannerH, seconds, hasAudio, crf = 26 }) {
    const filter = `[0:v]scale=${width}:-2,setsar=1,pad=${width}:ih+${bannerH}:0:${bannerH}:white[p];[p][1:v]overlay=0:0:format=auto[v]`;
    return ['-t', String(seconds), '-i', input, '-i', banner, '-filter_complex', filter, '-map', '[v]',
        ...(hasAudio ? ['-map', '0:a?', '-c:a', 'aac', '-b:a', '96k'] : ['-an']),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output];
}

async function probeVideo(file) {
    const run = args => new Promise(resolve => require('child_process').execFile('ffprobe', args, { timeout: 15000 }, (e, out) => resolve(e ? '' : String(out))));
    const wh = (await run(['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file])).trim().split(',').map(Number);
    const audio = (await run(['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file])).trim() === 'audio';
    return { w: wh[0] || 0, h: wh[1] || 0, audio, seconds: await mediaIn.probeSeconds(file) };
}

async function captionVideo(buffer, { text, maxSeconds = MAX_SECONDS, render = renderBanner, run = mediaIn.ffmpeg } = {}) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) throw new Error('no caption text');
    return mediaIn.withTemp(async dir => {
        const input = path.join(dir, 'in.bin'), banner = path.join(dir, 'banner.png'), output = path.join(dir, 'out.mp4');
        fs.writeFileSync(input, buffer);
        const info = await probeVideo(input);
        if (!info.w || !info.h) throw new Error('could not read that video');
        const width = even(Math.min(MAX_W, Math.max(MIN_W, info.w)));
        const total = info.seconds || maxSeconds;
        const seconds = Math.min(total, maxSeconds);
        const { png, height } = await render(clean.slice(0, 300), width);
        fs.writeFileSync(banner, png);
        let crf = 26, out;
        for (let attempt = 0; attempt < 2; attempt++) {                   // a second, smaller pass if it came out huge
            await run(buildArgs({ input, banner, output, width, bannerH: height, seconds: seconds.toFixed(2), hasAudio: info.audio, crf }), 90000);
            out = fs.readFileSync(output);
            if (out.length <= 15 * 1024 * 1024) break;
            crf = 33;
        }
        return { buffer: out, seconds, trimmed: total > maxSeconds + 0.25, hasAudio: info.audio };
    });
}

module.exports = { captionVideo, renderBanner, layout, wrap, buildArgs, MAX_SECONDS };
