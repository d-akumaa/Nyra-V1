// utils/autoDelete.js
//
// "Delete for everyone" on a message the bot sent, after a delay. Used by .sp so sticker
// packs do not stay in the chat for people to grab.
//
// Settings (optional, .env):
//   SP_AUTO_DELETE_SECONDS=120   how long a pack stays (default 120 = 2 minutes)
//   SP_AUTO_DELETE_SECONDS=0     never delete (also: off / false / no)
//
// Timers live in memory: if the bot restarts inside the window, that message is not
// deleted. Deleting is best-effort and never throws.

const DEFAULT_SECONDS = 120;

function delaySecondsFromEnv(env = process.env) {
    const raw = env.SP_AUTO_DELETE_SECONDS;
    if (raw === undefined || String(raw).trim() === '') return DEFAULT_SECONDS;
    const v = String(raw).trim().toLowerCase();
    if (['off', 'false', 'no', 'never'].includes(v)) return 0;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_SECONDS;
}

function humanDelay(seconds) {
    if (seconds % 60 === 0) {
        const m = seconds / 60;
        return `${m} minute${m === 1 ? '' : 's'}`;
    }
    return `${seconds} seconds`;
}

// Schedules the delete. Returns true when a timer was set, false when disabled or when
// there is no key to delete.
function scheduleDelete({ sock, chat, key, seconds = delaySecondsFromEnv(), setTimer = setTimeout, log = console }) {
    if (!seconds || seconds <= 0 || !key || !key.id) return false;
    const timer = setTimer(async () => {
        try {
            await sock.sendMessage(chat, { delete: { ...key, remoteJid: key.remoteJid || chat, fromMe: true } });
        } catch (e) {
            log.warn && log.warn(`[autoDelete] could not delete ${key.id}: ${e && e.message}`);
        }
    }, seconds * 1000);
    if (timer && typeof timer.unref === 'function') timer.unref(); // never keep the process alive
    return true;
}

module.exports = { scheduleDelete, delaySecondsFromEnv, humanDelay, DEFAULT_SECONDS };
