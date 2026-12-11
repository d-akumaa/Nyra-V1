const fs = require('fs');
const path = require('path');
const config = require('../config');
const logger = require('../services/logger');

const KEEP_BACKUPS = 3;

class SessionManager {
    constructor() {
        // Must resolve exactly the same way connection.js resolves sessionDir
        // (path.resolve(__dirname, '..', config.paths.sessions || 'session')).
        // Previously this was just `config.paths.sessions` used as-is, which
        // if relative — resolves against process.cwd() instead of the
        // project directory. Any process manager/launcher that starts the
        // bot from a different working directory would then have this class
        // silently scanning/cleaning/clearing an entirely different, likely
        // nonexistent, directory: scanAndCleanCorruptedFiles(),
        // clearSessionForOffender(), etc. would all "succeed" (return 0,
        // log nothing wrong) while doing nothing to the real session files,
        // making the underlying corruption/Bad-MAC issue look self-healed
        // when it never actually was.
        this.sessionDir = path.resolve(__dirname, '..', config.paths.sessions || 'session');
    }

    /**
     * Checks if session files exist in the sessions directory
     */
    hasSession() {
        if (!fs.existsSync(this.sessionDir)) return false;
        const files = fs.readdirSync(this.sessionDir);
        return files.length > 0;
    }

    /**
     * Scans session-*.json and sender-key-*.json files for corruption —
     * specifically, files that don't even parse as valid JSON, which only
     * happens from a write getting cut off mid-flush (an abrupt kill of the
     * whole container, not just our process, has no chance to run any of
     * our own cleanup/drain logic and can land mid-write to these files,
     * which Baileys writes directly, outside our code).
     *
     * Deliberately narrow: only removes files that FAIL TO PARSE at all —
     * not files that parse fine but might be semantically stale (that's
     * what clearSessionForOffender/clearDeviceSessions are for, and stay
     * manual/targeted). A truncated file is unambiguous corruption, not a
     * judgment call, so it's safe to run automatically on every boot,
     * before useMultiFileAuthState ever tries to load it.
     *
     * Scoped to the exact same two safe-to-delete categories
     * clearDeviceSessions() already uses — never touches creds.json (the
     * device registration) or anything else, even if a wider corruption
     * scan might in theory be justified; this stays conservative.
     */
    scanAndCleanCorruptedFiles() {
        if (!fs.existsSync(this.sessionDir)) return 0;

        let removed = 0;
        for (const file of fs.readdirSync(this.sessionDir)) {
            if (!/^session-/.test(file) && !/^sender-key-/.test(file)) continue;

            const filePath = path.join(this.sessionDir, file);
            try {
                const raw = fs.readFileSync(filePath, 'utf8');
                JSON.parse(raw);
            } catch (e) {
                try {
                    fs.unlinkSync(filePath);
                    removed++;
                    logger.warn(`Removed corrupted (unparseable) session file: ${file}`);
                } catch (unlinkErr) {
                    logger.warn(`Found corrupted session file ${file} but couldn't remove it: ${unlinkErr.message}`);
                }
            }
        }

        if (removed > 0) {
            logger.warn(`Session integrity scan: removed ${removed} corrupted file(s) before connecting. ` +
                        `Affected contacts renegotiate on their next message — everyone else is unaffected.`);
        }
        return removed;
    }

    /**
     * Wipes session directory clean (used when logged out or force-resetting).
     *
     * DESTRUCTIVE: this removes creds.json too, which is the device
     * registration itself. After this the bot CANNOT reconnect on its own —
     * someone has to physically re-scan a QR / re-enter a pairing code.
     * Only correct when WhatsApp has actually invalidated the registration
     * (DisconnectReason.loggedOut). For decrypt failures use
     * clearDeviceSessions() instead.
     */
    clearSession() {
        if (!fs.existsSync(this.sessionDir)) return;

        // A logged-out code can be a false alarm. Keep a copy first so the old
        // session can be restored by renaming the backup folder back.
        let backup = null;
        try {
            backup = this.backupSession();
        } catch (err) {
            logger.error(`Could not back up the session (${err.message}) — leaving it untouched instead of wiping it.`);
            return;
        }

        fs.rmSync(this.sessionDir, { recursive: true, force: true });
        fs.mkdirSync(this.sessionDir, { recursive: true });
        logger.warn(backup
            ? `Session credentials cleared (full re-pair required). Old copy kept at: ${backup}`
            : 'Session credentials wiped (full re-pair required).');
    }

    /**
     * Copies the session directory to "<sessionDir>.bak-<timestamp>-<n>" and
     * keeps only the newest KEEP_BACKUPS copies. Returns the backup path, or
     * null when there was nothing to back up. Throws if the copy fails.
     */
    backupSession() {
        if (!fs.existsSync(this.sessionDir) || fs.readdirSync(this.sessionDir).length === 0) return null;

        SessionManager.backupCounter = (SessionManager.backupCounter || 0) + 1;
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const seq = String(SessionManager.backupCounter).padStart(4, '0');
        const dest = `${this.sessionDir}.bak-${stamp}-${seq}`;
        fs.cpSync(this.sessionDir, dest, { recursive: true });

        const parent = path.dirname(this.sessionDir);
        const prefix = `${path.basename(this.sessionDir)}.bak-`;
        const old = fs.readdirSync(parent).filter(n => n.startsWith(prefix)).sort().slice(0, -KEEP_BACKUPS);
        for (const name of old) {
            try { fs.rmSync(path.join(parent, name), { recursive: true, force: true }); } catch (e) { /* best effort */ }
        }
        return dest;
    }

    /**
     * Removes only the per-contact Signal session state, preserving
     * creds.json (the device registration) and app-state sync keys.
     *
     * ⚠️ MANUAL USE ONLY — do NOT wire this into automatic recovery.
     * Deleting a session file is safe for RECEIVING (the sender ships a
     * PreKeyWhisperMessage and the session rebuilds itself) but breaks
     * SENDING: libsignal's encrypt() needs an existing session record and
     * throws "SessionError: No sessions" without one. Baileys re-fetches
     * pre-key bundles via assertSessions(), but doing this for every
     * contact at once leaves gaps and takes the bot's outgoing messages
     * down until they fill in.
     *
     * Reach for this only when deliberately resetting one known-bad
     * conversation, with the bot restarted afterwards.
     */
    clearDeviceSessions() {
        if (!fs.existsSync(this.sessionDir)) return 0;

        let removed = 0;
        for (const file of fs.readdirSync(this.sessionDir)) {
            // session-*.json  = per-contact Signal sessions
            // sender-key-*    = per-group sender keys (same class of state)
            if (/^session-/.test(file) || /^sender-key-/.test(file)) {
                try {
                    fs.unlinkSync(path.join(this.sessionDir, file));
                    removed++;
                } catch (e) {
                    logger.warn(`Could not remove session file ${file}: ${e.message}`);
                }
            }
        }

        logger.warn(`Cleared ${removed} per-contact session file(s). Device registration kept — no re-pair needed.`);
        return removed;
    }

    /**
     * Deletes only the session file(s) for ONE specific contact/device
     * (identified by libsignal's "number.deviceId" address string, e.g.
     * "221943089332451.2" — this is what appears in Bad MAC stack traces).
     *
     * This is the surgical counterpart to clearDeviceSessions(): safe for
     * automatic use, because it can't break outgoing sends for anyone else
     * the way wiping every session at once did. Only that one contact/
     * device renegotiates on their next message; everyone else is
     * completely unaffected.
     */
    clearSessionForOffender(offenderId) {
        if (!offenderId || !fs.existsSync(this.sessionDir)) return 0;

        let removed = 0;
        for (const file of fs.readdirSync(this.sessionDir)) {
            if (file.startsWith(`session-${offenderId}`)) {
                try {
                    fs.unlinkSync(path.join(this.sessionDir, file));
                    removed++;
                    logger.warn(`Cleared stuck session file: ${file}`);
                } catch (e) {
                    logger.warn(`Could not remove session file ${file}: ${e.message}`);
                }
            }
        }
        return removed;
    }
}

module.exports = new SessionManager();
