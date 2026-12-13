/**
 * yt-dlp wrapper: the primary way .play and .video fetch from YouTube.
 *
 * Why: the third-party "wrapper APIs" and ytdl-core die every few weeks because
 * YouTube keeps changing its player. yt-dlp is the only tool that is updated
 * within days of each change. This module:
 *   - finds yt-dlp, or downloads the standalone binary from GitHub on first use
 *   - runs it with this bot's own Node as the JS runtime (YouTube now needs one
 *     to solve the signature/"n" challenge)
 *   - forces IPv4 (the host has no IPv6 route)
 *   - walks a chain of YouTube "player clients" until one works
 *   - updates itself (once a day, and once after an unexplained failure)
 *
 * Optional .env settings:
 *   YTDLP_PATH     full path to an existing yt-dlp binary
 *   YTDLP_COOKIES  path to a cookies.txt (Netscape format) from a THROWAWAY Google
 *                  account - fixes "Sign in to confirm you're not a bot" on VPS IPs.
 *                  If it is not set, a cookies.txt in the bot folder (or ./bin) is used.
 *                  The log says at first use which file is in use and whether it
 *                  looks like a real logged-in export.
 *   YTDLP_PROXY    e.g. http://user:pass@host:port (a residential proxy is the only
 *                  real fix when the server IP itself is blocked)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const http = require('./http');

const jsRuntime = require('./jsRuntime');
const warp = require('./warp');
const worker = require('./ytWorker');   // optional remote yt-dlp (YT_WORKER_URL), see yt-worker/
const BIN_DIR = path.join(__dirname, '..', 'bin');
const LOCAL_BIN = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

const RUN_TIMEOUT_MS = 4 * 60 * 1000;
const UPDATE_EVERY_MS = 24 * 60 * 60 * 1000;
const MAX_PARALLEL = 2;

// Tried in order; null = yt-dlp's own default. Different clients are blocked
// or PO-token-gated differently, so falling through them rescues many failures.
const PLAYER_CLIENTS = [null, 'tv', 'mweb', 'android_vr'];
// tv and android_vr don't work together with cookies, so with cookies they are just extra requests
// that make YouTube more suspicious.
const clientsToTry = () => (getCookies().file ? PLAYER_CLIENTS.filter(c => c !== 'tv' && c !== 'android_vr') : PLAYER_CLIENTS);

// ───────────────────────── binary management ─────────────────────────

let binPromise = null;
let lastUpdate = 0;

function assetName() {
    if (process.platform === 'win32') return 'yt-dlp.exe';
    if (process.platform === 'linux' && process.arch === 'x64') return 'yt-dlp_linux';
    if (process.platform === 'linux' && process.arch === 'arm64') return 'yt-dlp_linux_aarch64';
    if (process.platform === 'darwin') return 'yt-dlp_macos';
    return 'yt-dlp'; // python zipapp: needs python3 (Termux, 32-bit ARM, etc.)
}

function runOnce(bin, args, timeout = 30000) {
    return new Promise((resolve, reject) => {
        execFile(bin, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) return reject(new Error(String(stderr || err.message).slice(-400)));
            resolve(String(stdout));
        });
    });
}

async function works(bin) {
    try { await runOnce(bin, ['--version'], 20000); return true; } catch { return false; }
}

async function downloadBinary() {
    const name = assetName();
    console.log(`[ytdlp] downloading ${name} from GitHub...`);
    const res = await http.get(RELEASE + name, {
        responseType: 'arraybuffer', timeout: 120000, maxRedirects: 10,
        maxContentLength: 120 * 1024 * 1024
    });
    const buf = Buffer.from(res.data);
    if (buf.length < 1024 * 1024) throw new Error(`download too small (${buf.length} bytes)`);
    fs.mkdirSync(BIN_DIR, { recursive: true });
    const tmp = LOCAL_BIN + '.part';
    fs.writeFileSync(tmp, buf, { mode: 0o755 });
    fs.renameSync(tmp, LOCAL_BIN);
    try { fs.chmodSync(LOCAL_BIN, 0o755); } catch (_) {}
}

async function locateBinary() {
    const candidates = [process.env.YTDLP_PATH, LOCAL_BIN, 'yt-dlp'].filter(Boolean);
    for (const c of candidates) {
        if (await works(c)) return c;
    }
    await downloadBinary();
    if (await works(LOCAL_BIN)) return LOCAL_BIN;
    throw new Error('yt-dlp is not installed and the automatic download failed. Put a yt-dlp binary at ./bin/yt-dlp or set YTDLP_PATH.');
}

function getBinary() {
    if (!binPromise) {
        binPromise = locateBinary().then(bin => {
            console.log(`[ytdlp] using ${bin}`);
            maybeUpdate(bin, false);
            return bin;
        }).catch(err => { binPromise = null; throw err; });
    }
    return binPromise;
}

/**
 * Updates a copy of the binary and swaps it in with an atomic rename.
 *
 * `yt-dlp -U` overwrites its own file. The standalone build is a PyInstaller archive that
 * reads itself while it runs, so a yt-dlp started during that overwrite crashed with
 * "zlib.error: incorrect header check" (seen in the log: the `tv` client failed, then
 * "Updated yt-dlp" printed). A rename never exposes a half-written file: runs already
 * started keep the old inode, runs started afterwards get the new one.
 *
 * Returns true when an update was installed.
 */
