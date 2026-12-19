const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const vc = require('../utils/videoCaption');

// width ~ 0.5 * size per character: a stand-in for the real canvas measurer
const fakeCtx = { font: '', measureText(t) { const size = parseInt(this.font, 10) || 20; return { width: t.length * size * 0.5 }; } };

test('wrap breaks on words and never splits a word', () => {
    fakeCtx.font = '20px x';
    const lines = vc.wrap(fakeCtx, 'when you have bad wifi so you have to keep rewinding', 200);   // 20 chars per line
    assert.ok(lines.length > 1);
    assert.ok(lines.every(l => l.length <= 20), lines.join('|'));
    assert.equal(lines.join(' '), 'when you have bad wifi so you have to keep rewinding');
});

test('layout shrinks the font to stay within 5 lines and gives an even banner height', () => {
    const long = 'word '.repeat(60).trim();
    const L = vc.layout(fakeCtx, long, 720);
    assert.ok(L.lines.length <= 5 || L.size <= 14);
    assert.equal(L.height % 2, 0);
    const short = vc.layout(fakeCtx, 'hi', 720);
    assert.equal(short.lines.length, 1);
    assert.ok(short.size >= L.size);
});

test('ffmpeg args: banner on top, padded white, audio kept only when present', () => {
    const a = vc.buildArgs({ input: 'i', banner: 'b', output: 'o', width: 640, bannerH: 120, seconds: '12.00', hasAudio: true }).join(' ');
    assert.match(a, /-t 12\.00 -i i -i b/);
    assert.match(a, /pad=640:ih\+120:0:120:white/);
    assert.match(a, /overlay=0:0/);
    assert.match(a, /-map 0:a\?/);
    assert.ok(vc.buildArgs({ input: 'i', banner: 'b', output: 'o', width: 640, bannerH: 120, seconds: '5', hasAudio: false }).includes('-an'));
});

test('real ffmpeg: caption added on top, a 30s clip is trimmed to 20s, size grows by the banner', { skip: !hasTool('ffmpeg') }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-'));
    try {
        const src = path.join(dir, 's.mp4');
        execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=15:d=30', '-f', 'lavfi', '-i', 'sine=f=440:d=30', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
        // stand-in banner: a plain white PNG of the requested size (the real one is drawn by @napi-rs/canvas)
        const render = async (_t, w) => {
            const f = path.join(dir, 'b.png');
            execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=white:s=${w}x100`, '-frames:v', '1', f]);
            return { png: fs.readFileSync(f), height: 100 };
        };
        const r = await vc.captionVideo(fs.readFileSync(src), { text: 'hello there', render });
        assert.equal(r.trimmed, true);
        assert.ok(r.seconds <= 20.01);
        assert.equal(r.hasAudio, true);
        const out = path.join(dir, 'o.mp4'); fs.writeFileSync(out, r.buffer);
        const dims = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).toString().trim();
        assert.equal(dims, '640,460');                      // 360 video + 100 banner
        const dur = parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).toString());
        assert.ok(dur > 19 && dur < 21.5, `duration ${dur}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('empty caption is refused', async () => {
    await assert.rejects(vc.captionVideo(Buffer.from('x'), { text: '  ' }), /no caption/);
});

function hasTool(n) { try { execFileSync(n, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } }
