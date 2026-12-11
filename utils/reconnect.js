// utils/reconnect.js
//
// Owns the "am I connecting / is a retry already queued" state for the WhatsApp socket.
//
// Why this exists: connectWhatsApp() used to call scheduleReconnect() from its own catch
// block, while its `connecting` flag was still true (the finally that clears it runs
// afterwards). scheduleReconnect() saw "connecting" and silently dropped the retry
// ("Reconnect already pending - ignoring duplicate close event"). Any failure while
// building the first socket (corrupt creds, a thrown error in setup) therefore left the
// process alive, with heartbeats, and no socket and no retry, forever.
// Here a failed attempt is retried only AFTER the connecting flag is cleared.

function createReconnector({
    connect,                       // async () => any: one connection attempt (may throw)
    logger,
    baseDelayMs = 2000,
    maxDelayMs = 60000,
    setTimer = setTimeout
}) {
    let connecting = false;
    let pending = false;
    let attempts = 0;

    function schedule() {
        if (pending || connecting) {
            logger.info('↩️ Reconnect already pending — ignoring duplicate close event.');
            return false;
        }
        pending = true;
        attempts++;
        const delay = Math.min(baseDelayMs * Math.pow(2, attempts - 1), maxDelayMs);
        logger.info(`🔄 Reconnect attempt #${attempts} scheduled in ${delay / 1000}s...`);
        setTimer(() => {
            pending = false;
            run();
        }, delay);
        return true;
    }

    async function run() {
        if (connecting) {
            logger.warn('⚠️ connectWhatsApp() called while already connecting — ignoring.');
            return undefined;
        }
        connecting = true;
        let result;
        let failed = false;
        try {
            result = await connect();
        } catch (err) {
            failed = true;
            logger.error('Fatal error during connectWhatsApp execution:', err);
        } finally {
            connecting = false;
        }
        // Only now is it safe to queue the retry (see the note at the top of the file).
        if (failed) schedule();
        return result;
    }

    return {
        run,
        schedule,
        resetAttempts() { attempts = 0; },
        get attempts() { return attempts; },
        get connecting() { return connecting; },
        get pending() { return pending; }
    };
}

module.exports = { createReconnector };
