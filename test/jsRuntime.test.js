const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveRuntime, denoAsset, nodeMajor } = require('../utils/jsRuntime');

const quiet = () => {};
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jsrt-'));

test('nodeMajor and denoAsset', () => {
    assert.strictEqual(nodeMajor('20.20.2'), 20);
    assert.strictEqual(denoAsset('linux', 'x64'), 'deno-x86_64-unknown-linux-gnu.zip');
    assert.strictEqual(denoAsset('linux', 'arm64'), 'deno-aarch64-unknown-linux-gnu.zip');
    assert.strictEqual(denoAsset('freebsd', 'x64'), null);
});

test('Node 22+ is used as is', async () => {
    const r = await resolveRuntime({ nodeVersion: '22.4.0', execPath: '/n/node', binDir: dir(), log: quiet });
    assert.strictEqual(r.arg, 'node:/n/node');
});

test('Node 20 triggers a Deno download, then uses it', async () => {
    const d = dir(); let downloads = 0;
    const r = await resolveRuntime({
        nodeVersion: '20.20.2', binDir: d, log: quiet, env: {},
        download: async () => { downloads++; return path.join(d, 'deno'); }, check: async () => true
    });
    assert.strictEqual(r.arg, `deno:${path.join(d, 'deno')}`);
    assert.strictEqual(downloads, 1);
});

test('an existing, working ./bin/deno is reused without downloading', async () => {
    const d = dir(); fs.writeFileSync(path.join(d, 'deno'), 'x');
    const r = await resolveRuntime({ nodeVersion: '20.1.0', binDir: d, log: quiet, env: {},
        download: async () => { throw new Error('should not download'); }, check: async () => true });
    assert.match(r.arg, /^deno:/);
});

test('download failure falls back to node instead of throwing', async () => {
    const r = await resolveRuntime({ nodeVersion: '20.1.0', execPath: '/n/node', binDir: dir(), log: quiet, env: {},
        download: async () => { throw new Error('offline'); }, check: async () => false });
    assert.strictEqual(r.arg, 'node:/n/node');
    assert.match(r.source, /unsupported/);
});

test('YTDLP_JS_RUNTIME overrides everything', async () => {
    const r = await resolveRuntime({ env: { YTDLP_JS_RUNTIME: 'bun:/x/bun' }, log: quiet });
    assert.strictEqual(r.arg, 'bun:/x/bun');
});
