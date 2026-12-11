// utils/sessionHeal.js
//
// Narrow auto-heal for ONE specific libsignal failure:
//   "SessionError: Over 2000 messages into the future!"
//
// That error means our stored session for a contact is stuck far behind the
// sender's ratchet and can never catch up on its own, so every message from
// them fails forever. Dropping just that contact's session file lets it
// renegotiate on their next message. Nothing else is touched.
//
// Deliberately NOT handled here: "Bad MAC" / "Key used already or never
// filled". Those come from the LID-vs-phone-number identity bug in Baileys,
// where clearing sessions doesn't help.
//
// Safety rails: no restarts; at most one heal per contact per 30 minutes; at
// most 10 heals per hour overall; the noisy stack traces for this error are
// collapsed into one summary line per contact per minute.

const MATCH = /Over \d+ messages into the future/;
const OFFENDER = /at (?:async )?(\d+(?:_\d+)?\.\d+) \[as awaitable\]/;

const THRESHOLD = 3;                 // same contact, this many errors...
const WINDOW_MS = 2 * 60 * 1000;     // ...inside this window triggers a heal
const COOLDOWN_MS = 30 * 60 * 1000;  // per-contact gap between heals
const MAX_HEALS_PER_HOUR = 10;       // global brake
const LOG_EVERY_MS = 60 * 1000;

let installed = false;

function install(sessionManager) {
    if (installed) return;
    installed = true;

    const original = console.error;
    const seen = new Map();   // contact id -> { count, windowStart, lastLog, healedAt }
    const healTimes = [];

    console.error = (...args) => {
        let text;
        try {
            text = args.map(a => (a && a.stack) || (a && a.message) || String(a)).join(' ');
        } catch (e) {
            return original(...args);
        }

        if (!MATCH.test(text)) return original(...args);

        const m = OFFENDER.exec(text);
        if (!m) return original(...args); // can't tell who it is: print as usual

        const id = m[1];
        const now = Date.now();

        let e = seen.get(id);
        if (!e || now - e.windowStart > WINDOW_MS) {
            e = { count: 0, windowStart: now, lastLog: e ? e.lastLog : 0, healedAt: e ? e.healedAt : 0 };
            seen.set(id, e);
        }
        e.count++;

        if (seen.size > 200) {
            for (const [k, v] of seen) if (now - v.windowStart > 3600000) seen.delete(k);
        }
        while (healTimes.length && now - healTimes[0] > 3600000) healTimes.shift();

        const cooledDown = now - e.healedAt > COOLDOWN_MS;

        if (e.count >= THRESHOLD && cooledDown && healTimes.length < MAX_HEALS_PER_HOUR) {
            let removed = 0;
            try {
                removed = sessionManager.clearSessionForOffender(id);
            } catch (err) {
                removed = 0;
            }
            e.healedAt = now;
            e.count = 0;
            healTimes.push(now);
            original(
                `🩹 [HEAL] ${id}: repeated "Over N messages into the future" — removed ${removed} stale ` +
                `session file(s) for just this contact/device. No restart; they renegotiate on their next message.`
            );
            return;
        }

        if (now - e.lastLog > LOG_EVERY_MS) {
            e.lastLog = now;
            original(
                `ℹ️ [HEAL] ${id}: "Over N messages into the future" x${e.count} ` +
                `(stack suppressed, auto-heal ${cooledDown ? 'armed' : 'on cooldown'})`
            );
        }
    };
}

module.exports = { install };
