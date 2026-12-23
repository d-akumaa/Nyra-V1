const path = require('path');
const fs = require('fs');
const makeWASocket = require('@whiskeysockets/baileys').default;
const { createReconnector } = require('../utils/reconnect');
const {
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    fetchLatestWaWebVersion,
    Browsers,
    DisconnectReason
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const { createRetryCounterCache, phoneResendEnabled } = require('../utils/retryCache');
const { createBaileysLogger } = require('../utils/baileysLog');
const { createFailedMessageAcker } = require('../utils/failedAck');
const retryCounterCache = createRetryCounterCache();     // one for every socket, so counts survive reconnects
let qrcodeTerminal = null;
try { qrcodeTerminal = require('qrcode-terminal'); } catch { /* falls back to link only */ }
const { resolveWaVersion } = require('../utils/waVersion');

const config = require('../config');
const logger = require('../services/logger');
const sessionManager = require('./sessions');
const handleMessages = require('./message');
const { handleParticipantsUpdate } = require('./groupEvents');
const { acquireLock } = require('../utils/instanceLock');
const { createSerialQueue } = require('../utils/credsQueue');
const diag = require('../utils/diag');
const { attachStatusAck } = require('../utils/statusAck');
const tmpUtil = require('../utils/tmp');
require('../utils/audioSticker').install();   // receive WhatsApp sound stickers (field 134)

let sock = null;
const MAX_RECONNECT_DELAY = 60000;


let saveCredsQueue = null;

// Used by the heartbeat's stale-connection path below, so a second
// "socket confirmed closed" restart doesn't fire again immediately after
// one already happened and didn't help.
const RECOVERY_MARKER_MAX_AGE_MS = 20 * 60 * 1000;

function getRecoveryMarkerPath() {
    const logsDir = config.paths.logs || path.resolve(__dirname, '..', 'logs');
    try {
        if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });
    } catch (e) {}
    return path.join(logsDir, '.recovery-marker');
}

function hasRecentRecoveryMarker() {
    try {
        const markerPath = getRecoveryMarkerPath();
        if (!fs.existsSync(markerPath)) return false;
        const { mtimeMs } = fs.statSync(markerPath);
        return (Date.now() - mtimeMs) < RECOVERY_MARKER_MAX_AGE_MS;
    } catch (e) {
        return false;
    }
}

function writeRecoveryMarker() {
    try {
        fs.writeFileSync(getRecoveryMarkerPath(), String(Date.now()));
    } catch (e) {}
}

function clearRecoveryMarker() {
    try {
        const markerPath = getRecoveryMarkerPath();
        if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
    } catch (e) {}
}

let lockAcquired = false;
let releaseLock = null;

// Guards gracefulExit against running twice at once, and against a hung
// cleanup step wedging the process forever instead of actually exiting.
let exiting = false;

async function gracefulExit(code = 0) {
    if (exiting) return;
    exiting = true;

    const hardExitTimer = setTimeout(() => {
        try {
            logger.error('⏱️ [EXIT] Cleanup took too long — forcing immediate exit so the launcher can respawn.');
        } catch (e) {}
        process.exit(code);
    }, 8000);
    if (typeof hardExitTimer.unref === 'function') hardExitTimer.unref();

    try {
        if (saveCredsQueue) await saveCredsQueue.drain();
    } catch (e) {}

    try {
        sock?.ev?.removeAllListeners();
        sock?.end(undefined);
    } catch (e) {}

    try {
        if (releaseLock) releaseLock();
    } catch (e) {}

    clearTimeout(hardExitTimer);
    process.exit(code);
}