async function updateBinaryAtomically(bin, { run = runOnce, check = works } = {}) {
    const copy = bin + '.upd';
    try {
        fs.copyFileSync(bin, copy);
        try { fs.chmodSync(copy, 0o755); } catch (_) {}
        const out = await run(copy, ['-U'], 90000);
        console.log(`[ytdlp] update: ${String(out).trim().split('\n').pop()}`);
        const updated = /updated|Updating to/i.test(out);
        if (!updated) return false;
        if (!(await check(copy))) throw new Error('the updated binary failed its self-check, kept the old one');
        fs.renameSync(copy, bin);
        return true;
    } finally {
        try { fs.unlinkSync(copy); } catch (_) {}   // gone already after a successful rename
    }
}

/** Self-update (works for the standalone binary; harmless no-op error otherwise). */
async function maybeUpdate(bin, force) {
    const now = Date.now();
    if (!force && now - lastUpdate < UPDATE_EVERY_MS) return false;
    if (force && now - lastUpdate < 10 * 60 * 1000) return false; // don't hammer GitHub
    lastUpdate = now;
    try {
        if (path.resolve(bin) === path.resolve(LOCAL_BIN)) return await updateBinaryAtomically(bin);
        // A binary somewhere else (YTDLP_PATH, system install): nothing safe to swap, update in place as before.
        const out = await runOnce(bin, ['-U'], 90000);
        console.log(`[ytdlp] update: ${out.trim().split('\n').pop()}`);
        return /updated|Updating to/i.test(out);
    } catch (e) {
        console.log(`[ytdlp] update skipped: ${e.message.split('\n').pop()}`);
        return false;
    }
}

// ───────────────────────── running it ─────────────────────────

let active = 0;
const waiters = [];
async function acquire() {
    if (active >= MAX_PARALLEL) await new Promise(r => waiters.push(r));
    active++;
}
function release() {
    active--;
    const next = waiters.shift();
    if (next) next();
}


// ───────────────────────── cookies ─────────────────────────
// The old code only added --cookies when YTDLP_COOKIES was set AND the file existed,
// and said nothing otherwise - so a wrong path, an empty variable or a bad export all
// looked exactly like "no cookies" in the log. This reports what is really happening.

const ROOT = path.join(__dirname, '..');
const COOKIE_FALLBACKS = [
    path.join(ROOT, 'cookies.txt'),
    path.join(BIN_DIR, 'cookies.txt'),
    path.join(ROOT, 'youtube-cookies.txt')
];
const AUTH_COOKIES = ['SID', 'HSID', 'SSID', 'APISID', 'SAPISID', '__Secure-1PSID', '__Secure-3PSID', 'LOGIN_INFO'];

