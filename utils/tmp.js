// utils/tmp.js
//
// Temp-file handling for hosts where the system /tmp is tiny or shared.
//
// Why this exists: on one panel the bot crashed three times in five minutes with
// "ENOSPC: no space left on device" while the panel showed 238 MiB used of 25 GiB.
// The big disk was fine; the system /tmp was not. A lot of the bot writes to
// os.tmpdir(): yt-dlp unpacks itself there (a PyInstaller binary), the sticker /
// togif / tovid / play plugins make mkdtemp folders there, and Baileys writes media
// uploads there. Node's os.tmpdir() reads $TMPDIR on every call, and child processes
// inherit it, so setting TMPDIR once at boot moves all of it onto the big volume.
//
// Settings (optional, in .env):
//   NYRA_SYSTEM_TMP=1     leave the system temp dir alone (old behaviour)
//   NYRA_TMPDIR=/path     use this folder instead of <project>/temp

const fs = require('fs');
const os = require('os');
const path = require('path');

let managed = null; // the folder we redirected to, or null when we did not

function isTruthy(v) {
    return ['1', 'true', 'yes', 'on'].includes(String(v === undefined ? '' : v).trim().toLowerCase());
}

// Points TMPDIR / TEMP / TMP at a folder inside the project. Call this before
// anything that might create a temp file. Returns { dir, redirected }.
function setupTempDir({ rootDir, env = process.env } = {}) {
    if (isTruthy(env.NYRA_SYSTEM_TMP)) {
        managed = null;
        return { dir: os.tmpdir(), redirected: false };
    }

    const dir = env.NYRA_TMPDIR ? path.resolve(env.NYRA_TMPDIR) : path.join(rootDir, 'temp');
    try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
    } catch (e) {
        managed = null;
        return { dir: os.tmpdir(), redirected: false, error: e.message };
    }

    env.TMPDIR = dir;
    env.TEMP = dir;
    env.TMP = dir;
    managed = dir;
    return { dir, redirected: true };
}

function managedDir() {
    return managed;
}

function currentTempDir() {
    return os.tmpdir();
}

// ---- free space -------------------------------------------------------------

// { freeBytes, totalBytes } for the filesystem holding `p`, or null if unknown.
function freeSpace(p) {
    if (typeof fs.statfsSync !== 'function') return null;
    try {
        const s = fs.statfsSync(p);
        return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
    } catch (e) {
        return null;
    }
}

function fmtBytes(n) {
    if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(1) + ' GiB';
    if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MiB';
    return Math.round(n / 1024) + ' KiB';
}

function describeFree(label, p) {
    const f = freeSpace(p);
    if (!f) return `${label} (${p}): unknown`;
    return `${label} (${p}): ${fmtBytes(f.freeBytes)} free of ${fmtBytes(f.totalBytes)}`;
}

// Lines for the boot log. Always probes the real system /tmp too, so the logs
// show whether it is the small one, even after the redirect.
function bootReport({ rootDir }) {
    const lines = [
        describeFree('project', rootDir),
        describeFree('temp in use', os.tmpdir())
    ];
    if (process.platform !== 'win32' && path.resolve(os.tmpdir()) !== '/tmp') lines.push(describeFree('system /tmp', '/tmp'));
    return lines;
}

function lowSpaceWarning(p, minBytes = 100 * 1024 * 1024) {
    const f = freeSpace(p);
    return f && f.freeBytes < minBytes ? `only ${fmtBytes(f.freeBytes)} free` : null;
}

// ---- out-of-space classification -------------------------------------------

function isOutOfSpace(err) {
    if (!err) return false;
    if (err.code === 'ENOSPC' || err.code === 'EDQUOT') return true;
    return /ENOSPC|EDQUOT|no space left on device|disk quota exceeded/i.test(String(err.message || err));
}

// 'out-of-space' errors are about the host, not about the bot being in a bad state,
// so restarting does not help. Everything else keeps the old "restart" treatment.
function classifyUncaught(err) {
    return isOutOfSpace(err) ? 'out-of-space' : 'fatal';
}

// ---- sweeping ----------------------------------------------------------------

function dirSize(dir) {
    let total = 0;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return 0; }
    for (const e of entries) {
        const full = path.join(dir, e.name);
        try {
            if (e.isDirectory()) total += dirSize(full);
            else total += fs.lstatSync(full).size;
        } catch (err) { /* ignore */ }
    }
    return total;
}

// Removes files AND folders inside `dir` (never `dir` itself). With maxAgeMs > 0
// only entries not modified for that long are removed. Folders matter: yt-dlp's
// unpack folder and every mkdtemp folder is a directory, and the older sweep
// only deleted loose files, so those would have piled up inside temp/.
function sweepTempDir(dir, { maxAgeMs = 0, now = Date.now() } = {}) {
    let removed = 0;
    let freedBytes = 0;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return { removed, freedBytes }; }

    for (const e of entries) {
        const full = path.join(dir, e.name);
        try {
            const st = fs.lstatSync(full);
            if (maxAgeMs > 0 && now - st.mtimeMs < maxAgeMs) continue;
            freedBytes += e.isDirectory() ? dirSize(full) : st.size;
            fs.rmSync(full, { recursive: true, force: true });
            removed++;
        } catch (err) { /* in use or already gone */ }
    }
    return { removed, freedBytes };
}

module.exports = {
    setupTempDir,
    managedDir,
    currentTempDir,
    freeSpace,
    fmtBytes,
    describeFree,
    bootReport,
    lowSpaceWarning,
    isOutOfSpace,
    classifyUncaught,
    sweepTempDir
};