// -------------------------------------------------------------
// GLOBAL ERROR / SIGNAL HANDLERS
// -------------------------------------------------------------
// unhandledRejection: logged, not fatal — usually just a failed fetch in
// some plugin, not a reason to drop the connection for everyone.
// uncaughtException: something escaped every try/catch, so internal state
// may be unreliable. Restart deliberately through gracefulExit so the
// lock/queue are still released properly.
//
// Out of disk space is the exception to "restart on uncaught": it says nothing
// about the bot's own state, restarting frees nothing, and on a host with a
// small temp dir it turned one failed media command into a crash loop (three
// restarts in five minutes, dropping the WhatsApp connection each time). So an
// ENOSPC / EDQUOT is logged with the disk numbers, stale temp files are swept,
// and the bot stays up. The one command that hit it fails; everything else lives.
let lastOutOfSpaceAt = 0;
let outOfSpaceSuppressed = 0;
function handleOutOfSpace(err) {
    const now = Date.now();
    if (now - lastOutOfSpaceAt < 60 * 1000) {
        outOfSpaceSuppressed++; // one report and one sweep a minute is plenty
        return;
    }
    lastOutOfSpaceAt = now;

    const botRoot = path.resolve(__dirname, '..');
    const dir = tmpUtil.managedDir() || path.join(botRoot, 'temp');
    const { removed, freedBytes } = tmpUtil.sweepTempDir(dir, { maxAgeMs: 2 * 60 * 1000 });
    const more = outOfSpaceSuppressed ? ` (+${outOfSpaceSuppressed} more since the last report)` : '';
    outOfSpaceSuppressed = 0;

    logger.error(
        `💾 [DISK FULL] ${err && err.code ? err.code : 'ENOSPC'}: a write failed because the disk ran out of space${more}. ` +
        `NOT restarting (that frees nothing); the command that hit it will fail. ` +
        `Swept ${removed} stale temp entr${removed === 1 ? 'y' : 'ies'} (${tmpUtil.fmtBytes(freedBytes)}) from ${dir}. ` +
        tmpUtil.bootReport({ rootDir: botRoot }).join(' | ')
    );
}

let globalHandlersInstalled = false;
function installGlobalErrorHandlers() {
    if (globalHandlersInstalled) return;
    globalHandlersInstalled = true;

    process.on('unhandledRejection', (reason) => {
        if (tmpUtil.isOutOfSpace(reason)) return handleOutOfSpace(reason);
        logger.error('🚨 [UNHANDLED REJECTION] Not restarting, but this is a bug somewhere — please check:', reason);
    });

    process.on('uncaughtException', (err) => {
        if (tmpUtil.classifyUncaught(err) === 'out-of-space') return handleOutOfSpace(err);
        logger.error('💥 [UNCAUGHT EXCEPTION] Restarting to recover from an unknown process state:', err);
        gracefulExit(1);
    });

    process.on('SIGINT', () => {
        logger.info('📴 [SIGINT] Shutting down cleanly...');
        gracefulExit(0);
    });

    process.on('SIGTERM', () => {
        logger.info('📴 [SIGTERM] Shutting down cleanly...');
        gracefulExit(0);
    });
}

const HEARTBEAT_INTERVAL_MS = 2 * 60 * 1000;
let totalMessagesReceived = 0;
let messagesSinceLastHeartbeat = 0;
let heartbeatInstalled = false;

const STALE_CONNECTION_BEAT_LIMIT = 5;
let staleConnectionBeats = 0;

// A quiet period with zero inbound messages is normal (nobody messaged
// overnight) and isn't itself evidence of a dead socket. Instead we
// actually probe liveness with a cheap round trip when idle, rather than
// inferring health from message volume.
const IDLE_PROBE_TIMEOUT_MS = 15000;
const IDLE_PROBE_FAIL_LIMIT = 3;
let idleProbeFailures = 0;

// "Deaf socket" guard. The probe above only WRITES to the socket (sendPresenceUpdate never waits
// for a reply), so it still passes when WhatsApp stops delivering messages to us after a
// reconnect (ws=open, msgsSinceLastBeat=0 for ages). Real-traffic check: if the bot was busy
// recently and then goes completely silent for several beats, force a fresh connection.
const BUSY_BEAT_MESSAGES = 10;          // msgs in one beat that prove this bot normally has traffic
const BUSY_WINDOW_MS = 45 * 60 * 1000;  // "recently busy" = a busy beat within the last 45 min
const SILENT_RESTART_BEATS = 4;         // 4 beats of zero inbound (~8 min with a 2 min beat)
let lastBusyAt = 0;
let silentBeats = 0;

async function probeConnectionLiveness() {
    if (!sock || !sock.user) return true; // still mid-handshake, don't count this as a failure
    let timeoutId;
    try {
        await Promise.race([
            sock.sendPresenceUpdate('available'),
            new Promise((_, reject) => {
                timeoutId = setTimeout(() => reject(new Error('liveness probe timed out')), IDLE_PROBE_TIMEOUT_MS);
            })
        ]);
        return true;
    } catch (e) {
        return false;
    } finally {
        clearTimeout(timeoutId);
    }
}