/** Reads a cookies.txt and says whether it looks like a logged-in YouTube export. */
function analyseCookieFile(file, now = Date.now()) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (e) {
        return { readable: false, problems: [`cannot be read (${e.message})`] };
    }
    const lines = text.split(/\r?\n/);
    const problems = [];
    if (!/^#\s*(Netscape )?HTTP Cookie File/i.test(lines[0] || '')) {
        problems.push('the first line is not "# Netscape HTTP Cookie File" (yt-dlp can reject the file)');
    }
    if (text.includes('\r\n')) problems.push('it has Windows (CRLF) line endings');

    let youtube = 0;
    const authSeen = new Set();
    const authLive = new Set();
    for (let line of lines) {
        if (!line) continue;
        if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length);
        else if (line.startsWith('#')) continue;
        const f = line.split('\t');
        if (f.length < 7) continue;
        const domain = f[0].toLowerCase();
        if (!/(youtube|google)\.com$/.test(domain)) continue;
        if (/youtube\.com$/.test(domain)) youtube++;
        const name = f[5];
        if (!AUTH_COOKIES.includes(name)) continue;
        authSeen.add(name);
        const expires = Number(f[4]);
        if (!expires || expires * 1000 > now) authLive.add(name); // 0 = session cookie
    }

    if (youtube === 0) problems.push('it has no youtube.com cookies (exported from the wrong site or tab)');
    if (authSeen.size === 0) problems.push('it has no login cookies (SID / __Secure-3PSID / LOGIN_INFO) - the account was not logged in when it was exported');
    else if (authLive.size === 0) problems.push('its login cookies have all expired');

    return { readable: true, youtube, auth: [...authSeen], authLive: [...authLive], problems };
}

let cookieState = { key: null, file: null, report: null };

/** Which cookies.txt to hand to yt-dlp (or null). Logs what it decided whenever that changes. */
function getCookies() {
    const wanted = String(process.env.YTDLP_COOKIES || '').trim();
    let file = null;
    let why = '';

    if (wanted) {
        const abs = path.resolve(wanted);
        if (fs.existsSync(abs)) {
            file = abs;
        } else {
            why = `YTDLP_COOKIES is set to "${wanted}" but there is no file at ${abs} (the bot runs from ${process.cwd()})`;
        }
    }
    if (!file) {
        const found = COOKIE_FALLBACKS.find(f => fs.existsSync(f));
        if (found) {
            file = found;
            why = wanted ? `${why}; using ${found} instead` : `YTDLP_COOKIES is not set, found ${found}`;
        }
    }

    let mtime = 0;
    if (file) { try { mtime = fs.statSync(file).mtimeMs; } catch (_) {} }
    const key = `${file}|${mtime}|${why}`;
    if (key === cookieState.key) return cookieState;

    const report = file ? analyseCookieFile(file) : null;
    cookieState = { key, file, report };

    if (!file) {
        console.log(`[ytdlp] cookies: NONE in use. ${why ? why + '.' : 'YTDLP_COOKIES is not set and there is no cookies.txt in the bot folder.'} YouTube will keep asking servers to sign in.`);
    } else {
        if (why) console.log(`[ytdlp] cookies: ${why}.`);
        if (!report.readable) {
            console.log(`[ytdlp] cookies: ${file} ${report.problems[0]}.`);
        } else {
            const bad = report.problems.length ? ` PROBLEMS: ${report.problems.join('; ')}.` : ' Looks like a logged-in export.';
            console.log(`[ytdlp] cookies: using ${file} (${report.youtube} youtube.com cookies, login cookies: ${report.auth.join(', ') || 'none'}).${bad}`);
        }
    }
    return cookieState;
}

// yt-dlp prints this on stderr when YouTube rotated the session out from under the cookies.
// Warnings used to be switched off, so it never showed.
let lastCookieWarnAt = 0;
function noteCookieWarnings(stderr) {
    if (!/cookies.*(no longer valid|invalid|expired|rotated)|account cookies/i.test(stderr)) return;
    if (Date.now() - lastCookieWarnAt < 10 * 60 * 1000) return;
    lastCookieWarnAt = Date.now();
    const line = stderr.split('\n').find(l => /cookies/i.test(l)) || '';
    console.log(`[ytdlp] ⚠ yt-dlp says the YouTube cookies are no longer valid: ${line.trim().slice(0, 240)}`);
}

