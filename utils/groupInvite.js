// utils/groupInvite.js
// Helpers for .join / .leave: finding the invite code in a message, turning WhatsApp's
// join errors into something readable, and the bot's goodbye lines.

const LINK_RE = /(?:https?:\/\/)?chat\.whatsapp\.com\/([A-Za-z0-9]{10,32})/i;

// First invite code found in `text`, or null.
function parseInviteCode(text) {
    const m = LINK_RE.exec(String(text || ''));
    return m ? m[1] : null;
}

// groupAcceptInvite / groupGetInviteInfo failures: Boom errors whose message is the
// WhatsApp error tag ("conflict", "gone", "not-authorized"...) and/or whose status is the code.
function describeJoinError(err) {
    const msg = String((err && err.message) || err || '').toLowerCase();
    const code = Number(err?.output?.statusCode || err?.data || err?.statusCode || 0);

    if (msg.includes('conflict') || code === 409) return { kind: 'already', text: "I'm already in that group, baka." };
    if (msg.includes('gone') || msg.includes('revoked') || code === 410) return { kind: 'revoked', text: 'That link was revoked or has expired.' };
    if (msg.includes('not-authorized') || msg.includes('not authorized') || code === 401) return { kind: 'removed', text: "I can't join that one: I was removed from it before, so an admin has to add me back." };
    if (msg.includes('forbidden') || code === 403) return { kind: 'forbidden', text: "WhatsApp won't let me join that group." };
    if (msg.includes('bad-request') || msg.includes('not-acceptable') || code === 400 || code === 406) return { kind: 'invalid', text: "That doesn't look like a working group link." };
    if (msg.includes('resource-limit') || msg.includes('too many') || code === 419) return { kind: 'full', text: "That group is full." };
    if (msg.includes('timed out') || msg.includes('timeout') || code === 408) return { kind: 'timeout', text: 'WhatsApp took too long to answer. Try again in a moment.' };
    // Groups that need admin approval answer with nothing Baileys can read a group id from
    if (msg.includes("reading 'attrs'") || msg.includes('cannot read properties of undefined') || msg.includes('cannot read properties of null')) {
        return { kind: 'approval', text: 'That group may need an admin to approve me. If I sent a join request, it is waiting for them.' };
    }
    return { kind: 'unknown', text: `WhatsApp said no (${String((err && err.message) || err || 'unknown error').slice(0, 80)}).` };
}

// In-character goodbyes (the bot is tsundere). {group} is the group name.
const GOODBYES = [
    "(￢_￢) Fine, I've been told to go, so I'm going. Not like I'll miss {group} or anything... baka.",
    "(╥﹏╥) Eh?! I'm being sent away from {group}? ...Whatever. Don't cause trouble without me, okay?",
    "(｀・ω・´) My work in {group} is done. Don't get used to me being around, and behave yourselves!",
    "(´･ω･`) Time for me to go. It was... okay, in {group}. Just okay. Don't read into it, baka.",
    "(¬‿¬) Leaving {group} now. Try not to fall apart without me. Sayonara~"
];

function pickGoodbye(group, random = Math.random) {
    const name = String(group || '').trim() || 'this group';
    const text = GOODBYES[Math.min(GOODBYES.length - 1, Math.floor(random() * GOODBYES.length))];
    return text.replace(/\{group\}/g, name);
}

module.exports = { LINK_RE, parseInviteCode, describeJoinError, pickGoodbye, GOODBYES };