function readSocketOpenState() {
    const ws = sock?.ws;
    if (!ws) return false;

    if (typeof ws.isOpen === 'boolean') return ws.isOpen;
    if (typeof ws.isClosed === 'boolean') return !ws.isClosed;
    if (typeof ws.socket?.readyState === 'number') return ws.socket.readyState === 1;
    if (typeof ws.readyState === 'number') return ws.readyState === 1;

    return null;
}

function installHeartbeat() {
    if (heartbeatInstalled) return;
    heartbeatInstalled = true;

    setInterval(async () => {
        // Keeps the instance lock's mtime fresh so acquireLock() can tell a
        // reused PID apart from the real still-running owner.
        if (typeof releaseLock === 'function' && releaseLock.touch) releaseLock.touch();

        const mem = process.memoryUsage();
        const rssMb = (mem.rss / 1024 / 1024).toFixed(1);
        const heapMb = (mem.heapUsed / 1024 / 1024).toFixed(1);
        const uptimeMin = (process.uptime() / 60).toFixed(1);

        const openState = readSocketOpenState();
        const connState = openState === true ? 'open'
            : openState === false ? 'closed'
            : 'unknown';

        logger.info(
            `💓 [HEARTBEAT] uptime=${uptimeMin}m mem=${rssMb}MB(rss)/${heapMb}MB(heap) ` +
            `ws=${connState} msgsTotal=${totalMessagesReceived} msgsSinceLastBeat=${messagesSinceLastHeartbeat}` +
            diag.heartbeatSuffix()
        );

        const beatCount = messagesSinceLastHeartbeat;
        const hadRealTrafficThisBeat = beatCount > 0;
        messagesSinceLastHeartbeat = 0;

        if (beatCount >= BUSY_BEAT_MESSAGES) lastBusyAt = Date.now();
        silentBeats = hadRealTrafficThisBeat ? 0 : silentBeats + 1;
        if (silentBeats >= SILENT_RESTART_BEATS && openState !== false && (Date.now() - lastBusyAt) < BUSY_WINDOW_MS) {
            silentBeats = 0;
            logger.error(
                `🔇 [HEARTBEAT] No inbound messages for ${SILENT_RESTART_BEATS} beats right after heavy traffic — ` +
                `the socket reports '${connState}' but looks deaf. Restarting to force a fresh connection.`
            );
            restartBot();
            return;
        }

        if (hadRealTrafficThisBeat) {
            staleConnectionBeats = 0;
            idleProbeFailures = 0;
            clearRecoveryMarker();
            return;
        }

        if (openState !== false) {
            staleConnectionBeats = 0;

            const alive = await probeConnectionLiveness();
            if (alive) {
                idleProbeFailures = 0;
                return;
            }

            idleProbeFailures++;
            logger.warn(
                `💤 [HEARTBEAT] Liveness probe failed (${idleProbeFailures}/${IDLE_PROBE_FAIL_LIMIT}) ` +
                `while idle and socket reports '${connState}'.`
            );

            if (idleProbeFailures >= IDLE_PROBE_FAIL_LIMIT) {
                idleProbeFailures = 0;
                logger.error(
                    `🧟 [HEARTBEAT] Liveness probe failed ${IDLE_PROBE_FAIL_LIMIT} times in a row — ` +
                    `the socket claims to be '${connState}' but isn't actually responding. Restarting to force a fresh connection.`
                );
                restartBot();
            }
            return;
        }

        idleProbeFailures = 0;
        staleConnectionBeats++;
        if (staleConnectionBeats >= STALE_CONNECTION_BEAT_LIMIT) {
            staleConnectionBeats = 0;

            if (hasRecentRecoveryMarker()) {
                logger.error(
                    `♻️ [HEARTBEAT] Socket still closed shortly after a previous auto-recovery — ` +
                    `a plain restart didn't fix it last time. Restarting again and backing off.`
                );
                clearRecoveryMarker();
                gracefulExit(0);
                return;
            }

            logger.error(
                `🔥 [HEARTBEAT] Socket confirmed closed for ${STALE_CONNECTION_BEAT_LIMIT} consecutive beats ` +
                `(~${(STALE_CONNECTION_BEAT_LIMIT * HEARTBEAT_INTERVAL_MS / 60000).toFixed(0)}min) with no reconnect ever firing. ` +
                `Forcing a restart to recover.`
            );
            writeRecoveryMarker();
            restartBot();
        }
    }, HEARTBEAT_INTERVAL_MS);
}

