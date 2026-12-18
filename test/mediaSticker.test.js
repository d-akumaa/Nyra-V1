const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const ms = require('../utils/mediaSticker');

// A fake ffmpeg: writes an output whose size depends on the quality in the args.
const sizes = { 55: 2_000_000, 40: 1_400_000, 25: 700_000, 18: 400_000, 12: 200_000 };
function fakeRun(table, log) {
    return async args => {
        const out = args[args.length - 1];
        const q = Number(args[args.indexOf('-q:v') + 1]);
        log && log.push(args);
        fs.writeFileSync(out, Buffer.alloc(table[q] ?? 100));
    };
}

test('a clip that already fits is made at the first (best) step', async () => {
    const log = [];
    const r = await ms.toSticker(Buffer.from('x'), { kind: 'gif', run: fakeRun({ 55: 400_000 }, log) });
    assert.equal(r.rung, 0); assert.equal(r.shrunk, false); assert.equal(log.length, 1);
});

test('a too-big clip steps down until it fits, instead of failing', async () => {
    const log = [];
    const r = await ms.toSticker(Buffer.from('x'), { kind: 'video', run: fakeRun(sizes, log) });
    assert.equal(r.rung, 2);                       // 384 / q25 (= .sl) is the first that fits
    assert.equal(r.shrunk, true);
    assert.ok(r.buffer.length <= ms.MAX_BYTES);
    assert.ok(log[2].join(' ').includes('384'));
});

test('crop uses a square crop; default pads the whole picture', async () => {
    const crop = ms.argsFor('in', 'out', ms.VIDEO_RUNGS[0], 'video', { crop: true, dir: 'up' }).join(' ');
    assert.ok(crop.includes('crop=min(iw'), crop);
    assert.ok(crop.includes(':0:0') || crop.includes(':(iw-ow)/2:0'), crop);    // "up" keeps the top
    const pad = ms.argsFor('in', 'out', ms.VIDEO_RUNGS[0], 'video', {}).join(' ');
    assert.ok(pad.includes('pad=512:512') && !pad.includes('crop='), pad);
});

test('pictures start lossless and fall back to lossy', async () => {
    const log = [];
    let n = 0;
    const run = async args => { log.push(args); fs.writeFileSync(args[args.length - 1], Buffer.alloc(args.includes('-q:v') ? 300_000 : 3_000_000)); n++; };
    const r = await ms.toSticker(Buffer.from('x'), { kind: 'photo', run });
    assert.equal(r.rung, 1); assert.ok(log[0].includes('-lossless') && log[0].includes('1'));
});

test('an ffmpeg error on one step does not stop the ladder; all failing throws', async () => {
    let calls = 0;
    const flaky = async args => { if (calls++ === 0) throw new Error('boom'); fs.writeFileSync(args[args.length - 1], Buffer.alloc(1000)); };
    const r = await ms.toSticker(Buffer.from('x'), { kind: 'video', run: flaky });
    assert.equal(r.rung, 1);
    await assert.rejects(ms.toSticker(Buffer.from('x'), { kind: 'video', run: async () => { throw new Error('dead'); } }), /dead/);
});

test('x-s plugin: names, crop detection, and the commands do not clash with .x', () => {
    const src = fs.readFileSync(require.resolve('../plugins/xsticker.js'), 'utf8');
    assert.ok(/command: \['x-s', 'xs', 'x-sc', 'xsc'\]/.test(src));
    assert.ok(/crop = \/c\$\/\.test\(name\)/.test(src));
});
