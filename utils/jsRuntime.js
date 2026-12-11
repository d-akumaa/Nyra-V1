'use strict';
// yt-dlp needs a JavaScript runtime to solve YouTube's signature / "n" challenges. Current yt-dlp
// accepts Deno, Bun, QuickJS or Node >= 22 only - Node 20 is reported as "unsupported", and then
// YouTube hands out nothing but thumbnails ("Requested format is not available").
// If the host's Node is too old we download a standalone Deno into ./bin, like we do for yt-dlp.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const BIN_DIR = path.join(__dirname, '..', 'bin');
const MIN_NODE_MAJOR = 22;
const MAX_ZIP_BYTES = 150 * 1024 * 1024;

function denoAsset(platform = process.platform, arch = process.arch) {
    if (platform === 'linux') return arch === 'arm64' ? 'deno-aarch64-unknown-linux-gnu.zip' : 'deno-x86_64-unknown-linux-gnu.zip';
    if (platform === 'darwin') return arch === 'arm64' ? 'deno-aarch64-apple-darwin.zip' : 'deno-x86_64-apple-darwin.zip';
    if (platform === 'win32') return 'deno-x86_64-pc-windows-msvc.zip';
    return null;
}

const nodeMajor = (v = process.versions.node) => parseInt(String(v).split('.')[0], 10) || 0;

function works(bin) {
    return new Promise(resolve => {
        let child;
        try { child = spawn(bin, ['--version'], { stdio: 'ignore' }); } catch (_) { return resolve(false); }
        const t = setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 15000);
        child.on('error', () => { clearTimeout(t); resolve(false); });
        child.on('close', code => { clearTimeout(t); resolve(code === 0); });
    });
}

async function downloadDeno({ binDir = BIN_DIR, http = require('axios'), JSZip = require('jszip'), platform, arch } = {}) {
    const asset = denoAsset(platform, arch);
    if (!asset) throw new Error('no Deno build for this platform');
    const url = `https://github.com/denoland/deno/releases/latest/download/${asset}`;
    const res = await http.get(url, { responseType: 'arraybuffer', timeout: 180000, maxRedirects: 10, maxContentLength: MAX_ZIP_BYTES });
    const zip = await JSZip.loadAsync(Buffer.from(res.data));
    const entry = Object.values(zip.files).find(f => !f.dir && /(^|\/)deno(\.exe)?$/.test(f.name));
    if (!entry) throw new Error('the Deno download did not contain a deno binary');
    const data = await entry.async('nodebuffer');
    if (data.length < 5 * 1024 * 1024) throw new Error(`deno binary too small (${data.length} bytes)`);
    fs.mkdirSync(binDir, { recursive: true });
    const target = path.join(binDir, platform === 'win32' ? 'deno.exe' : 'deno');
    const part = target + '.part';
    fs.writeFileSync(part, data, { mode: 0o755 });
    fs.renameSync(part, target);
    try { fs.chmodSync(target, 0o755); } catch (_) {}
    return target;
}

/**
 * Picks the runtime argument for yt-dlp's --js-runtimes.
 * Order: own Node if >= 22, a deno already in ./bin, a fresh Deno download, then Node anyway.
 */
async function resolveRuntime({ binDir = BIN_DIR, execPath = process.execPath, nodeVersion = process.versions.node,
    check = works, download = downloadDeno, log = console.log, env = process.env } = {}) {
    if (env.YTDLP_JS_RUNTIME) return { arg: env.YTDLP_JS_RUNTIME, source: 'YTDLP_JS_RUNTIME' };
    if (nodeMajor(nodeVersion) >= MIN_NODE_MAJOR) return { arg: `node:${execPath}`, source: 'node' };

    const local = path.join(binDir, process.platform === 'win32' ? 'deno.exe' : 'deno');
    if (fs.existsSync(local) && await check(local)) return { arg: `deno:${local}`, source: 'deno (bin)' };
    try {
        log(`[ytdlp] Node ${nodeVersion} is too old for yt-dlp's YouTube challenge solver (needs ${MIN_NODE_MAJOR}+); downloading Deno once...`);
        const bin = await download({ binDir });
        if (await check(bin)) { log(`[ytdlp] Deno ready: ${bin}`); return { arg: `deno:${bin}`, source: 'deno (downloaded)' }; }
        log('[ytdlp] the downloaded Deno does not run on this machine');
    } catch (e) {
        log(`[ytdlp] could not get Deno: ${e.message}`);
    }
    return { arg: `node:${execPath}`, source: 'node (unsupported - YouTube formats will probably fail)' };
}

let current = null;
let pending = null;
function ensure(opts) {
    if (!pending) pending = resolveRuntime(opts).then(r => { current = r; console.log(`[ytdlp] JS runtime for challenges: ${r.arg} [${r.source}]`); return r; })
        .catch(e => { pending = null; throw e; });
    return pending;
}
const currentArg = () => (current ? current.arg : `node:${process.execPath}`);

module.exports = { ensure, currentArg, resolveRuntime, downloadDeno, denoAsset, nodeMajor };