// -------------------------------------------------------------
// BAD MAC LOGGING (no longer auto-restarts or clears sessions)
// -------------------------------------------------------------
// Bad MAC / MessageCounterError here isn't session corruption — it's a
// known upstream Baileys bug where a message gets decrypted against the
// wrong identity form (LID vs phone-number JID) for the same device, most
// common on an account's own multi-device sync traffic. Clearing session
// files or restarting doesn't fix that; it just resets the clock until
// the next mismatched stanza. The real fix belongs in the Baileys
// dependency (see WhiskeySockets/Baileys PR #2763). This just keeps a
// visible, rate-limited count so a real flood is still noticeable in
// logs, without the bot punishing itself with restarts it can't solve.
const BAD_MAC_LOG_INTERVAL_MS = 60000;
let badMacCount = 0;
let badMacWindowStart = Date.now();

function installBadMacWatchdog() {
    const originalConsoleError = console.error;
    console.error = (...args) => {
        const text = args.map(a => (a && a.stack) || (a && a.message) || a).join(' ');

        // libsignal prints this bare line right before each Bad MAC error. The Bad MAC
        // that follows is counted below, so this one is pure repeat noise.
        if (args.length === 1 && typeof args[0] === 'string' && args[0].startsWith('Failed to decrypt message with any known session')) return;

        if (typeof text === 'string' && (text.includes('Bad MAC') || text.includes('MessageCounterError'))) {
            badMacCount++;
            const now = Date.now();
            if (now - badMacWindowStart > BAD_MAC_LOG_INTERVAL_MS) {
                originalConsoleError(
                    `ℹ️ [DECRYPT] ${badMacCount} Bad MAC / MessageCounterError signal(s) in the last ` +
                    `${(BAD_MAC_LOG_INTERVAL_MS / 1000).toFixed(0)}s — informational only, no restart triggered.`
                );
                badMacCount = 0;
                badMacWindowStart = now;
            }
            return;
        }
        originalConsoleError(...args);
    };
}

// -------------------------------------------------------------
// SESSION LOG CONDENSER
// -------------------------------------------------------------
// Baileys/libsignal dump the full session object (chain keys, ratchet
// state, raw buffers) on every session close, which is constant noise
// during any decrypt trouble. Condenses each dump to one line — the
// signal (a session closed, for whom) stays visible without the cost.
let logFilterInstalled = false;

function installSessionLogFilter() {
    if (logFilterInstalled) return;
    logFilterInstalled = true;

    // libsignal prints these session dumps with console.info (older paths use console.log),
    // so both have to be wrapped. A dump includes raw ratchet/private key buffers, so keeping
    // them out of the logs is also a safety win, not just noise reduction.
    const SESSION_DUMP = /^(Closing session|Opening session|Removing old closed session|Session already (closed|open)|Migrating session)/;
    for (const method of ['log', 'info']) {
        const original = console[method];
        console[method] = (...args) => {
            if (typeof args[0] === 'string' && SESSION_DUMP.test(args[0]) && args[1] && typeof args[1] === 'object') {
                const regId = args[1].registrationId ?? 'unknown';
                original(`${args[0].replace(/:\s*$/, '')} (registrationId=${regId})`);
                return;
            }
            original(...args);
        };
    }
}

// -------------------------------------------------------------
// STALE TEMP FILE SWEEP
// -------------------------------------------------------------
// Media plugins (klipy, nsfwreacts, react, sticker, take, tenor, toimg,
// pinterest, etc.) write temp_*.* files and clean up in their own
// finally block — which can't run if the process gets killed mid-command.
// Runs once at boot, before anything could be mid-flight, so nothing
// actually in use is ever at risk.
function sweepStaleTempFiles() {
    const repoRoot = path.resolve(__dirname, '..');
    let removed = 0;

    try {
        for (const file of fs.readdirSync(repoRoot)) {
            if (/^temp_/.test(file)) {
                try {
                    fs.unlinkSync(path.join(repoRoot, file));
                    removed++;
                } catch (e) {}
            }
        }
    } catch (e) {}

    const tempDir = path.join(repoRoot, 'temp');
    try {
        if (fs.existsSync(tempDir)) {
            for (const file of fs.readdirSync(tempDir)) {
                try {
                    fs.unlinkSync(path.join(tempDir, file));
                    removed++;
                } catch (e) {}
            }
        }
    } catch (e) {}

    return removed;
}

