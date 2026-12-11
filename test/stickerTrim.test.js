'use strict';
// Cropping an existing sticker (static and animated). Needs ffmpeg with libwebp; those tests skip without it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const { parseBoxes, parseCanvas, trimFilter, cropChain, detectContentBox } = require('../utils/stickerTrim');
const { extractFrames } = require('../utils/animSticker');

const HAS_FFMPEG = (() => {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
    return r.status === 0 && /libwebp/.test(r.stdout);
})();
const skip = HAS_FFMPEG ? false : 'ffmpeg with libwebp is not installed';

const ff = args => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
const PAD = 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000';
const avg = f => [...execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', f, '-vf', 'scale=1:1,format=rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 20 }).subarray(0, 3)];
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-trim-'));

// ---------- pure parts ----------

test('parseBoxes joins the per-frame boxes and skips empty frames', () => {
    const log = [
        '[Parsed_bbox_1 @ 0x1] n:0 pts:0 x1:10 x2:200 y1:50 y2:300 w:191 h:251',
        '[Parsed_bbox_1 @ 0x1] n:1 pts:1 x1:-1 x2:-1 y1:-1 y2:-1 w:0 h:0',
        '[Parsed_bbox_1 @ 0x1] n:2 pts:2 x1:0 x2:180 y1:60 y2:320 w:181 h:261'
    ].join('\n');
    assert.deepEqual(parseBoxes(log), { x1: 0, x2: 200, y1: 50, y2: 320 });
    assert.equal(parseBoxes('nothing here'), null);
});

test('parseCanvas reads the picture size and ignores hex codes in the codec name', () => {
    assert.deepEqual(parseCanvas('  Stream #0:0: Video: webp, rgba(pc), 512x512, 25 fps'), { w: 512, h: 512 });
    assert.deepEqual(parseCanvas('  Stream #0:0: Video: vp8 (VP8X / 0x58385056), yuva420p, 640x360, 12 fps'), { w: 640, h: 360 });
    assert.equal(parseCanvas('no video'), null);
});

test('trimFilter cuts padding, and does nothing when there is none or the box is bogus', () => {
    assert.equal(trimFilter({ x1: 0, x2: 511, y1: 112, y2: 399, cw: 512, ch: 512 }), 'crop=512:288:0:112,');
    assert.equal(trimFilter({ x1: 0, x2: 511, y1: 0, y2: 511, cw: 512, ch: 512 }), '');
    assert.equal(trimFilter({ x1: 5, x2: 8, y1: 5, y2: 8, cw: 512, ch: 512 }), '');
    assert.equal(trimFilter(null), '');
});

test('cropChain puts the trim first, then the directional crop, then the scale', () => {
    assert.match(cropChain({ trim: 'crop=512:288:0:112,', dir: 'left', size: 512 }), /^crop=512:288:0:112,crop=min\(iw\\,ih\):min\(iw\\,ih\):0:\(ih-oh\)\/2,scale=512:512,format=rgba$/);
    assert.match(cropChain({ dir: null, size: '384' }), /^crop=min\(iw\\,ih\):min\(iw\\,ih\):\(iw-ow\)\/2:\(ih-oh\)\/2,scale=384:384,format=rgba$/);
});

// ---------- real conversions ----------

