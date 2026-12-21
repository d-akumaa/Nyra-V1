const fs = require('fs');
const path = require('path');

// Persisted to disk so mute/antilink/warning state survives restarts —
// this was previously in-memory only (Maps), meaning every .restart or
// crash silently wiped every group's moderation settings.
const DB_FILE = path.join(__dirname, '..', 'groupData.json');

let data = {
    muted: {},     // { groupJid: [userJid, ...] }
    antilink: {},  // { groupJid: 'off' | 'delete' | 'warn' | 'kick' }
    warnings: {},  // { groupJid: { userJid: count } }
    autoDownload: {}, // { groupJid: true | false } — no-prefix link auto-download toggle
    xsAuto: {}, // { groupJid: true } — Twitter/X links in chat become stickers on their own (.x-s auto)
    nsfw: {}, // <-- Added for per-group NSFW toggle persistence
    modLog: {}, // { groupJid: [{ ts, action, by, target, reason }] } capped per group
    greetings: {}, // { groupJid: { welcome: {enabled, text}, goodbye: {enabled, text} } }
    clearanceOpen: {}, // { groupJid: { commandName: true } } — clearance-gated cmds opened to everyone in that group
    asleep: {},   // { groupJid: true } — bot is switched off in that group (.sleep / .arise)
    slumber: false, // true = bot is switched off in EVERY group (.slumber / .awaken)
    home: { link: '', name: '' }, // the bot's own group (.sethome)
    domain: false  // true = plain users can't use the bot in DMs, they are sent to the home group (.domain on/off)
};

if (fs.existsSync(DB_FILE)) {
    try {
        data = { ...data, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf-8')) };
    } catch (e) {
        console.error('Failed to parse groupData.json, starting fresh:', e.message);
    }
}

function saveData() {
    try {
        fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
    } catch (e) {
        console.error('Failed to save groupData.json:', e.message);
    }
}

const WARN_LIMIT = 3;
const MOD_LOG_CAP = 200;

module.exports = {
    WARN_LIMIT,
    muteUser: (groupJid, userJid) => {
        if (!data.muted[groupJid]) data.muted[groupJid] = [];
        if (!data.muted[groupJid].includes(userJid)) {
            data.muted[groupJid].push(userJid);
            saveData();
        }
    },
    unmuteUser: (groupJid, userJid) => {
        if (data.muted[groupJid]) {
            data.muted[groupJid] = data.muted[groupJid].filter(u => u !== userJid);
            saveData();
        }
    },
    isMuted: (groupJid, userJid) => {
        return !!(data.muted[groupJid] && data.muted[groupJid].includes(userJid));
    },
    setAntilink: (groupJid, mode) => {
        data.antilink[groupJid] = mode;
        saveData();
    },
    getAntilink: (groupJid) => {
        return data.antilink[groupJid] || 'off';
    },
    // Warning system helpers
    addWarning: (groupJid, userJid) => {
        if (!data.warnings[groupJid]) data.warnings[groupJid] = {};
        const current = (data.warnings[groupJid][userJid] || 0) + 1;
        data.warnings[groupJid][userJid] = current;
        saveData();
        return current;
    },
    resetWarnings: (groupJid, userJid) => {
        if (data.warnings[groupJid] && data.warnings[groupJid][userJid] !== undefined) {
            delete data.warnings[groupJid][userJid];
            saveData();
        }
    },
    // No-prefix link auto-download toggle (per group). Off by default —
    // a group only gets this behavior once an admin/owner explicitly
    // opts in via `.dl on`.
    setAutoDownload: (groupJid, enabled) => {
        data.autoDownload[groupJid] = !!enabled;
        saveData();
    },
    getAutoDownload: (groupJid) => {
        return !!data.autoDownload[groupJid];
    },
    setXsAuto: (groupJid, enabled) => {
        data.xsAuto[groupJid] = !!enabled;
        saveData();
    },
    getXsAuto: (groupJid) => !!(data.xsAuto && data.xsAuto[groupJid]),
    setNsfw: (groupJid, enabled) => {
        data.nsfw[groupJid] = !!enabled;
        saveData();
    },
    getNsfw: (groupJid) => {
        return !!data.nsfw[groupJid];
    },
    // Warning readers
    getWarnings: (groupJid, userJid) => {
        return (data.warnings[groupJid] && data.warnings[groupJid][userJid]) || 0;
    },
    getAllWarnings: (groupJid) => {
        return Object.entries(data.warnings[groupJid] || {})
            .filter(([, count]) => count > 0)
            .map(([jid, count]) => ({ jid, count }))
            .sort((a, b) => b.count - a.count);
    },
    // Mod log: append-only record of moderation actions, newest last.
    // entry: { action, by, target, reason } — `ts` is added here.
    logAction: (groupJid, entry) => {
        if (!data.modLog) data.modLog = {};
        if (!data.modLog[groupJid]) data.modLog[groupJid] = [];
        data.modLog[groupJid].push({ ts: Date.now(), ...entry });
        if (data.modLog[groupJid].length > MOD_LOG_CAP) {
            data.modLog[groupJid] = data.modLog[groupJid].slice(-MOD_LOG_CAP);
        }
        saveData();
    },
    // Welcome / goodbye settings. kind: 'welcome' | 'goodbye'.
    // text === null means "use the built-in default template".
    getGreeting: (groupJid, kind) => {
        const g = data.greetings?.[groupJid]?.[kind];
        return { enabled: Boolean(g?.enabled), text: g?.text ?? null };
    },
    isClearanceOpen: (groupJid, cmdName) => !!data.clearanceOpen?.[groupJid]?.[cmdName],
    setClearanceOpen: (groupJid, cmdName, open) => {
        if (!data.clearanceOpen) data.clearanceOpen = {};
        if (!data.clearanceOpen[groupJid]) data.clearanceOpen[groupJid] = {};
        if (open) data.clearanceOpen[groupJid][cmdName] = true;
        else delete data.clearanceOpen[groupJid][cmdName];
        saveData();
    },
    setGreeting: (groupJid, kind, patch) => {
        if (!data.greetings) data.greetings = {};
        if (!data.greetings[groupJid]) data.greetings[groupJid] = {};
        const cur = data.greetings[groupJid][kind] || { enabled: false, text: null };
        data.greetings[groupJid][kind] = { ...cur, ...patch };
        saveData();
    },
    // Sleep switches. Asleep = the bot ignores everyone except staff in that group.
    isAsleep: (groupJid) => !!data.asleep?.[groupJid],
    setAsleep: (groupJid, asleep) => {
        if (!data.asleep) data.asleep = {};
        if (asleep) data.asleep[groupJid] = true;
        else delete data.asleep[groupJid];
        saveData();
    },
    countAsleep: () => Object.keys(data.asleep || {}).length,
    isGlobalSlumber: () => !!data.slumber,
    setGlobalSlumber: (on) => {
        data.slumber = !!on;
        saveData();
    },
    getHome: () => ({ link: data.home?.link || '', name: data.home?.name || '' }),
    setHome: (link, name = '') => {
        data.home = { link: String(link || '').trim(), name: String(name || '').trim() };
        saveData();
    },
    isDomainOn: () => !!data.domain,
    setDomain: (on) => {
        data.domain = !!on;
        saveData();
    },
    getLog: (groupJid) => {
        return (data.modLog && data.modLog[groupJid]) || [];
    }
};