let lastBlockHelpAt = 0;
function explainBlock() {
    if (Date.now() - lastBlockHelpAt < 10 * 60 * 1000) return;
    lastBlockHelpAt = Date.now();
    const { file, report } = getCookies();
    if (!file) {
        console.log('[ytdlp] ⚠ YouTube blocked this server and no cookies are being sent. Put a cookies.txt in the bot folder (or set YTDLP_COOKIES) and restart.');
    } else if (report && report.problems.length) {
        console.log(`[ytdlp] ⚠ YouTube blocked this server and the cookies in ${file} look wrong: ${report.problems.join('; ')}. Export them again.`);
    } else {
        console.log(
            `[ytdlp] ⚠ YouTube blocked this server even though ${file} is being sent and looks fine. Either YouTube has already invalidated that ` +
            'session (it does this when the export came from a tab that stayed open: log in in a private window, open youtube.com/robots.txt, export, close the window), ' +
            'or the server IP itself is flagged (datacenter IPs often are) - then only YTDLP_PROXY with a residential proxy helps.'
        );
    }
}

// true while YouTube traffic goes through the free Cloudflare WARP tunnel (see utils/warp.js)
let viaWarp = false;

function baseArgs(client) {
    const args = [
        '--no-playlist', '--no-progress', '--no-colors',
        '--force-ipv4',
        '--js-runtimes', jsRuntime.currentArg(),
        '--remote-components', 'ejs:github',      // fetches the challenge solver if the build lacks it
        '--retries', '3', '--fragment-retries', '3',
        '--socket-timeout', '20',
        '--no-mtime'
    ];
    const cookies = getCookies();
    if (cookies.file) args.push('--cookies', cookies.file);
    const proxy = process.env.YTDLP_PROXY || (viaWarp ? warp.proxyUrl() : '');
    if (proxy) args.push('--proxy', proxy);
    if (client) args.push('--extractor-args', `youtube:player_client=${client}`);
    return args;
}

/** yt-dlp's own WARNING lines (first few). They usually name the cause of "Requested format is not available". */
function warningsOf(stderr, max = 3) {
    return String(stderr || '').split('\n').filter(l => /^WARNING/.test(l)).slice(0, max).map(l => l.slice(0, 240)).join(' | ');
}

function exec(bin, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        const timer = setTimeout(() => { child.kill('SIGKILL'); }, RUN_TIMEOUT_MS);
        child.stdout.on('data', d => { out += d; if (out.length > 8e6) out = out.slice(-8e6); });
        child.stderr.on('data', d => { err += d; if (err.length > 2e5) err = err.slice(-2e5); });
        child.on('error', e => { clearTimeout(timer); reject(e); });
        child.on('close', code => {
            clearTimeout(timer);
            noteCookieWarnings(err);
            if (code === 0) return resolve(out);
            const lines = err.trim().split('\n');
            const errorLines = lines.filter(l => /^ERROR/.test(l));
            const msg = (errorLines.length ? errorLines.slice(-2) : lines.slice(-3)).join(' | ') || `yt-dlp exited ${code}`;
            reject(Object.assign(new Error(msg), { stderr: err }));
        });
    });
}

// ───────────────────────── "YouTube is blocking this server" memory ─────────────────────────
// When every client fails with the bot check, the next requests would fail the same way and
// each one burned ~15 seconds on four more attempts. For BLOCK_MS after such a failure, YouTube
// jobs fail at once; the first request after that probes again, and any success clears it.

const BLOCK_MS = 10 * 60 * 1000;
let blockedUntil = 0;

function isBlocked(now = Date.now()) { return blockedUntil > now; }
function markBlocked(now = Date.now()) { blockedUntil = now + BLOCK_MS; }
function clearBlocked() { blockedUntil = 0; }