// One connection attempt. Throws on failure; utils/reconnect.js owns the connecting flag
// and queues the retry (after the flag is cleared).
async function connectOnce() {
    {
        if (sock) {
            try {
                sock.ev.removeAllListeners('connection.update');
                sock.ev.removeAllListeners('creds.update');
                sock.ev.removeAllListeners('messages.upsert');
                sock.end(undefined);
                sock = null;
            } catch (cleanupErr) {
                logger.warn('Cleanup of old socket instance:', cleanupErr.message);
            }
        }

        const sessionDir = path.resolve(__dirname, '..', config.paths.sessions || 'session');
        if (!fs.existsSync(sessionDir)) {
            fs.mkdirSync(sessionDir, { recursive: true });
        }

        if (!lockAcquired) {
            releaseLock = acquireLock(sessionDir);
            lockAcquired = true;
            installBadMacWatchdog();
            // Must stay AFTER installBadMacWatchdog() so it wraps console.error on top of it.
            require('../utils/sessionHeal').install(sessionManager);
            installHeartbeat();
            installSessionLogFilter();
            diag.logInstalledBaileys(logger);
        }

        const cleanedCount = sessionManager.scanAndCleanCorruptedFiles();
        if (cleanedCount > 0) {
            logger.warn(`♻️ Pre-flight scan removed ${cleanedCount} corrupted session file(s) before connecting — ` +
                        `likely left over from an abrupt shutdown (host restart, container kill).`);
        }

        const sweptCount = sweepStaleTempFiles();
        if (sweptCount > 0) {
            logger.warn(`🧹 Pre-flight sweep removed ${sweptCount} stale temp file(s) — leftovers from a media ` +
                        `command whose cleanup never got to run (killed/crashed mid-flight).`);
        }

        const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
        const { version, source: versionSource } = await resolveWaVersion({
            fetchLatestWaWebVersion,
            fetchLatestBaileysVersion,
            log: (m) => logger.warn(m)
        });

        logger.info(`Booting ${config.botName} using WA v${version.join('.')} (from ${versionSource})...`);

        sock = makeWASocket({
            version,
            auth: state,
            printQRInTerminal: false,
            // errors only, one line each: decryption failures used to be invisible (level 'silent')
            logger: createBaileysLogger({
                log: (m) => logger.warn(m),
                level: process.env.BAILEYS_LOG_LEVEL || 'error',
                // a message Baileys throws on is never acknowledged, which ends in a dropped connection
                onError: createFailedMessageAcker({ getSock: () => sock, logger })
            }),
            browser: Browsers.ubuntu('Chrome'),
            keepAliveIntervalMs: 25000,
            // see utils/retryCache.js: without this, an undecryptable message can stay unacknowledged and the
            // server drops the connection 50 minutes later
            ...(phoneResendEnabled() ? {} : { msgRetryCounterCache: retryCounterCache })
        });

        diag.attachSocketTaps(sock, logger);
        // Must be attached before the first frames arrive: WhatsApp replays pending
        // <status> stanzas the moment the socket connects.
        attachStatusAck(sock, logger);

        saveCredsQueue = createSerialQueue();
        sock.ev.on('creds.update', () => {
            saveCredsQueue(async () => {
                try {
                    await saveCreds();
                } catch (err) {
                    logger.error('Failed to write session credentials:', err);
                }
            });
        });

        logger.info(`🔐 Login method: ${config.usePairingCode ? `pairing code (number ${config.phoneNumber ? '+' + config.phoneNumber : 'MISSING: set BOT_PHONE_NUMBER'})` : 'QR code (set USE_PAIRING_CODE=true to use a pairing code instead)'}${sock.authState.creds.registered ? ', already linked' : ''}`);
        if (config.usePairingCode && !sock.authState.creds.registered) {
            if (!config.phoneNumber) {
                logger.error('❌ USE_PAIRING_CODE is true, but BOT_PHONE_NUMBER is not set in config/.env!');
            } else {
                setTimeout(async () => {
                    try {
                        const pairingCode = await sock.requestPairingCode(config.phoneNumber);
                        const formattedCode = pairingCode?.match(/.{1,4}/g)?.join('-') || pairingCode;

                        console.log('\n=============================================');
                        logger.info(`🔑 PAIRING CODE FOR +${config.phoneNumber}:`);
                        console.log(`\x1b[1;\x1b[32m    > ${formattedCode} <    \x1b[0m`);
                        console.log('=============================================\n');
                    } catch (codeErr) {
                        logger.error('Failed to generate pairing code:', codeErr.message);
                    }
                }, 3000);
            }
        }

        sock.ev.on('connection.update', async (update) => {
            try {
                const { connection, lastDisconnect, qr } = update;

                if (qr && !config.usePairingCode) {
                    console.log('\n=============================================');
                    logger.info('📱 QR CODE GENERATED — scan it from WhatsApp > Linked Devices');
                    console.log('=============================================\n');
                    if (qrcodeTerminal) {
                        qrcodeTerminal.generate(qr, { small: true }, (ascii) => console.log(ascii));
                    } else {
                        logger.warn('qrcode-terminal is not installed — use the link below instead.');
                    }
                    const qrApiUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(qr)}`;
                    console.log(`\n🔗 Fallback link (opens the QR as an image):\n\x1b[36m${qrApiUrl}\x1b[0m\n`);
                    console.log('=============================================\n');
                }

                if (connection === 'close') {
                    const statusCode = lastDisconnect?.error?.output?.statusCode;
                    const errorReason = lastDisconnect?.error?.message || lastDisconnect?.error;
                    logger.warn(`Connection lost. Code: ${statusCode || 'Unknown'} | Reason: ${errorReason}`);
                    logger.warn(diag.describeClose(lastDisconnect));

                    const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

                    if (shouldReconnect) {
                        scheduleReconnect();
                    } else if (!sock?.authState?.creds?.registered) {
                        // A device that was never paired cannot be "logged out": this
                        // is a rejected handshake, not a real logout. Nothing to wipe.
                        logger.warn('Got a logged-out code on a device that was never paired — not a real logout, keeping files and retrying.');
                        scheduleReconnect();
                    } else {
                        logger.error('Permanent session termination (Logged Out). Backing up then clearing session — re-pair required.');
                        sessionManager.clearSession();
                        scheduleReconnect();
                    }
                }
                else if (connection === 'open') {
                    reconnector.resetAttempts();
                    diag.markOpen();
                    staleConnectionBeats = 0;
                    idleProbeFailures = 0;
                    badMacCount = 0;
                    badMacWindowStart = Date.now();

                    const botJid = sock.user ? sock.user.id.split(':')[0] : 'Unknown';
                    logger.info(`🟢 ${config.botName} WhatsApp bot connected successfully as +${botJid}`);

                    try {
                        const ownerNum = config.owners && config.owners[0] ? config.owners[0] : null;
                        if (ownerNum) {
                            const ownerJid = `${ownerNum}@s.whatsapp.net`;
                            const bootCaption = `✅ ${config.botName} is online and connected.`;
                            await sock.sendMessage(ownerJid, { text: bootCaption });
                        }
                    } catch (err) {
                        logger.warn('Failed to send boot notification:', err.message);
                    }
                }
            } catch (err) {
                logger.error('Error inside connection.update listener:', err);
            }
        });

        sock.ev.on('messages.upsert', (m) => {
            diag.recordUpsert(m.type, m.messages ? m.messages.length : 0);
            if (m.type === 'notify') {
                logger.info(`📩 Inbound payload received (${m.messages.length} msg)`);
                totalMessagesReceived += m.messages.length;
                messagesSinceLastHeartbeat += m.messages.length;
            }

            handleMessages(sock, m).catch(err => {
                logger.error('Unhandled error in handleMessages:', err);
            });
        });

        // Welcome / goodbye messages
        sock.ev.on('group-participants.update', (update) => {
            handleParticipantsUpdate(sock, update).catch(err => {
                logger.error('Unhandled error in handleParticipantsUpdate:', err);
            });
        });

        return sock;
    }
}

const reconnector = createReconnector({
    connect: connectOnce,
    logger,
    maxDelayMs: MAX_RECONNECT_DELAY
});
const scheduleReconnect = () => reconnector.schedule();
const connectWhatsApp = () => reconnector.run();

function getSocket() {
    return sock;
}

function restartBot() {
    logger.warn('🔄 Restart requested — exiting for launcher.js to respawn cleanly...');
    gracefulExit(0);
}

installGlobalErrorHandlers();

module.exports = {
    connectWhatsApp,
    getSocket,
    restartBot
};
