'use strict';
const ui = require('../../utils/ui');
const { parseInviteCode, describeJoinError } = require('../../utils/groupInvite');

// Text of the message being replied to, so ".join" works on a replied-to link too.
function quotedText(msg) {
    const q = msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage || msg?.quoted?.message || msg?.quoted;
    return q?.conversation || q?.extendedTextMessage?.text || q?.text || q?.body || '';
}

async function run({ sock, msg, args, PREFIX, prefix }) {
    const p = PREFIX || prefix || '.';
    const code = parseInviteCode((args || []).join(' ')) || parseInviteCode(quotedText(msg));

    if (!code) {
        return msg.reply(ui.card({
            title: 'Join a group', mood: 'warn',
            lines: ['(￢_￢) Give me a group link, baka.'],
            hint: `${p}join https://chat.whatsapp.com/...`
        }));
    }

    // Look the group up first: gives a clear answer for dead links and a name to show.
    let info = null;
    try {
        info = await sock.groupGetInviteInfo(code);
    } catch (e) {
        const d = describeJoinError(e);
        if (d.kind === 'revoked' || d.kind === 'invalid') {
            return msg.reply(ui.card({ title: 'Join failed', mood: 'error', lines: [`(╥﹏╥) ${d.text}`] }));
        }
        // anything else: still try to join below
    }

    if (msg?.key?.id) await sock.sendMessage(msg.from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    try {
        const jid = await sock.groupAcceptInvite(code);
        if (msg?.key?.id) await sock.sendMessage(msg.from, { react: { text: '✅', key: msg.key } }).catch(() => {});
        const rows = [['Group', info?.subject || 'joined']];
        if (info?.size) rows.push(['Members', String(info.size)]);
        if (jid) rows.push(['ID', String(jid)]);
        return msg.reply(ui.card({ title: 'Joined', mood: 'ok', lines: ["(｀・ω・´) I'm in. Don't make me regret it."], rows }));
    } catch (e) {
        const d = describeJoinError(e);
        console.error('[join] failed:', e && e.message);
        if (msg?.key?.id) await sock.sendMessage(msg.from, { react: { text: d.kind === 'approval' ? '🕓' : '❌', key: msg.key } }).catch(() => {});
        return msg.reply(ui.card({
            title: d.kind === 'approval' ? 'Waiting' : 'Join failed',
            mood: d.kind === 'approval' ? 'warn' : 'error',
            lines: [`(╥﹏╥) ${d.text}`],
            rows: info?.subject ? [['Group', info.subject]] : []
        }));
    }
}

module.exports = {
    name: 'join',
    aliases: [],
    category: 'owner',
    description: 'Makes the bot join a group from its invite link. Staff only.',
    permission: 'MOD',
    enabled: true,

    exec: async (ctx) => run(ctx),
    execute: async (ctx) => run(ctx)
};
