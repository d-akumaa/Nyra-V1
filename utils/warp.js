'use strict';
// Free Cloudflare WARP route for yt-dlp, without root and without a VPN client.
//   wgcf      registers a free WARP account once and writes a WireGuard profile
//   wireproxy runs that profile in user space and exposes a local SOCKS5 port
// yt-dlp then reaches YouTube from a Cloudflare address instead of the (flagged) server IP.
// Everything lives in ./bin/warp and is downloaded from GitHub on first use.

const fs = require('fs');
const path = require('path');
const net = require('net');
const zlib = require('zlib');
const { spawn, execFile } = require('child_process');

const DIR = path.join(__dirname, '..', 'bin', 'warp');
const PORT = parseInt(process.env.WARP_PORT, 10) || 40000;
const WGCF_REPOS = ['ViRb3/wgcf'];
const WIREPROXY_REPOS = ['windtf/wireproxy', 'pufferffish/wireproxy'];

const archName = (arch = process.arch) => (arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'amd64' : null);
const supported = (platform = process.platform, arch = process.arch) => platform === 'linux' && !!archName(arch);

/** Picks the release asset for this machine from a GitHub release's asset list. */
function pickAsset(assets, kind, arch = process.arch) {
    const a = archName(arch);
    if (!a || !Array.isArray(assets)) return null;
    const re = kind === 'wgcf' ? new RegExp(`^wgcf_[\\d.]+_linux_${a}$`) : new RegExp(`^wireproxy_linux_${a}\\.tar\\.gz$`);
    return assets.find(x => re.test(x.name)) || null;
}

/** wgcf's WireGuard profile + a SOCKS5 listener = a wireproxy config. */
function buildProxyConfig(profile, port = PORT) {
    const base = String(profile).replace(/\r/g, '').replace(/\n*\[Socks5\][\s\S]*$/i, '').trimEnd();
    if (!/\[Interface\]/i.test(base) || !/\[Peer\]/i.test(base) || !/PrivateKey/i.test(base)) throw new Error('the WARP profile looks incomplete');
    return `${base}\n\n[Socks5]\nBindAddress = 127.0.0.1:${port}\n`;
}

/** Reads one file out of a .tar.gz buffer (no external tar needed). */
function extractFromTarGz(gz, wantedName) {
    const tar = zlib.gunzipSync(gz);
    let pos = 0;
    while (pos + 512 <= tar.length) {
        const name = tar.toString('utf8', pos, pos + 100).replace(/\0.*$/s, '');
        if (!name) break;
        const size = parseInt(tar.toString('utf8', pos + 124, pos + 136).replace(/\0.*$/s, '').trim() || '0', 8);
        const type = tar.toString('utf8', pos + 156, pos + 157);
        const data = pos + 512;
        if ((type === '0' || type === '\0') && path.basename(name) === wantedName) return tar.subarray(data, data + size);
        pos = data + Math.ceil(size / 512) * 512;
    }
    throw new Error(`${wantedName} not found in the archive`);
}

async function latestAsset(repos, kind, http) {
    let lastErr;
    for (const repo of repos) {
        try {
            const res = await http.get(`https://api.github.com/repos/${repo}/releases/latest`, {
                timeout: 20000, maxRedirects: 5, headers: { 'User-Agent': 'NYRA-bot', Accept: 'application/vnd.github+json' }
            });
            const asset = pickAsset(res.data && res.data.assets, kind);
            if (asset) return asset;
            lastErr = new Error(`no ${kind} build for this machine in ${repo}`);
        } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error(`could not find ${kind}`);
}

async function download(url, http) {
    const res = await http.get(url, { responseType: 'arraybuffer', timeout: 180000, maxRedirects: 10, maxContentLength: 100 * 1024 * 1024 });
    return Buffer.from(res.data);
}

function writeExe(file, buf) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.part', buf, { mode: 0o755 });
    fs.renameSync(file + '.part', file);
    try { fs.chmodSync(file, 0o755); } catch (_) {}
}

function run(bin, args, cwd, timeout = 90000) {
    return new Promise((resolve, reject) => {
        execFile(bin, args, { cwd, timeout, env: { ...process.env, HOME: cwd } }, (err, stdout, stderr) => {
            if (err) return reject(new Error(`${path.basename(bin)} ${args[0]} failed: ${String(stderr || stdout || err.message).trim().split('\n').slice(-2).join(' | ')}`));
            resolve(stdout);
        });
    });
}