test('a wide static sticker: crop trims the bars, and left / right keep the matching side', { skip }, async () => {
    const dir = tmp();
    try {
        ff(['-f', 'lavfi', '-i', 'color=c=red:s=320x180,drawbox=x=160:y=0:w=160:h=180:color=blue:t=fill', '-frames:v', '1', '-vf', PAD, '-c:v', 'libwebp', '-lossless', '1', path.join(dir, 's.webp')]);
        const input = ['-i', path.join(dir, 's.webp')];
        const box = await detectContentBox(input);
        assert.deepEqual([box.y1, box.y2], [112, 399], 'finds the real picture inside the canvas');
        const trim = trimFilter(box);
        assert.ok(trim, 'there is padding to trim');

        const make = d => { const o = path.join(dir, `o_${d}.webp`); ff([...input, '-vf', cropChain({ trim, dir: d }), '-c:v', 'libwebp', '-lossless', '1', o]); return o; };
        for (const d of ['left', 'right', null]) {
            assert.equal(trimFilter(await detectContentBox(['-i', make(d)])), '', `${d || 'middle'}: no blank bars left, the picture fills the sticker`);
        }
        const [lr, , lb] = avg(make('left')), [rr, , rb] = avg(make('right'));
        assert.ok(lr > lb + 100, 'left keeps the red side');
        assert.ok(rb > rr + 100, 'right keeps the blue side');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a tall static sticker: up keeps the top, down keeps the bottom', { skip }, async () => {
    const dir = tmp();
    try {
        ff(['-f', 'lavfi', '-i', 'color=c=red:s=180x320,drawbox=x=0:y=160:w=180:h=160:color=blue:t=fill', '-frames:v', '1', '-vf', PAD, '-c:v', 'libwebp', '-lossless', '1', path.join(dir, 's.webp')]);
        const input = ['-i', path.join(dir, 's.webp')];
        const trim = trimFilter(await detectContentBox(input));
        const make = d => { const o = path.join(dir, `o_${d}.webp`); ff([...input, '-vf', cropChain({ trim, dir: d }), '-c:v', 'libwebp', '-lossless', '1', o]); return o; };
        const [ur, , ub] = avg(make('up')), [dr, , db] = avg(make('down'));
        assert.ok(ur > ub + 100, 'up keeps the red top');
        assert.ok(db > dr + 100, 'down keeps the blue bottom');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a sticker with no padding is left alone', { skip }, async () => {
    const dir = tmp();
    try {
        ff(['-f', 'lavfi', '-i', 'color=c=green:s=512x512', '-frames:v', '1', '-c:v', 'libwebp', '-lossless', '1', path.join(dir, 's.webp')]);
        assert.equal(trimFilter(await detectContentBox(['-i', path.join(dir, 's.webp')])), '');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an animated sticker: trimmed over all frames, every frame kept, fills the sticker', { skip }, async () => {
    const dir = tmp();
    try {
        ff(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=12:d=1.5', '-vf', `${PAD},fps=12`, '-loop', '0', '-an', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '55', path.join(dir, 'a.webp')]);
        const src = await extractFrames(fs.readFileSync(path.join(dir, 'a.webp')), fs.mkdtempSync(path.join(dir, 'in_')));
        const input = ['-f', 'concat', '-safe', '0', '-i', src.list];
        const box = await detectContentBox(input);
        assert.deepEqual([box.y1, box.y2], [112, 399]);
        const trim = trimFilter(box);
        assert.ok(trim);

        for (const d of ['left', 'right', null]) {
            const out = path.join(dir, `a_${d}.webp`);
            ff([...input, '-t', '1.5', '-vf', `${cropChain({ trim, dir: d })},fps=12`, '-loop', '0', '-an', '-vsync', '0', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '55', out]);
            const frames = await extractFrames(fs.readFileSync(out), fs.mkdtempSync(path.join(dir, 'out_')));
            assert.equal(frames.width, 512);
            assert.equal(frames.frames.length, src.frames.length, `${d || 'middle'}: no frames lost`);
            assert.equal(trimFilter(await detectContentBox(['-f', 'concat', '-safe', '0', '-i', frames.list])), '', `${d || 'middle'}: no blank bars left`);
        }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- regression: static sticker edit ----------

test('sticker.js never reads and writes the same temp file (ffmpeg "same as Input")', () => {
    const src = fs.readFileSync(path.join(__dirname, '../plugins/sticker.js'), 'utf8');
    const inp = src.match(/tempInput\s*=\s*path\.join\(__dirname,\s*`([^`]+)`\)/)[1];
    const out = src.match(/tempOutput\s*=\s*path\.join\(__dirname,\s*`([^`]+)`\)/)[1];
    for (const ext of ['webp', 'jpg', 'mp4']) {
        const a = inp.replace('${timestamp}', '1').replace('${ext}', ext);
        const b = out.replace('${timestamp}', '1').replace('${ext}', ext);
        assert.notEqual(a, b, `${ext}: input and output must differ`);
    }
});
