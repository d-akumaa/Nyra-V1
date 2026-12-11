// utils/mirrorHealth.js
//
// A tiny circuit breaker for the third-party download mirrors .play and .ytdl try.
// Those services die for weeks (the log showed four of six answering 404/401/timeouts),
// and every dead one cost a 12-15 second wait on every request. After a failure a mirror
// is skipped for a while; the wait grows if it keeps failing and resets on one success.
//
// A single failure only costs 10 minutes, because one mirror can also fail for one odd
// video while being healthy: 10m, 30m, 90m, then 4h at most.

const STEPS_MS = [10, 30, 90, 240].map((m) => m * 60 * 1000);

const state = new Map(); // key -> { fails, until, reason }

function keyOf(url) {
    try { return new URL(url).host; } catch (e) { return String(url).split('/')[2] || String(url); }
}

function isDown(key, now = Date.now()) {
    const s = state.get(key);
    return !!(s && s.until > now);
}

// Records a failure; returns how long the mirror will be skipped (ms).
function fail(key, reason = '', now = Date.now()) {
    const prev = state.get(key);
    const fails = (prev ? prev.fails : 0) + 1;
    const ms = STEPS_MS[Math.min(fails, STEPS_MS.length) - 1];
    state.set(key, { fails, until: now + ms, reason });
    return ms;
}

function ok(key) {
    state.delete(key);
}

function describeSkipped(keys) {
    return [...new Set(keys)].join(', ');
}

function _reset() { state.clear(); }

module.exports = { keyOf, isDown, fail, ok, describeSkipped, STEPS_MS, _reset };
