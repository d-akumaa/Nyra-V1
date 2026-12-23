'use strict';
// Retry counter handed to Baileys as `msgRetryCounterCache`.
//
// When a message cannot be decrypted, Baileys' sendRetryRequest counts the attempt and, on the FIRST
// attempt only (count 0 -> 1), first asks the phone to resend the message (a "peer data operation").
// On this account that request fails with `bad-request` while fetching key bundles for our own devices,
// the error escapes before the normal retry receipt is sent, and the message stays unacknowledged:
// the server redelivers it on every reconnect and kills the connection ~50 minutes after each connect
// (`Stream Errored (ack)`). The counter also lives inside each socket, so every reconnect started over
// at attempt 1 and hit the same failure again.
//
// This cache never reports a count below 1. Baileys then counts 2 on the first attempt, skips the phone
// request, and sends the ordinary retry receipt straight away. One instance is shared by every socket,
// so counts also survive reconnects. Entries expire after an hour, like Baileys' own cache.
//
// Switch back to Baileys' own behaviour with BAILEYS_PHONE_RESEND=1 in .env.

const TTL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 5000;

function createRetryCounterCache({ floor = 1, ttlMs = TTL_MS, now = () => Date.now() } = {}) {
    const map = new Map();                      // key -> { v, exp }

    const read = key => {
        const e = map.get(key);
        if (!e) return undefined;
        if (e.exp <= now()) { map.delete(key); return undefined; }
        return e.v;
    };

    return {
        get(key) {
            const v = read(key);
            return Math.max(floor, Number(v) || 0);
        },
        set(key, value) {
            map.delete(key);
            map.set(key, { v: value, exp: now() + ttlMs });
            while (map.size > MAX_ENTRIES) map.delete(map.keys().next().value);
        },
        del(key) { map.delete(key); },
        flushAll() { map.clear(); },
        size: () => map.size
    };
}

const phoneResendEnabled = (env = process.env) => String(env.BAILEYS_PHONE_RESEND || '').trim() === '1';

module.exports = { createRetryCounterCache, phoneResendEnabled };
