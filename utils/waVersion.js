/**
 * Picks the WhatsApp Web version the socket announces when it connects.
 *
 * A stale number here can make WhatsApp refuse the handshake outright
 * (the "Connection Failure" code 405 loop), before any QR or pairing code.
 * Order of preference:
 *   1. WA_VERSION from .env (e.g. 2.3000.1043857760): a manual pin, so a bad
 *      number can be worked around from the panel without a code change.
 *   2. The live version read straight from WhatsApp Web.
 *   3. Baileys' own list (what the bot used before), if the live lookup fails.
 *
 * Baileys' functions are passed in so this can be tested without the library.
 */
async function resolveWaVersion({ fetchLatestWaWebVersion, fetchLatestBaileysVersion, env = process.env, log = () => {} }) {
    const pin = String(env.WA_VERSION || '').trim();
    if (pin) {
        const parts = pin.split(/[.,\s]+/).map(Number);
        if (parts.length === 3 && parts.every(n => Number.isInteger(n) && n >= 0)) {
            return { version: parts, source: 'WA_VERSION in .env' };
        }
        log(`WA_VERSION="${pin}" is not three numbers (like 2.3000.1043857760) — ignoring it.`);
    }

    if (typeof fetchLatestWaWebVersion === 'function') {
        try {
            const res = await fetchLatestWaWebVersion({});
            if (res && res.isLatest && Array.isArray(res.version) && res.version.length === 3) {
                return { version: res.version, source: 'WhatsApp Web' };
            }
            log('Could not read the live version from WhatsApp Web — falling back to the Baileys list.');
        } catch (err) {
            log(`Live WhatsApp Web version lookup failed (${err.message}) — falling back to the Baileys list.`);
        }
    }

    const { version } = await fetchLatestBaileysVersion();
    return { version, source: 'Baileys list' };
}

module.exports = { resolveWaVersion };