// When yt-dlp says "challenge solving failed" it never says why in the short error. Once per process
// we re-run a tiny verbose lookup and log only the lines about the JS runtime and the solver.
let jsDiagDone = false;
async function diagnoseJs(bin) {
    if (jsDiagDone) return;
    jsDiagDone = true;
    const args = [...baseArgs(null), '-v', '--simulate', '--no-warnings', 'https://www.youtube.com/watch?v=jNQXAC9IVRw'];
    const text = await new Promise(resolve => {
        let buf = '';
        const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        const t = setTimeout(() => child.kill('SIGKILL'), 60000);
        const take = d => { buf += d; if (buf.length > 4e5) buf = buf.slice(-4e5); };
        child.stdout.on('data', take); child.stderr.on('data', take);
        child.on('error', e => { clearTimeout(t); resolve(String(e.message)); });
        child.on('close', () => { clearTimeout(t); resolve(buf); });
    });
    const lines = text.split('\n').filter(l => /js ?runtime|jsc|ejs|solver|remote.component|challenge|node|deno|yt-dlp version|\[debug\] Python/i.test(l));
    console.log('[ytdlp] JS-challenge diagnosis (send this to the developer):\n' + (lines.slice(0, 25).map(l => '    ' + l.slice(0, 300)).join('\n') || '    (no relevant lines)'));
}

/** exec(), but if the binary itself turns out to be damaged, re-check it (and re-download it) once. */
async function execRepairing(bin, args) {
    try {
        return await exec(bin, args);
    } catch (e) {
        if (classify(e.stderr || e.message) !== 'corrupt') throw e;
        console.log('[ytdlp] the yt-dlp binary looks damaged (it was probably being replaced), re-checking it');
        await new Promise(r => setTimeout(r, 1500));
        if (!(await works(bin)) && path.resolve(bin) === path.resolve(LOCAL_BIN)) {
            try { await downloadBinary(); console.log('[ytdlp] downloaded a fresh yt-dlp'); }
            catch (d) { console.log(`[ytdlp] could not re-download yt-dlp: ${d.message}`); }
        }
        return exec(bin, args);
    }
}

