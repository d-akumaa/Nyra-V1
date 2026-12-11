/**
 * Bot State Management Service
 * Controls execution modes and global behavior toggles across the application.
 */

let currentMode = process.env.INITIAL_MODE || 'private'; // 'private' or 'public'
const groupStore = require('./groupStore'); // global slumber is saved there so it survives restarts

// DM gate: whether the bot responds in direct messages at all. Owner and
// bot staff (MOD/SUPER_MOD) always get through regardless of this — see
// handlers/message.js's DM GATE step for the enforcement + role check.
let isDmEnabled = true;
let dmClosedReason = '';
// Tracks who's already been sent dmClosedReason since it (or the on/off
// state) last changed, so a plain user spamming the bot in DM gets the
// notice once, not on every message.
const dmNotifiedJids = new Set();
const domainCounts = new Map(); // senderJid -> DMs seen while the domain is on

module.exports = {
    /**
     * Gets current bot access mode
     * @returns {'private' | 'public'}
     */
    getMode: () => currentMode,

    /**
     * Sets the bot access mode
     * @param {'private' | 'public'} mode 
     * @returns {boolean}
     */
    setMode: (mode) => {
        if (['private', 'public'].includes(mode)) {
            currentMode = mode;
            return true;
        }
        return false;
    },

    /**
     * Gets global slumber (maintenance/nap) state
     * @returns {boolean}
     */
    getSlumber: () => groupStore.isGlobalSlumber(),

    /**
     * Sets global slumber state
     * @param {boolean} active 
     */
    setSlumber: (active) => {
        groupStore.setGlobalSlumber(!!active);
    },

    /**
     * Whether the bot responds to DMs from plain (non-staff) users.
     * @returns {boolean}
     */
    getDmEnabled: () => isDmEnabled,

    /**
     * @param {boolean} enabled
     */
    setDmEnabled: (enabled) => {
        isDmEnabled = !!enabled;
        dmNotifiedJids.clear();
    },

    /**
     * The message sent once to a plain user who DMs the bot while DMs are off.
     * @returns {string}
     */
    getDmReason: () => dmClosedReason,

    /**
     * @param {string} reason
     */
    setDmReason: (reason) => {
        dmClosedReason = (reason || '').trim();
        dmNotifiedJids.clear();
    },

    /**
     * Domain notice throttle: counts a plain user's DMs while the domain is on and returns
     * true on their 1st, 6th, 11th... message so the "go to my home" reply is not spam.
     */
    domainShouldNotify: (jid, every = 5) => {
        const n = (domainCounts.get(jid) || 0) + 1;
        domainCounts.set(jid, n);
        if (domainCounts.size > 5000) domainCounts.delete(domainCounts.keys().next().value); // bound memory
        return n % every === 1;
    },
    resetDomainCounts: () => domainCounts.clear(),

    hasDmBeenNotified: (jid) => dmNotifiedJids.has(jid),
    markDmNotified: (jid) => { dmNotifiedJids.add(jid); }
};
