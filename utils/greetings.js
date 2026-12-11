const groupStore = require('../services/groupStore');
const { bestMention, resolvePhoneJid } = require('./jidResolver');

// Placeholders an admin can use in a custom welcome / goodbye text:
//   @name   mentions the member (WhatsApp shows their profile name)
//   @group  group name        @desc   group description
//   @count  member count      @pp     send the member's profile picture
//                                     (text becomes the picture's caption)
const DEFAULTS = {
    welcome: '@pp\n👋 Welcome @name to *@group*!\n\n@desc\n\n👥 Member #@count',
    goodbye: '@pp\n👋 @name has left *@group*. Goodbye!'
};

const DESC_MAX = 700;
const TEXT_MAX = 1000;

// "@name" etc. — but not inside words/emails (a@name.com stays untouched).
const PLACEHOLDER_RE = /(?<![\w@])@(name|group|desc|pp|count)(?!\w)/gi;

/** Fills a template. Returns the text and whether @pp was requested. */
function render(template, ctx) {
    let hasPp = false;

    let text = template.replace(PLACEHOLDER_RE, (_, key) => {
        switch (key.toLowerCase()) {
            case 'name': return ctx.tag;
            case 'group': return ctx.subject;
            case 'desc': return ctx.desc;
            case 'count': return String(ctx.count);
            case 'pp': hasPp = true; return '';
            default: return '';
        }
    });

    // Tidy gaps left by empty placeholders (no description, @pp removed, ...).
    text = text
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    return { text, hasPp };
}

async function getGroupContext(sock, groupJid) {
    let meta = null;
    try { meta = await sock.groupMetadata(groupJid); } catch { /* fall back to defaults */ }

    let desc = (meta?.desc || '').trim();
    if (desc.length > DESC_MAX) desc = desc.slice(0, DESC_MAX).trimEnd() + '…';

    return {
        subject: meta?.subject || 'this group',
        desc,
        count: meta?.participants?.length || 0
    };
}

// Member's profile picture; falls back to the group's picture, then nothing.
async function getPictureUrl(sock, groupJid, jid) {
    const tries = [jid];
    try {
        const phone = await resolvePhoneJid(sock, jid, { groupJid });
        if (phone && phone !== jid) tries.push(phone);
    } catch { /* ignore */ }

    for (const j of tries) {
        try {
            const url = await sock.profilePictureUrl(j, 'image');
            if (url) return url;
        } catch { /* private / none — try next */ }
    }
    try {
        return (await sock.profilePictureUrl(groupJid, 'image')) || null;
    } catch {
        return null;
    }
}

/**
 * Sends a welcome / goodbye message for one member.
 * @param {string} kind        'welcome' | 'goodbye'
 * @param {string} memberJid   the member as the group addresses them
 * @param {string} [template]  override (used for previews)
 */
async function sendGreeting(sock, kind, groupJid, memberJid, template) {
    const cfg = groupStore.getGreeting(groupJid, kind);
    const tpl = template ?? cfg.text ?? DEFAULTS[kind];

    const member = bestMention(memberJid);
    const group = await getGroupContext(sock, groupJid);
    const { text, hasPp } = render(tpl, { ...group, tag: member.tag });
    const mentions = [member.jid];

    if (hasPp) {
        const url = await getPictureUrl(sock, groupJid, memberJid);
        if (url) {
            return sock.sendMessage(groupJid, { image: { url }, caption: text, mentions });
        }
    }
    return sock.sendMessage(groupJid, { text: text || member.tag, mentions });
}

module.exports = { DEFAULTS, TEXT_MAX, render, sendGreeting };