function waitForPort(port, ms = 15000) {
    const end = Date.now() + ms;
    return new Promise(resolve => {
        const attempt = () => {
            const s = net.connect(port, '127.0.0.1');
            s.once('connect', () => { s.destroy(); resolve(true); });
            s.once('error', () => { s.destroy(); if (Date.now() > end) resolve(false); else setTimeout(attempt, 500); });
        };
        attempt();
    });
}

let child = null;
let starting = null;
let failedAt = 0;
const RETRY_AFTER_FAIL_MS = 30 * 60 * 1000;

async function setup(http, log) {
    fs.mkdirSync(DIR, { recursive: true });
    const wgcf = path.join(DIR, 'wgcf');
    const wireproxy = path.join(DIR, 'wireproxy');
    if (!fs.existsSync(wgcf)) {
        log('[warp] downloading wgcf...');
        writeExe(wgcf, await download((await latestAsset(WGCF_REPOS, 'wgcf', http)).browser_download_url, http));
    }
    if (!fs.existsSync(wireproxy)) {
        log('[warp] downloading wireproxy...');
        const asset = await latestAsset(WIREPROXY_REPOS, 'wireproxy', http);
        writeExe(wireproxy, extractFromTarGz(await download(asset.browser_download_url, http), 'wireproxy'));
    }
    const profile = path.join(DIR, 'wgcf-profile.conf');
    if (!fs.existsSync(profile)) {
        if (!fs.existsSync(path.join(DIR, 'wgcf-account.toml'))) {
            log('[warp] registering a free WARP account (once)...');
            await run(wgcf, ['register', '--accept-tos'], DIR);
        }
        await run(wgcf, ['generate'], DIR);
    }
    fs.writeFileSync(path.join(DIR, 'wireproxy.conf'), buildProxyConfig(fs.readFileSync(profile, 'utf8')), { mode: 0o600 });
    return wireproxy;
}

function launch(wireproxy, log) {
    child = spawn(wireproxy, ['-c', path.join(DIR, 'wireproxy.conf')], { stdio: ['ignore', 'pipe', 'pipe'] });
    let shown = 0;
    const tee = d => String(d).split('\n').filter(Boolean).forEach(l => { if (shown++ < 8) log(`[warp] ${l.slice(0, 200)}`); });
    child.stdout.on('data', tee); child.stderr.on('data', tee);
    child.on('exit', code => { log(`[warp] tunnel stopped (code ${code})`); child = null; starting = null; });
    child.on('error', e => { log(`[warp] could not start the tunnel: ${e.message}`); child = null; starting = null; });
}
process.on('exit', () => { try { if (child) child.kill(); } catch (_) {} });

/** Starts (or reuses) the tunnel. Resolves to the proxy URL, or null if WARP can't be used here. */
function ensure({ http = require('axios'), log = console.log } = {}) {
    if (!supported()) return Promise.resolve(null);
    if (child && !child.killed) return Promise.resolve(proxyUrl());
    if (Date.now() - failedAt < RETRY_AFTER_FAIL_MS) return Promise.resolve(null);
    if (!starting) {
        starting = (async () => {
            try {
                const wireproxy = await setup(http, log);
                launch(wireproxy, log);
                if (!(await waitForPort(PORT))) throw new Error('the tunnel did not open its local port');
                log(`[warp] WARP tunnel ready on 127.0.0.1:${PORT}`);
                return proxyUrl();
            } catch (e) {
                failedAt = Date.now();
                log(`[warp] WARP is not available: ${e.message}`);
                try { if (child) child.kill(); } catch (_) {}
                child = null;
                return null;
            } finally { starting = null; }
        })();
    }
    return starting;
}

const proxyUrl = () => `socks5h://127.0.0.1:${PORT}`;
/** Marks the tunnel as not working so it is not retried for a while (and is restarted next time). */
function reportFailure() { failedAt = Date.now(); try { if (child) child.kill(); } catch (_) {} }
function mode(env = process.env) {
    const v = String(env.YTDLP_WARP || 'auto').toLowerCase();
    if (['0', 'off', 'false', 'no'].includes(v)) return 'off';
    return v === 'always' || v === '1' || v === 'on' ? 'always' : 'auto';
}

module.exports = { ensure, proxyUrl, reportFailure, mode, supported, pickAsset, buildProxyConfig, extractFromTarGz, archName };
