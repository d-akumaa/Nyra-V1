'use strict';
/**
 * Chatbot state, saved to data/chatbot_state.json (debounced).
 *
 *   off:   { [chatJid]: true }       `.chatbot off`: Nyra stays silent in that chat (names and replies included)
 *   quiet: { [chatJid]: untilMs }    `.chatbot quiet <minutes>`: silent for a while, ends by itself (or `quiet off`)
 *   msgs:  { "<chatJid>|<messageId>": personaId }   which messages Nyra sent, so replies to them reach her and her own
 *                                                    messages echoing back as "fromMe" are ignored
 */
const fs = require('fs');
const path = require('path');

const DEFAULT = 'nyra';
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && v !== undefined && v !== '' ? n : d; };
const FILE = process.env.CHATBOT_STATE_FILE || path.join(__dirname, '..', '..', 'data', 'chatbot_state.json');
const MAX_MSGS = 4000;
const MAX_QUIET_MIN = Math.max(1, num(process.env.CHATBOT_QUIET_MAX_MIN, 24 * 60));   // longest quiet period

let now = () => Date.now();
let off = {};
let quiet = {};
const msgs = new Map();

function load() {
    off = {}; quiet = {}; msgs.clear();
    try {
        const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
        for (const [g, v] of Object.entries(j.groups || {})) if (v && v.off === true) off[g] = true;       // older files: { groups: { jid: { off: true } } }
        for (const [g, v] of Object.entries(j.off || {})) if (v === true) off[g] = true;
        for (const [g, until] of Object.entries(j.quiet || {})) if (Number(until) > now()) quiet[g] = Number(until);
        for (const [k, id] of Object.entries(j.msgs || {})) if (typeof id === 'string') msgs.set(k, id);
    } catch { /* first run: nothing saved yet */ }
}

function writeNow() {
    try {
        const t = now();
        for (const [g, until] of Object.entries(quiet)) if (until <= t) delete quiet[g];
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        fs.writeFileSync(FILE + '.tmp', JSON.stringify({ off, quiet, msgs: Object.fromEntries(msgs) }));
        fs.renameSync(FILE + '.tmp', FILE);
    } catch (e) { console.error('[chatbot] state save failed:', e?.message || e); }
}
let timer = null;
function save() {
    if (timer) return;
    timer = setTimeout(() => { timer = null; writeNow(); }, 3000);
    if (timer.unref) timer.unref();
}

const isOff = chat => !!off[chat];

/** `.chatbot off` / `.chatbot on` (turning it on also ends any quiet period). */
function setOff(chat, value) {
    if (value) off[chat] = true;
    else { delete off[chat]; delete quiet[chat]; }
    save();
}

/** Ms of quiet left in this chat (0 = not quiet). Expired periods are dropped here. */
function quietLeftMs(chat) {
    const until = quiet[chat];
    if (!until) return 0;
    const left = until - now();
    if (left <= 0) { delete quiet[chat]; save(); return 0; }
    return left;
}
const isQuiet = chat => quietLeftMs(chat) > 0;
/** Silent for `minutes` (1..MAX_QUIET_MIN). Returns the end time, or null when out of range. */
function setQuiet(chat, minutes) {
    const m = Math.round(Number(minutes));
    if (!Number.isFinite(m) || m < 1 || m > MAX_QUIET_MIN) return null;
    quiet[chat] = now() + m * 60000;
    save();
    return quiet[chat];
}
/** End quiet mode early. Returns true when the chat was quiet. */
function clearQuiet(chat) {
    const was = isQuiet(chat);
    delete quiet[chat];
    save();
    return was;
}

function rememberMessage(chat, messageId, personaId = DEFAULT) {
    if (!chat || !messageId) return;
    msgs.set(`${chat}|${messageId}`, personaId);
    while (msgs.size > MAX_MSGS) msgs.delete(msgs.keys().next().value);
    save();
}
const personaOfMessage = (chat, messageId) => msgs.get(`${chat}|${messageId}`) || null;

load();

module.exports = {
    DEFAULT, isOff, setOff, MAX_QUIET_MIN, quietLeftMs, isQuiet, setQuiet, clearQuiet,
    rememberMessage, personaOfMessage,
    _test: { setClock: fn => { now = fn || (() => Date.now()); }, reset: () => { off = {}; quiet = {}; msgs.clear(); }, flush: writeNow, reload: load }
};
