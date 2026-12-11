const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');
const { resolveTarget, checkTarget, REFUSALS } = require('../../utils/modGuards');
const groupStore = require('../../services/groupStore');
const { bestMention, participantMatches } = require('../../utils/jidResolver');

const TZ = 'Africa/Lagos';
const num = jid => String(jid || '').split('@')[0].split(':')[0];

function when(ts) {
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
    }).format(new Date(ts));
}

// "by" is a JID for staff actions, or a plain label like "antilink" for automatic ones.
const who = by => (String(by).includes('@') ? `@${num(by)}` : by);

async function doWarn({ sock, msg, args }) {
    const adminState = await checkAdminStatus(sock, msg, { allowStaff: true });
    if (!adminState) return;

    const t = resolveTarget(msg, args);
    if (!t) return await msg.reply(line('(￢_￢) Mention a user or reply to their message.\nUsage: `.warn @user [reason]`'));

    const check = checkTarget({
        sock, participants: adminState.participants, jids: [t.jid, t.raw], includeStaff: true
    });
    if (!check.ok) return await msg.reply(REFUSALS[check.reason]);

    const reason = t.rest.join(' ').trim() || null;
    const groupId = check.participant.id;
    const m = bestMention(groupId, t.raw, t.jid);
    const count = groupStore.addWarning(msg.from, t.jid);
    const limit = groupStore.WARN_LIMIT;

    groupStore.logAction(msg.from, { action: 'warn', by: msg.sender, target: t.jid, reason, count });

    if (count < limit) {
        return await msg.reply(
            `⚠️ ${m.tag} has been warned (${count}/${limit}).` +
            (reason ? `\n📝 Reason: ${reason}` : ''),
            { mentions: [m.jid] }
        );
    }

    // Limit reached: reset and remove.
    groupStore.resetWarnings(msg.from, t.jid);
    try {
        await sock.groupParticipantsUpdate(msg.from, [groupId], 'remove');
        groupStore.logAction(msg.from, {
            action: 'remove', by: 'warn-limit', target: t.jid, reason: `reached ${limit}/${limit} warnings`
        });
        await msg.reply(
            `🚫 ${m.tag} reached *${limit}/${limit}* warnings and was removed.` +
            (reason ? `\n📝 Last reason: ${reason}` : ''),
            { mentions: [m.jid] }
        );
    } catch {
        await msg.reply(
            line(`⚠️ ${m.tag} reached *${limit}/${limit}* warnings but I couldn't remove them.`),
            { mentions: [m.jid] }
        );
    }
}

async function doWarnings({ sock, msg, args }) {
    const adminState = await checkAdminStatus(sock, msg, { allowStaff: true, requireBotAdmin: false });
    if (!adminState) return;
    const limit = groupStore.WARN_LIMIT;

    const t = resolveTarget(msg, args);
    if (!t) {
        const all = groupStore.getAllWarnings(msg.from);
        if (!all.length) return await msg.reply(line('✅ Nobody has warnings in this group.'));
        // Stored keys are resolved phone JIDs; mention each person the way the
        // group addresses them so WhatsApp shows their profile name.
        const entries = all.map(w => {
            const p = adminState.participants.find(x => participantMatches(x, w.jid));
            return { ...w, m: bestMention(p?.id, w.jid) };
        });
        const lines = entries.map((w, i) => `${i + 1}. ${w.m.tag} — ${w.count}/${limit}`);
        return await msg.reply(line(`⚠️ *Warnings* (${entries.length})\n\n${lines.join('\n')}`), {
            mentions: entries.map(w => w.m.jid)
        });
    }

    const count = groupStore.getWarnings(msg.from, t.jid);
    const recent = groupStore.getLog(msg.from)
        .filter(e => e.action === 'warn' && e.target === t.jid)
        .slice(-5)
        .reverse()
        .map(e => `• ${when(e.ts)} — ${e.reason || 'no reason'} (by ${who(e.by)})`);

    const m = bestMention(t.raw, t.jid);
    await msg.reply(
        `⚠️ ${m.tag}: *${count}/${limit}* warnings` +
        (recent.length ? `\n\n${recent.join('\n')}` : ''),
        { mentions: [m.jid] }
    );
}

async function doResetWarn({ sock, msg, args }) {
    const adminState = await checkAdminStatus(sock, msg, { allowStaff: true, requireBotAdmin: false });
    if (!adminState) return;

    const t = resolveTarget(msg, args);
    if (!t) return await msg.reply(line('(￢_￢) Mention a user or reply to their message.\nUsage: `.resetwarn @user`'));

    const had = groupStore.getWarnings(msg.from, t.jid);
    groupStore.resetWarnings(msg.from, t.jid);
    groupStore.logAction(msg.from, {
        action: 'resetwarn', by: msg.sender, target: t.jid, reason: null, count: had
    });
    const m = bestMention(t.raw, t.jid);
    await msg.reply(line(`✅ Warnings cleared for ${m.tag} (was ${had}).`), { mentions: [m.jid] });
}

async function doModLog({ sock, msg, args }) {
    const adminState = await checkAdminStatus(sock, msg, { allowStaff: true, requireBotAdmin: false });
    if (!adminState) return;

    const n = Math.min(Math.max(parseInt(args[0], 10) || 10, 1), 30);
    const entries = groupStore.getLog(msg.from).slice(-n).reverse();
    if (!entries.length) return await msg.reply(line('📜 Mod log is empty for this group.'));

    const lines = entries.map(e =>
        `• ${when(e.ts)} *${e.action}* @${num(e.target)} ← ${who(e.by)}` + (e.reason ? ` — ${e.reason}` : '')
    );
    await msg.reply(line(`📜 *Mod log* (last ${entries.length})\n\n${lines.join('\n')}`));
}

module.exports = {
    name: 'warn',
    aliases: ['warnings', 'resetwarn', 'modlog'],
    category: 'group',
    description: 'Warn system: .warn @user [reason], .warnings [@user], .resetwarn @user, .modlog [n]. Group admins and bot mods.',
    groupOnly: true,
    enabled: true,

    exec: async (ctx) => {
        switch (ctx.commandName) {
            case 'warnings': return doWarnings(ctx);
            case 'resetwarn': return doResetWarn(ctx);
            case 'modlog': return doModLog(ctx);
            default: return doWarn(ctx);
        }
    }
};
