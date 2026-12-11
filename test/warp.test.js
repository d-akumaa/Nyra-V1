const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const warp = require('../utils/warp');

test('pickAsset chooses the right wgcf and wireproxy builds', () => {
    const wgcf = [{ name: 'wgcf_2.3.0_linux_386' }, { name: 'wgcf_2.3.0_linux_amd64' }, { name: 'wgcf_2.3.0_linux_arm64' }, { name: 'wgcf_2.3.0_windows_amd64.exe' }];
    assert.strictEqual(warp.pickAsset(wgcf, 'wgcf', 'x64').name, 'wgcf_2.3.0_linux_amd64');
    assert.strictEqual(warp.pickAsset(wgcf, 'wgcf', 'arm64').name, 'wgcf_2.3.0_linux_arm64');
    const wp = [{ name: 'wireproxy_linux_amd64.tar.gz' }, { name: 'wireproxy_linux_arm64.tar.gz' }, { name: 'wireproxy_darwin_amd64.tar.gz' }, { name: 'checksums.txt' }];
    assert.strictEqual(warp.pickAsset(wp, 'wireproxy', 'x64').name, 'wireproxy_linux_amd64.tar.gz');
    assert.strictEqual(warp.pickAsset(wp, 'wireproxy', 'ia32'), null);
    assert.strictEqual(warp.pickAsset(undefined, 'wgcf', 'x64'), null);
});

test('buildProxyConfig appends a SOCKS5 listener and replaces an old one', () => {
    const profile = '[Interface]\nPrivateKey = abc\nAddress = 172.16.0.2/32\n\n[Peer]\nPublicKey = xyz\nEndpoint = engage.cloudflareclient.com:2408\n';
    const out = warp.buildProxyConfig(profile, 41000);
    assert.match(out, /\[Socks5\]\nBindAddress = 127\.0\.0\.1:41000\n$/);
    assert.strictEqual(warp.buildProxyConfig(out, 42000).match(/\[Socks5\]/g).length, 1);
    assert.match(warp.buildProxyConfig(out, 42000), /:42000/);
    assert.throws(() => warp.buildProxyConfig('[Interface]\nAddress = 1'), /incomplete/);
});

test('extractFromTarGz reads a file out of a real tar.gz', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'warp-'));
    fs.mkdirSync(path.join(d, 'src'));
    fs.writeFileSync(path.join(d, 'src', 'README'), 'hello');
    fs.writeFileSync(path.join(d, 'src', 'wireproxy'), Buffer.alloc(1500, 7));
    execFileSync('tar', ['-czf', path.join(d, 'a.tar.gz'), '-C', path.join(d, 'src'), 'README', 'wireproxy']);
    const got = warp.extractFromTarGz(fs.readFileSync(path.join(d, 'a.tar.gz')), 'wireproxy');
    assert.strictEqual(got.length, 1500);
    assert.strictEqual(got[0], 7);
    assert.throws(() => warp.extractFromTarGz(fs.readFileSync(path.join(d, 'a.tar.gz')), 'nope'), /not found/);
});

test('mode reads YTDLP_WARP', () => {
    assert.strictEqual(warp.mode({}), 'auto');
    assert.strictEqual(warp.mode({ YTDLP_WARP: 'off' }), 'off');
    assert.strictEqual(warp.mode({ YTDLP_WARP: '0' }), 'off');
    assert.strictEqual(warp.mode({ YTDLP_WARP: 'always' }), 'always');
});
