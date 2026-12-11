const fs = require('fs');
const path = require('path');
const logger = require('../services/logger');

// A lock is reclaimed when EITHER independent signal says the original
// owner is gone:
//   1. Its PID no longer resolves to a running process, OR
//   2. The lock file hasn't been refreshed recently, even though its PID
//      currently happens to match a running process.
//
// (2) exists because PIDs get reused — especially in containers. A fresh
// container's PID namespace starts back at low numbers, so after a
// container/host restart it's entirely possible for a brand-new, completely
// unrelated process to be handed the exact same PID a previous, long-dead
// instance recorded in this file. Checking PID liveness alone would then
// wrongly conclude "another instance is still running" and refuse to
// start — a real, if intermittent, cause of needing to manually clear the
// lock file after a restart. A genuinely live instance re-touches this
// file's mtime on every heartbeat (see connection.js's installHeartbeat),
// so mtime freshness is what actually distinguishes "still running" from
// "PID coincidentally reused."
const STALE_LOCK_MAX_AGE_MS = 5 * 60 * 1000; // comfortably above the 2-minute heartbeat interval

function acquireLock(sessionDir) {
    const lockPath = path.join(sessionDir, '.instance.lock');

    try {
        fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
    } catch (e) {
        if (e.code !== 'EEXIST') throw e;

        let oldPid = NaN;
        let lockAgeMs = Infinity;
        try {
            oldPid = parseInt(fs.readFileSync(lockPath, 'utf8').trim(), 10);
            lockAgeMs = Date.now() - fs.statSync(lockPath).mtimeMs;
        } catch (readErr) {
            try {
                fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
                return finishAcquire(lockPath);
            } catch (retryErr) {
                logger.error('❌ Could not acquire instance lock (race on release). Exiting.');
                process.exit(1);
            }
        }

        let stillAlive = false;
        if (!isNaN(oldPid)) {
            try {
                process.kill(oldPid, 0);
                stillAlive = true;
            } catch (killErr) {
                stillAlive = false;
            }
        }

        const recentlyTouched = lockAgeMs <= STALE_LOCK_MAX_AGE_MS;

        if (stillAlive && recentlyTouched && oldPid !== process.pid) {
            logger.error(
                `❌ Another instance (PID ${oldPid}) already holds session/, lock refreshed ${Math.round(lockAgeMs / 1000)}s ago. ` +
                `Refusing to start a second process against the same auth state. Exiting.`
            );
            process.exit(1);
        }

        if (stillAlive && !recentlyTouched) {
            logger.warn(
                `⚠️ Lock file's PID ${oldPid} is currently running, but the lock hasn't been refreshed in ` +
                `${Math.round(lockAgeMs / 1000)}s — almost certainly a reused PID from an unrelated process after a ` +
                `restart, not the actual previous owner. Reclaiming it.`
            );
        } else {
            logger.warn(`⚠️ Stale lock file (PID ${oldPid} not running). Reclaiming it.`);
        }
        fs.writeFileSync(lockPath, String(process.pid));
    }

    return finishAcquire(lockPath);
}

function finishAcquire(lockPath) {
    const isOurs = () => {
        try {
            return fs.existsSync(lockPath) && fs.readFileSync(lockPath, 'utf8').trim() === String(process.pid);
        } catch (e) {
            return false;
        }
    };

    const release = () => {
        try {
            if (isOurs()) fs.unlinkSync(lockPath);
        } catch (e) {}
    };

    // Called periodically by connection.js's heartbeat while this process
    // is alive and well, so a stale-but-PID-coincidentally-matching lock
    // can be told apart from a genuinely still-running instance.
    release.touch = () => {
        try {
            if (isOurs()) {
                const now = new Date();
                fs.utimesSync(lockPath, now, now);
            }
        } catch (e) {}
    };

    process.once('exit', release);
    process.once('SIGINT', () => { release(); process.exit(); });
    process.once('SIGTERM', () => { release(); process.exit(); });

    return release;
}

module.exports = { acquireLock };
