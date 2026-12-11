const path = require('path');
const fs = require('fs');

// Temp redirect FIRST, before anything below can create a temp file. yt-dlp unpacks
// itself into $TMPDIR, the sticker/togif/tovid/play plugins use mkdtemp(os.tmpdir()),
// and Baileys writes media uploads there. On a host with a tiny system /tmp that
// means "ENOSPC" while the real disk is nearly empty. See utils/tmp.js.
require('dotenv').config();
const tmpUtil = require('./utils/tmp');
const tempSetup = tmpUtil.setupTempDir({ rootDir: __dirname });

const config = require('./config');
const logger = require('./services/logger');
const db = require('./services/database');
const { initScheduler } = require('./services/scheduler');
const { connectWhatsApp } = require('./handlers/connection');
const { loadPlugins } = require('./handlers/commandHandler');

function prepareDirectories() {
    const dirs = [
        config.paths.sessions,
        config.paths.logs,
        config.paths.temp,
        config.paths.assets
    ];

    for (const dir of dirs) {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    }
}

/**
 * Deletes leftover temp files from ffmpeg-based plugins (sticker, togif,
 * tovid, toimg, klipy, tenor, pinterest, tg, etc.) — covers both the loose
 * temp_*.{mp4,webp,jpg,jpeg,png,txt} files some plugins drop in the bot
 * root, and the temp/ subdirectory other plugins (pinterest.js, tg.js) use
 * instead. Nothing previously swept that second location, so it leaked
 * indefinitely and fed straight back into the ENOSPC disk-full failure.
 *
 * onlyStale gates deletion behind an age check (default 30 minutes) — pass
 * true when calling this while the bot is live, so an in-flight conversion
 * someone is actively using right now doesn't get its temp file yanked out
 * from under it. At boot, nothing can possibly be mid-operation yet, so the
 * unconditional (onlyStale = false) sweep is safe there.
 */
function cleanupOrphanedTempFiles(onlyStale = false, maxAgeMs = 30 * 60 * 1000) {
    const botRoot = __dirname;
    const rootPattern = /^temp_.*\.(mp4|webp|jpg|jpeg|png|txt)$/i;
    const now = Date.now();
    let removed = 0;

    const isStaleEnough = (fullPath) => {
        if (!onlyStale) return true;
        try {
            return now - fs.statSync(fullPath).mtimeMs >= maxAgeMs;
        } catch (e) {
            return false;
        }
    };

    // 1. Loose temp_* files in the bot root
    try {
        for (const file of fs.readdirSync(botRoot)) {
            if (!rootPattern.test(file)) continue;
            const fullPath = path.join(botRoot, file);
            if (!isStaleEnough(fullPath)) continue;
            try {
                fs.unlinkSync(fullPath);
                removed++;
            } catch (e) {}
        }
    } catch (e) {
        logger.error('Failed to sweep orphaned temp files in bot root:', e);
    }

    // 2. Everything inside the temp/ subdirectory — by definition nothing in
    //    there should outlive the operation that created it. Folders count too:
    //    now that TMPDIR points here, yt-dlp's unpack folder and every mkdtemp
    //    folder (nyra-ytdlp-*, nyra-play-*, ...) lives in it, and the old
    //    files-only sweep would have let those pile up.
    let freedBytes = 0;
    try {
        const tempDirs = new Set([path.join(botRoot, 'temp')]);
        const redirected = tmpUtil.managedDir();
        if (redirected) tempDirs.add(path.resolve(redirected));
        for (const dir of tempDirs) {
            const r = tmpUtil.sweepTempDir(dir, { maxAgeMs: onlyStale ? maxAgeMs : 0, now });
            removed += r.removed;
            freedBytes += r.freedBytes;
        }
    } catch (e) {
        logger.error('Failed to sweep temp/ directory:', e);
    }

    if (removed > 0) {
        logger.info(`🧹 Cleared ${removed} orphaned temp file(s)${onlyStale ? ' (stale sweep)' : ' left over from a previous run'}${freedBytes ? `, freed ${tmpUtil.fmtBytes(freedBytes)}` : ''}.`);
    }
}

// The uncaughtException / unhandledRejection handlers live in handlers/connection.js
// (installed when that file loads, which is before boot() runs). They used to be
// registered here as well, and this copy called process.exit(1) immediately, which
// raced connection.js's graceful exit and cut off its creds drain. One owner now.
function setupGlobalErrorGuards() {
    // intentionally empty: see handlers/connection.js installGlobalErrorHandlers()
}

async function boot() {
    console.log('\n==================================================');
    logger.info(`Starting ${config.botName} (Environment: ${config.env})...`);
    console.log('==================================================\n');

    // 1. Directories
    prepareDirectories();
    logger.info('System directories verified.');

    // Where temp files go, and how much room there is. The "system /tmp" line is
    // the one that explained an ENOSPC crash loop on a panel with a big disk.
    if (tempSetup.redirected) {
        logger.info(`🗂️ Temp files redirected to ${tempSetup.dir} (set NYRA_SYSTEM_TMP=1 in .env to use the system temp dir instead).`);
    } else {
        logger.info(`🗂️ Using the system temp dir ${tempSetup.dir}${tempSetup.error ? ` (redirect failed: ${tempSetup.error})` : ''}.`);
    }
    for (const line of tmpUtil.bootReport({ rootDir: __dirname })) logger.info(`[DISK] ${line}`);
    const lowTemp = tmpUtil.lowSpaceWarning(tmpUtil.currentTempDir());
    if (lowTemp) logger.warn(`[DISK] The temp folder has ${lowTemp} — media commands (.play, stickers, video) are likely to fail with ENOSPC.`);

    // Sweep any temp files orphaned by a previous crash before anything else runs
    cleanupOrphanedTempFiles();

    // Keep sweeping stale (30+ min old) temp files periodically while the
    // bot stays up, so leaks from crashed/interrupted conversions during
    // normal operation don't just accumulate silently until next restart.
    setInterval(() => cleanupOrphanedTempFiles(true), 15 * 60 * 1000);

    // Initialize Database & Cache
    db.init();
    logger.info('Database engine & memory cache active.');

    // Initialize Background Scheduler
    initScheduler();
    // (Duplicate 2-hour backup interval removed — scheduler.js already runs
    //  this exact job. Having both running forever, with createBackup()
    //  never pruning old snapshots, was pure unbounded waste.)

    // 2. Error Guards
    setupGlobalErrorGuards();
    logger.info('Global crash guards active.');

    // 3. Verification Summary
    logger.info(`Loaded Owners: ${config.owners.join(', ')}`);
    logger.info(`Default Prefix: "${config.defaultPrefix}"`);

    // 4. Load Plugins into Memory
    logger.info('Loading command plugins...');
    loadPlugins();

    // 5. Boot WhatsApp Connection Engine
    logger.info('Initializing Phase 2 (WhatsApp Engine)...');
    await connectWhatsApp();
}

boot().catch((err) => {
    logger.error('Fatal failure during boot procedure:', err);
    process.exit(1);
});
