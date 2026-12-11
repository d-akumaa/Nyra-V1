'use strict';
/**
 * Cropping an EXISTING sticker.
 *
 * A sticker is always a 512x512 canvas. A 16:9 picture made into a sticker sits in the middle of it with
 * transparent bars above and below. Squaring that canvas (what `.sc` does for an image or a video) changes
 * nothing, because the canvas is already square, so "crop", "up", "down", "left" and "right" silently did
 * nothing on stickers.
 *
 * Multi-step fix: find where the picture really is (the box of non-transparent pixels, over every frame of an
 * animated sticker), trim the sticker down to that box, and only then apply the normal square crop and scale
 * back up to full size.
 *
 *   detectContentBox(inputArgs) -> { x1, x2, y1, y2, cw, ch } | null     (null = could not tell: caller skips trimming)
 *   trimFilter(box)             -> 'crop=w:h:x:y,' | ''                  (ready to put in front of the crop filter)
 *   cropChain({ trim, dir, size }) -> the full crop + scale filter chain
 */
const { execFile } = require('child_process');
const { squareCrop } = require('./cropDir');

const MIN_ALPHA = 16;            // ignore almost-invisible edge pixels
const TIMEOUT_MS = 30000;
const MIN_SIDE = 8;              // a "picture" smaller than this is noise, not content

/** Union of every `x1:.. x2:.. y1:.. y2:..` box ffmpeg's bbox filter logged (one per frame); empty frames are skipped. */
function parseBoxes(log) {
    let box = null;
    for (const m of String(log || '').matchAll(/x1:(-?\d+)\s+x2:(-?\d+)\s+y1:(-?\d+)\s+y2:(-?\d+)/g)) {
        const [x1, x2, y1, y2] = m.slice(1).map(Number);
        if (x1 < 0 || y1 < 0 || x2 < x1 || y2 < y1) continue;
        box = box
            ? { x1: Math.min(box.x1, x1), x2: Math.max(box.x2, x2), y1: Math.min(box.y1, y1), y2: Math.max(box.y2, y2) }
            : { x1, x2, y1, y2 };
    }
    return box;
}

/** Canvas size from ffmpeg's input description ("Stream #0:0: Video: webp, rgba(pc), 512x512, ..."). */
function parseCanvas(log) {
    const m = String(log || '').match(/Video:[^\n]*?,\s*(\d{2,5})x(\d{2,5})[,\s[]/);
    return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

/** @param {string[]} inputArgs ffmpeg input, e.g. ['-i', file] or ['-f','concat','-safe','0','-i', list] */
function detectContentBox(inputArgs, { timeout = TIMEOUT_MS } = {}) {
    return new Promise(resolve => {
        execFile('ffmpeg', ['-hide_banner', '-nostats', ...inputArgs, '-vf', `alphaextract,bbox=min_val=${MIN_ALPHA}`, '-f', 'null', '-'],
            { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, _stdout, stderr) => {
                if (err) return resolve(null);
                const box = parseBoxes(stderr);
                const canvas = parseCanvas(stderr);
                resolve(box && canvas ? { ...box, cw: canvas.w, ch: canvas.h } : null);
            });
    });
}

/** A crop filter (with trailing comma) that cuts the transparent padding away, or '' when there is nothing to cut. */
function trimFilter(box) {
    if (!box) return '';
    const w = box.x2 - box.x1 + 1;
    const h = box.y2 - box.y1 + 1;
    if (w < MIN_SIDE || h < MIN_SIDE) return '';
    if (box.x1 <= 0 && box.y1 <= 0 && box.x2 >= box.cw - 1 && box.y2 >= box.ch - 1) return '';
    return `crop=${w}:${h}:${box.x1}:${box.y1},`;
}

/** The whole crop chain: optional trim, directional square crop, scale to full size. */
function cropChain({ trim = '', dir = null, size = 512 } = {}) {
    return `${trim}${squareCrop(dir)},scale=${size}:${size},format=rgba`;
}

module.exports = { detectContentBox, trimFilter, cropChain, parseBoxes, parseCanvas };