/** Maps yt-dlp stderr to a category so we know whether another client could help. */
function classify(message) {
    const m = String(message).toLowerCase();
    // "Sign in to confirm your age" is about that one video, not about this server being blocked
    if (/confirm your age|age.restricted|inappropriate for some users/.test(m)) return 'unavailable';
    if (/sign in to confirm|not a bot|confirm you.re not/.test(m)) return 'bot';
    if (/private video|video unavailable|removed|members-only|age.restricted|not available in your country|premiere|live event|copyright/.test(m)) return 'unavailable';
    if (/http error 429|too many requests/.test(m)) return 'ratelimit';
    if (/file is larger than max-filesize|max-filesize/.test(m)) return 'toolarge';
    // The binary itself is broken (half-written, truncated download): PyInstaller's own errors.
    if (/pyimod|\[pyi-\d+|zlib\.error|failed to execute script|text file busy|exec format error/.test(m)) return 'corrupt';
    return 'other';
}

/**
 * Runs the chain; if YouTube blocks this server's own address, switches to the free WARP tunnel
 * (unless YTDLP_PROXY is set or YTDLP_WARP=off) and stays on it. YTDLP_WARP=always starts there.
 */
async function runChain(extra) {
    const mode = warp.mode();
    const mayUseWarp = mode !== 'off' && !process.env.YTDLP_PROXY;
    if (mayUseWarp && mode === 'always' && !viaWarp && await warp.ensure()) viaWarp = true;
    try {
        return await runChainCore(extra);
    } catch (e) {
        if (e.kind !== 'bot' || e.blockedFast || !mayUseWarp) throw e;
        if (viaWarp) {                       // WARP's address is blocked too: back off, try direct next time
            viaWarp = false; warp.reportFailure();
            console.log('[warp] YouTube blocks the WARP address as well; going back to the direct route');
            throw e;
        }
        if (!(await warp.ensure())) throw e;
        console.log('[ytdlp] direct route is blocked, retrying through Cloudflare WARP');
        viaWarp = true; clearBlocked();
        try {
            const out = await runChainCore(extra);
            console.log('[warp] YouTube works through WARP, staying on it');
            return out;
        } catch (e2) {
            if (e2.kind === 'bot') { viaWarp = false; warp.reportFailure(); console.log('[warp] YouTube blocks the WARP address too'); }
            throw e2;
        }
    }
}

/**
 * Runs yt-dlp through the client chain. `extra` are the job-specific args.
 * On an unexplained failure it updates yt-dlp once and retries the chain.
 */
async function runChainCore(extra) {
    if (isBlocked()) {
        const mins = Math.max(1, Math.ceil((blockedUntil - Date.now()) / 60000));
        throw Object.assign(
            new Error(`ERROR: [youtube] Sign in to confirm you're not a bot. YouTube blocked this server a moment ago, so I'm not retrying for about ${mins} min`),
            { kind: 'bot', blockedFast: true }
        );
    }
    await acquire();
    try {
        let bin = await getBinary();
        await jsRuntime.ensure();
        let lastErr;
        for (let round = 0; round < 2; round++) {
            for (const client of clientsToTry()) {
                try {
                    const out = await execRepairing(bin, [...baseArgs(client), ...extra]);
                    clearBlocked();
                    return out;
                } catch (e) {
                    lastErr = e;
                    const kind = classify(e.stderr || e.message);
                    const why = kind === 'other' ? warningsOf(e.stderr) : '';
                    console.log(`[ytdlp] client=${client || 'default'} failed (${kind}): ${e.message.slice(0, 220)}${why ? ` || ${why}` : ''}`);
                    if (kind === 'unavailable' || kind === 'toolarge') throw Object.assign(e, { kind });
                    if (kind === 'other' && /challenge solving failed|JavaScript runtime/i.test(e.stderr || '')) diagnoseJs(bin).catch(() => {});
                }
            }
            // Every client failed. If that's not a block, an outdated yt-dlp is the usual cause.
            if (round === 0 && classify(lastErr.stderr || lastErr.message) === 'other' && await maybeUpdate(bin, true)) {
                console.log('[ytdlp] updated, retrying');
                continue;
            }
            break;
        }
        const finalKind = classify(lastErr.stderr || lastErr.message);
        if (finalKind === 'bot') {
            markBlocked();
            console.log(`[ytdlp] YouTube is blocking this server: skipping YouTube downloads for ${BLOCK_MS / 60000} min, then trying again`);
            explainBlock();
        }
        throw Object.assign(lastErr, { kind: finalKind });
    } finally {
        release();
    }
}

// ───────────────────────── public helpers ─────────────────────────

function newTempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-ytdlp-'));
}

function cleanup(dir) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

async function fetchFile(url, { audioOnly, maxBytes, maxHeight = 720, plain = false }) {
    const dir = newTempDir();
    try {
        const extra = [
            '--max-filesize', String(maxBytes),
            '-o', path.join(dir, 'out.%(ext)s'),
            '--print', 'after_move:%(title)s'
        ];
        if (audioOnly) {
            // m4a/AAC plays natively on WhatsApp; only re-muxed if the source isn't m4a.
            extra.push('-f', 'ba[ext=m4a]/ba/b', '-x', '--audio-format', 'm4a');
        } else {
            // H.264 + AAC in mp4 = what WhatsApp can actually play. Falls back progressively.
            extra.push(
                '-f', `bv*[height<=${maxHeight}][vcodec^=avc1]+ba[ext=m4a]/b[height<=${maxHeight}][ext=mp4]/bv*[height<=${maxHeight}]+ba/b[height<=${maxHeight}]/b`,
                '--merge-output-format', 'mp4'
            );
        }
        extra.push(url);

        // plain = not YouTube (SoundCloud): no client chain, and the "YouTube is blocked" memory must not apply
        const stdout = plain ? await runPlain(extra) : await runChain(extra);
        const title = stdout.trim().split('\n').filter(Boolean).pop() || 'YouTube';
        const file = fs.readdirSync(dir).map(f => path.join(dir, f))
            .filter(f => !/\.(part|ytdl|temp)$/i.test(f))
            .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
        if (!file) throw new Error('yt-dlp finished but produced no file');
        const buffer = fs.readFileSync(file);
        if (buffer.length < 10 * 1024) throw new Error(`output too small (${buffer.length} bytes)`);
        return { buffer, title, ext: path.extname(file).slice(1) };
    } finally {
        cleanup(dir);
    }
}

