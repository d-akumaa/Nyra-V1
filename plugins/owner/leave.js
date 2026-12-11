'use strict';
const ui = require('../../utils/ui');
const { pickGoodbye } = require('../../utils/groupInvite');

const GOODBYE_PAUSE_MS = 2000; // let the goodbye be delivered before the group closes behind us

async function run({ sock, msg, remoteJid }) {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat || !chat.endsWith('@g.us')) {
        return msg.reply(ui.card({ title: 'Leave', mood: 'warn', lines: ['(￢_￢) Say it in the group I should leave, baka.'] }));
    }

    let subject = '';
    try { subject = (await sock.groupMetadata(chat))?.subject || ''; } catch (e) { /* the goodbye works without a name */ }

    try {
        await sock.sendMessage(chat, { text: ui.line(pickGoodbye(subject), { mood: 'info', title: 'Goodbye' }) });
    } catch (e) {
        console.error('[leave] could not send the goodbye:', e && e.message); // still leave
    }

    await new Promise((resolve) => setTimeout(resolve, GOODBYE_PAUSE_MS));

    try {
        await sock.groupLeave(chat);
    } catch (e) {
        console.error('[leave] groupLeave failed:', e && e.message);
        await sock.sendMessage(chat, { text: ui.line(`(╥﹏╥) I couldn't leave: ${String(e && e.message || e).slice(0, 80)}`) }).catch(() => {});
    }
}

module.exports = {
    name: 'leave',
    aliases: [],
    category: 'owner',
    description: 'Makes the bot say goodbye and leave the group you send it in. Staff only.',
    permission: 'MOD',
    groupOnly: false,   // handled inside, so a DM gets an in-character answer instead of a generic refusal
    enabled: true,

    exec: async (ctx) => run(ctx),
    execute: async (ctx) => run(ctx)
};
