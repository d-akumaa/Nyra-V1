/**
 * Directional square-crop for stickers.
 *   .sc up      keep the TOP of the picture (cuts off the bottom)
 *   .sc down    keep the BOTTOM (cuts off the top)
 *   .sc left / .sc right   same idea for wide pictures
 * Plain "crop" (no direction) keeps the middle, as before.
 */
const WORDS = { up: 'up', top: 'up', down: 'down', bottom: 'down', left: 'left', right: 'right' };

/** @param {string[]} words lowercase args  @returns {'up'|'down'|'left'|'right'|null} */
function parseCropDir(words = []) {
    for (const w of words) if (WORDS[w]) return WORDS[w];
    return null;
}

/** ffmpeg crop filter for a square; commas are pre-escaped for -vf strings. */
function squareCrop(dir) {
    const x = dir === 'left' ? '0' : dir === 'right' ? 'iw-ow' : '(iw-ow)/2';
    const y = dir === 'up' ? '0' : dir === 'down' ? 'ih-oh' : '(ih-oh)/2';
    return `crop=min(iw\\,ih):min(iw\\,ih):${x}:${y}`;
}

module.exports = { parseCropDir, squareCrop, CROP_WORDS: Object.keys(WORDS) };
