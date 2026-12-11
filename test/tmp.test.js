const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = require('../utils/tmp');

function scratch() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-tmptest-'));
}

test('isOutOfSpace recognises ENOSPC / EDQUOT by code and by message', () => {
    assert.strictEqual(tmp.isOutOfSpace(Object.assign(new Error('x'), { code: 'ENOSPC' })), true);
    assert.strictEqual(tmp.isOutOfSpace(Object.assign(new Error('x'), { code: 'EDQUOT' })), true);
    // the exact text from the live crash, which carried no code in the log
    assert.strictEqual(tmp.isOutOfSpace(new Error('ENOSPC: no space left on device, write')), true);
    assert.strictEqual(tmp.isOutOfSpace(new Error('Disk quota exceeded')), true);
});

test('isOutOfSpace does not fire for ordinary errors', () => {
    assert.strictEqual(tmp.isOutOfSpace(new Error('socket hang up')), false);
    assert.strictEqual(tmp.isOutOfSpace(Object.assign(new Error('nope'), { code: 'ENOENT' })), false);
    assert.strictEqual(tmp.isOutOfSpace(null), false);
    assert.strictEqual(tmp.isOutOfSpace(undefined), false);
});

test('classifyUncaught: out-of-space is survivable, everything else still restarts', () => {
    assert.strictEqual(tmp.classifyUncaught(new Error('ENOSPC: no space left on device, write')), 'out-of-space');
    assert.strictEqual(tmp.classifyUncaught(new TypeError('x is not a function')), 'fatal');
});

test('setupTempDir points TMPDIR/TEMP/TMP at <root>/temp and creates it', () => {
    const root = scratch();
    const env = {};
    const r = tmp.setupTempDir({ rootDir: root, env });
    assert.strictEqual(r.redirected, true);
    assert.strictEqual(r.dir, path.join(root, 'temp'));
    assert.ok(fs.statSync(r.dir).isDirectory());
    assert.strictEqual(env.TMPDIR, r.dir);
    assert.strictEqual(env.TEMP, r.dir);
    assert.strictEqual(env.TMP, r.dir);
    assert.strictEqual(tmp.managedDir(), r.dir);
});

test('NYRA_SYSTEM_TMP=1 leaves the environment alone', () => {
    const env = { NYRA_SYSTEM_TMP: '1' };
    const r = tmp.setupTempDir({ rootDir: scratch(), env });
    assert.strictEqual(r.redirected, false);
    assert.strictEqual(env.TMPDIR, undefined);
    assert.strictEqual(tmp.managedDir(), null);
});

test('NYRA_TMPDIR chooses a custom folder', () => {
    const custom = path.join(scratch(), 'mytemp');
    const env = { NYRA_TMPDIR: custom };
    const r = tmp.setupTempDir({ rootDir: scratch(), env });
    assert.strictEqual(r.dir, custom);
    assert.strictEqual(env.TMPDIR, custom);
});

test('an unusable folder falls back to the system temp dir instead of throwing', () => {
    const file = path.join(scratch(), 'a-file');
    fs.writeFileSync(file, 'x');
    const env = { NYRA_TMPDIR: path.join(file, 'nested') }; // cannot mkdir under a file
    const r = tmp.setupTempDir({ rootDir: scratch(), env });
    assert.strictEqual(r.redirected, false);
    assert.ok(r.error);
    assert.strictEqual(env.TMPDIR, undefined);
});

test('after the redirect, os.tmpdir() and mkdtemp land in the project folder', () => {
    const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
    try {
        const root = scratch();
        const r = tmp.setupTempDir({ rootDir: root });
        assert.strictEqual(os.tmpdir(), r.dir);
        const made = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-play-'));
        assert.strictEqual(path.dirname(made), r.dir);
    } finally {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});

test('sweepTempDir removes stale files AND folders but keeps fresh ones', () => {
    const dir = scratch();
    const old = Date.now() - 2 * 60 * 60 * 1000;

    const staleFile = path.join(dir, 'old.bin');
    fs.writeFileSync(staleFile, 'x'.repeat(100));
    fs.utimesSync(staleFile, old / 1000, old / 1000);

    const staleDir = path.join(dir, 'nyra-ytdlp-old');
    fs.mkdirSync(path.join(staleDir, 'deep'), { recursive: true });
    fs.writeFileSync(path.join(staleDir, 'deep', 'lib.so'), 'y'.repeat(1000));
    fs.utimesSync(staleDir, old / 1000, old / 1000);

    const freshFile = path.join(dir, 'new.bin');
    fs.writeFileSync(freshFile, 'z');
    const freshDir = path.join(dir, 'nyra-play-new');
    fs.mkdirSync(freshDir);

    const r = tmp.sweepTempDir(dir, { maxAgeMs: 30 * 60 * 1000 });
    assert.strictEqual(r.removed, 2);
    assert.strictEqual(r.freedBytes, 1100);
    assert.ok(!fs.existsSync(staleFile));
    assert.ok(!fs.existsSync(staleDir));
    assert.ok(fs.existsSync(freshFile));
    assert.ok(fs.existsSync(freshDir));
    assert.ok(fs.existsSync(dir), 'never removes the folder itself');
});

test('sweepTempDir with maxAgeMs 0 clears everything (boot sweep) and tolerates a missing folder', () => {
    const dir = scratch();
    fs.writeFileSync(path.join(dir, 'a'), '1');
    fs.mkdirSync(path.join(dir, 'b'));
    const r = tmp.sweepTempDir(dir, { maxAgeMs: 0 });
    assert.strictEqual(r.removed, 2);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
    assert.deepStrictEqual(tmp.sweepTempDir(path.join(dir, 'does-not-exist')), { removed: 0, freedBytes: 0 });
});

test('freeSpace reports numbers for a real folder and null for a missing one', () => {
    const f = tmp.freeSpace(os.tmpdir());
    if (typeof fs.statfsSync === 'function') {
        assert.ok(f.freeBytes >= 0 && f.totalBytes > 0 && f.freeBytes <= f.totalBytes);
    }
    assert.strictEqual(tmp.freeSpace(path.join(os.tmpdir(), 'nope-' + Date.now())), null);
});

test('bootReport and describeFree produce readable lines', () => {
    const lines = tmp.bootReport({ rootDir: os.tmpdir() });
    assert.ok(lines.length >= 2);
    assert.match(lines[0], /^project \(/);
    assert.match(tmp.describeFree('x', path.join(os.tmpdir(), 'nope-' + Date.now())), /unknown$/);
    assert.strictEqual(tmp.fmtBytes(1536 * 1024 * 1024), '1.5 GiB');
    assert.strictEqual(tmp.fmtBytes(5 * 1024 * 1024), '5.0 MiB');
});

test('lowSpaceWarning triggers only below the threshold', () => {
    assert.strictEqual(tmp.lowSpaceWarning(os.tmpdir(), 1), null);                    // 1 byte: never low
    if (typeof fs.statfsSync === 'function') {
        assert.match(tmp.lowSpaceWarning(os.tmpdir(), Number.MAX_SAFE_INTEGER), /free$/); // huge threshold: always low
    }
});