/**
 * Runs `viaWorker` and `local` in the order YT_WORKER_MODE says (default: the worker first, then this machine).
 * kind 'unavailable' / 'toolarge' are final answers about the video, so they are never retried elsewhere.
 * With no worker configured this is just `local()`.
 */
async function withWorker(viaWorker, local) {
    if (!worker.configured()) return local();
    const mode = worker.mode();
    const final = e => e && (e.kind === 'unavailable' || e.kind === 'toolarge');
    const tryWorker = async () => {
        if (!worker.usable()) throw Object.assign(new Error('worker is resting after a failure'), { kind: 'other', skipped: true });
        return viaWorker();
    };
    if (mode === 'fallback') {
        try { return await local(); } catch (e) {
            if (final(e)) throw e;
            try { return await tryWorker(); } catch (e2) { if (final(e2) || e2.skipped) throw e2.skipped ? e : e2; console.log(`[ytdlp] worker also failed: ${e2.message}`); throw e; }
        }
    }
    try { return await tryWorker(); } catch (e) {
        if (final(e)) throw e;
        if (!e.skipped) console.log(`[ytdlp] worker failed (${e.kind || 'error'}): ${e.message}${mode === 'only' ? '' : ' - using this machine'}`);
        if (mode === 'only') throw e;
        return local();
    }
}

/** Downloads audio as m4a. Returns { buffer, title, mimetype }. */
async function downloadAudio(url, { maxBytes = 40 * 1024 * 1024 } = {}) {
    return withWorker(() => worker.downloadAudio(url, { maxBytes }), async () => {
        const r = await fetchFile(url, { audioOnly: true, maxBytes });
        return { buffer: r.buffer, title: r.title, mimetype: 'audio/mp4' };
    });
}

/** Downloads video as mp4 (<=720p by default). Returns { buffer, title, mimetype }. */
async function downloadVideo(url, { maxBytes = 100 * 1024 * 1024, maxHeight = 720 } = {}) {
    return withWorker(() => worker.downloadVideo(url, { maxBytes, maxHeight }), async () => {
        const r = await fetchFile(url, { audioOnly: false, maxBytes, maxHeight });
        return { buffer: r.buffer, title: r.title, mimetype: 'video/mp4' };
    });
}

/** Search fallback when yt-search breaks. Returns yt-search-shaped objects. */
async function search(query, limit = 10) {
    return withWorker(() => worker.search(query, limit), () => searchLocal(query, limit));
}

async function searchLocal(query, limit = 10) {
    const out = await runChain([
        '--flat-playlist', '--skip-download',
        '--print', '%(id)s\t%(title)s\t%(duration_string)s\t%(view_count)s\t%(channel)s',
        `ytsearch${limit}:${query}`
    ]);
    return out.split('\n').filter(Boolean).map(l => {
        const [id, title, dur, views, channel] = l.split('\t');
        return {
            videoId: id,
            url: `https://www.youtube.com/watch?v=${id}`,
            title,
            timestamp: dur && dur !== 'NA' ? dur : '?',
            views: Number(views) || 0,
            author: { name: channel && channel !== 'NA' ? channel : 'Unknown' },
            thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
        };
    }).filter(v => /^[\w-]{11}$/.test(v.videoId));
}

// ───────────────────────── SoundCloud fallback ─────────────────────────
// When YouTube blocks this server (datacenter IP), nothing from YouTube works, with or without
// cookies. SoundCloud does not do that to servers. It will not always have the exact upload,
// so a result is only accepted when its length and name agree with what was asked for.

const FILLER = new Set(['official', 'video', 'music', 'lyrics', 'lyric', 'audio', 'visualizer', 'remastered', 'remaster',
    'feat', 'featuring', 'with', 'the', 'and', 'full', 'version', 'topic', 'live', 'hd', 'mv', 'out', 'now']);

function significantWords(text) {
    return String(text || '').toLowerCase()
        .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ')              // "(Official Video)", "[4K]"
        .split(/[^\p{L}\p{N}]+/u)
        .filter(w => w.length >= 3 && !FILLER.has(w));
}

/**
 * candidates: [{ url, title, uploader, duration }]. Returns the first one that is the same
 * song: its length is within max(20s, 15%) of expectedSeconds, and at least half of the
 * significant words of `title` show up in its title or uploader. Null when none does.
 */
function matchSoundCloud(candidates, { title, expectedSeconds = 0 }, max = Infinity) {
    const words = significantWords(title);
    const found = [];
    for (const c of candidates || []) {
        if (found.length >= max) break;
        if (!c || !c.url) continue;
        if (expectedSeconds > 0) {
            if (!(c.duration > 0)) continue;
            if (Math.abs(c.duration - expectedSeconds) > Math.max(20, expectedSeconds * 0.15)) continue;
        }
        if (words.length) {
            const hay = `${c.title || ''} ${c.uploader || ''}`.toLowerCase();
            const hits = words.filter(w => hay.includes(w)).length;
            if (hits < Math.ceil(words.length * 0.5)) continue;
        }
        found.push(c);
    }
    return found;
}

function pickSoundCloud(candidates, opts) {
    return matchSoundCloud(candidates, opts, 1)[0] || null;
}

function parseSoundCloudList(stdout) {
    return String(stdout || '').split('\n').filter(Boolean).map(l => {
        const [url, duration, title, uploader] = l.split('\t');
        const d = Number(duration);
        return { url, duration: Number.isFinite(d) ? d : 0, title: title || '', uploader: uploader && uploader !== 'NA' ? uploader : '' };
    }).filter(c => /^https?:\/\//.test(c.url || ''));
}

/** One yt-dlp run without the YouTube client chain (those clients mean nothing to SoundCloud). */
async function runPlain(extra) {
    await acquire();
    try {
        const bin = await getBinary();
        return await execRepairing(bin, [...baseArgs(null), ...extra]);
    } finally {
        release();
    }
}

/**
 * Downloads the same song from SoundCloud. Throws when nothing there matches.
 * Returns { buffer, title, mimetype, source, matched }.
 */
async function downloadFromSoundCloud(title, { expectedSeconds = 0, maxBytes = 40 * 1024 * 1024, run = runPlain, fetch = fetchFile } = {}) {
    const words = significantWords(title);
    const query = (words.length ? words : String(title || '').split(/\s+/)).join(' ').slice(0, 120);
    if (!query.trim()) throw new Error('nothing to search for');

    const out = await run([
        '--yes-playlist', '--skip-download',
        '--print', '%(webpage_url)s\t%(duration)s\t%(title)s\t%(uploader)s',
        `scsearch6:${query}`
    ]);
    const matches = matchSoundCloud(parseSoundCloudList(out), { title, expectedSeconds }, 3);
    if (!matches.length) throw new Error('no SoundCloud result matched the length and name');

    // Label-licensed tracks come back "DRM protected": go on to the next matching upload.
    let lastErr;
    for (const hit of matches) {
        try {
            const r = await fetch(hit.url, { audioOnly: true, maxBytes, plain: true });
            return { buffer: r.buffer, title: r.title, mimetype: 'audio/mp4', source: 'SoundCloud', matched: `${hit.uploader ? hit.uploader + ' - ' : ''}${hit.title}` };
        } catch (e) {
            lastErr = e;
            console.log(`[ytdlp] SoundCloud result "${hit.title}" failed: ${String(e.message).slice(0, 140)}`);
        }
    }
    throw lastErr;
}

module.exports = {
    downloadAudio, downloadVideo, downloadFromSoundCloud, search, getBinary, classify, analyseCookieFile, getCookies,
    isBlocked,
    _internals: { withWorker, updateBinaryAtomically, pickSoundCloud, matchSoundCloud, warningsOf, significantWords, parseSoundCloudList, markBlocked, clearBlocked, isBlocked, BLOCK_MS }
};
