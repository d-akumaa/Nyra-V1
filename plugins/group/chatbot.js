const { line } = require('../../utils/ui');
const personas = require('../../utils/chatbot/personas');
const state = require('../../utils/chatbot/state');
const engine = require('../../utils/chatbot/engine');
const groupMemory = require('../../utils/chatbot/groupMemory');
const groupChat = require('../../utils/chatbot/groupChat');
const forgetPerson = require('../../utils/chatbot/forgetPerson');

/** "What she remembers about you": bond, how many messages, and a short summary written from your own messages. */
async function personalMemoryText(pr, msg, p) {
    const key = engine.userKey(pr.id, msg.sender);
    const r = engine.getRel(key);
    const mine = engine.recall(key).filter(m => m.role === 'user').map(m => m.content);
    const head = `${pr.emoji} *What ${pr.name} remembers about you*\n💞 Bond: *${r.tier}* (${r.score})${r.grudge ? `\n😤 Grudge: ${String(r.grudge).slice(0, 120)}` : ''}`;
    if (!mine.length) return `${head}\n\nNothing yet beyond that, we haven't really talked. Say something to ${pr.name}!`;
    let summary = '';
    try {
        const raw = await engine.complete([
            { role: 'system', content: 'You write a short, factual summary of what an assistant remembers about a person from their own messages. Use ONLY what is in the messages: name, interests, mood, things they asked or said about themselves, how they treat the assistant. 3 to 4 short plain lines starting with "-". Address the person as "you". Never invent anything. No emoji.' },
            { role: 'user', content: `The person's recent messages to ${pr.name}:\n${mine.slice(-20).map(x => `- ${x}`).join('\n')}` }
        ]);
        summary = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/\[\[[^\]]*\]\]?/g, '').trim().slice(0, 700);
    } catch { /* fall back to the raw lines below */ }
    if (!summary) summary = mine.slice(-3).map(x => `- You said: "${x.slice(0, 80)}"`).join('\n');
    return `${head}\n\n${summary}\n\n${mine.length} recent message${mine.length === 1 ? '' : 's'} kept. \`${p}chatbot reset ${pr.id}\` makes ${pr.name} forget you.`;
}

const mins = ms => Math.max(1, Math.ceil(ms / 60000));
const minText = ms => { const m = mins(ms); return m >= 120 ? `${Math.round(m / 60)} h` : `${m} min`; };
/** "30", "30m", "45 min", "2h", "1.5h" -> whole minutes (NaN when unreadable). */
const parseMinutes = raw => {
    const m = String(raw || '').trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)?$/);
    if (!m) return NaN;
    return Math.round(Number(m[1]) * (/^h/.test(m[2] || '') ? 60 : 1));
};

const nyra = () => personas.byId(state.DEFAULT);

const statusText = (chat, p) => {
    const left = state.quietLeftMs(chat);
    const n = nyra();
    const status = left > 0
        ? `🤫 *${n.name}* is *quiet* here for about ${minText(left)} more. \`${p}chatbot quiet off\` ends it.`
        : state.isOff(chat)
            ? `🔴 *${n.name}* is *off* in this chat. \`${p}chatbot on\` turns her back on.`
            : `🟢 *${n.name}* is on in this chat. Start a message with her name, or reply to one of her messages, to talk to her.`;
    return line(
        `🤖 *${n.emoji} ${n.name}*\n\n${status}\n\n` +
        `Commands (owner):\n\`${p}chatbot off\` / \`${p}chatbot on\`\n\`${p}chatbot quiet <minutes>\`\n\`${p}chatbot memory\` (about you) / \`${p}chatbot notes\` (about the chat) / \`${p}chatbot notes clear\`\n` +
        `\`${p}chatbot bond\` / \`${p}chatbot reset\`\n\`${p}chatbot voicetest\``
    );
};

module.exports = {
    name: 'chatbot',
    aliases: ['nyra', 'ai'],
    category: 'group',
    description: 'Nyra, the chat personality. Start a message with her name or reply to her. Owner: .chatbot off/on, .chatbot quiet <minutes>, .chatbot memory [clear], .chatbot bond/reset, .chatbot voicetest.',
    enabled: true,

    exec: async ({ msg, args = [], prefix, PREFIX, isOwner }) => {
        const chat = msg.from;
        const p = prefix || PREFIX || '.';
        const owner = !!(isOwner || msg.fromMe);
        const sub = String(args[0] || '').toLowerCase();
        const pr = nyra();

        if (!sub || sub === 'list' || sub === 'status') return msg.reply(statusText(chat, p));

        // .chatbot voicetest → runs the whole voice pipeline and says which stage fails
        if (sub === 'voicetest') {
            if (!owner) return msg.reply(line('🔒 Only the owner can run the voice test.'));
            const r = await require('../../utils/chatbot/voice').selfTest(pr);
            const rows = r.steps.map(x => `${x.ok ? '✅' : '❌'} ${x.step}${x.info ? ` — ${x.info}` : ''}`).join('\n');
            await msg.reply(line(`🎙️ *Voice test*\n\n${rows}`));
            if (r.note) await msg.reply({ audio: r.note, mimetype: 'audio/ogg; codecs=opus', ptt: true });
            return;
        }

        // .chatbot quiet [<minutes>|off] → silent for a while
        if (sub === 'quiet' || sub === 'shh') {
            const left = state.quietLeftMs(chat);
            const arg = String(args[1] || '').toLowerCase();
            if (!arg) {
                return msg.reply(line(left > 0
                    ? `🤫 Quiet for about ${minText(left)} more. \`${p}chatbot quiet off\` ends it.`
                    : `Not quiet. \`${p}chatbot quiet <minutes>\` mutes ${pr.name} for a while (up to ${state.MAX_QUIET_MIN} min).`));
            }
            if (!owner) return msg.reply(line('🔒 Only the owner can make the chatbot quiet.'));
            if (['off', 'end', 'stop', 'cancel', '0'].includes(arg)) {
                return msg.reply(line(state.clearQuiet(chat) ? `🟢 Quiet mode is over. ${pr.name} can talk again.` : 'It was not quiet here.'));
            }
            const m = parseMinutes(args[1]);
            if (!Number.isFinite(m) || m < 1 || m > state.MAX_QUIET_MIN) {
                return msg.reply(line(`How long? A number of minutes from 1 to ${state.MAX_QUIET_MIN}, e.g. \`${p}chatbot quiet 30\` or \`${p}chatbot quiet 2h\`.`));
            }
            state.setQuiet(chat, m);
            return msg.reply(line(`🤫 ${pr.name} is quiet for ${minText(m * 60000)}. \`${p}chatbot quiet off\` ends it early.`));
        }

        // .chatbot off / on → Nyra in this chat
        if (sub === 'off' || sub === 'on') {
            if (!owner) return msg.reply(line(`🔒 Only the owner can turn the chatbot ${sub}.`));
            if (sub === 'off') {
                if (state.isOff(chat)) return msg.reply(line('The chatbot is already off here.'));
                state.setOff(chat, true);
                return msg.reply(line(`😴 ${pr.name} is off in this chat. \`${p}chatbot on\` wakes her.`));
            }
            if (!state.isOff(chat) && !state.isQuiet(chat)) return msg.reply(statusText(chat, p));
            state.setOff(chat, false);
            return msg.reply(line(`🟢 ${pr.name} is back on.`));
        }

        // .chatbot memory → what she personally remembers about YOU
        if (sub === 'memory' && !['clear', 'wipe', 'forget'].includes(String(args[1] || '').toLowerCase())) {
            return msg.reply(line(await personalMemoryText(pr, msg, p)));
        }

        // .chatbot notes → what she remembers about this group · .chatbot notes clear (owner) wipes it (memory clear still works)
        if (sub === 'memory' || sub === 'notes') {
            if (['clear', 'wipe', 'forget'].includes(String(args[1] || '').toLowerCase())) {
                if (!owner) return msg.reply(line('🔒 Only the owner can wipe what she remembers about this chat.'));
                const heard = groupChat.clear(chat);                    // the short-term recent chat goes with it
                const n = groupMemory.clearGroup(chat);
                return msg.reply(line(n || heard ? `🧽 Wiped ${pr.name}'s notes and the recent chat she was remembering. She starts fresh here.` : `${pr.name} had no notes about this chat.`));
            }
            if (!groupMemory.enabled()) return msg.reply(line('Group notes are switched off on this bot.'));
            const d = groupMemory.describe(pr.id, chat);
            const heardN = groupChat.count(chat);
            if (!d.notes) return msg.reply(line(`${pr.emoji} *${pr.name}* has no long-term notes about this chat yet (they start after a few chats${d.waiting ? `, ${d.waiting} so far` : ''}). ${heardN ? `She can see the last ${heardN} messages sent here.` : ''}`.trim()));
            return msg.reply(line(`${pr.emoji} *${pr.name}'s notes about this chat*\n${d.notes}\n\n${heardN ? `She can also see the last ${heardN} messages sent here. ` : ''}\`${p}chatbot notes clear\` wipes this.`));
        }

        // .chatbot bond | reset → how she sees you / forget you
        if (sub === 'bond' || sub === 'reset') {
            const key = engine.userKey(pr.id, msg.sender);
            if (sub === 'reset') {
                const said = engine.recall(key).filter(m => m.role === 'user').map(m => m.content);
                const aliases = forgetPerson.aliasesFor({ displayName: groupChat.cleanName(msg.pushName), said });
                engine.forget(key, true);
                let gone = 0;
                if (msg.isGroup) {
                    gone += groupChat.forgetPerson(msg.from, msg.sender, [...aliases]);
                    const s = groupMemory.scrubPerson(pr.id, msg.from, aliases);
                    gone += s.notes + s.lines;
                }
                return msg.reply(line(`${pr.emoji} ${pr.name} has forgotten you. Fresh start.${gone ? `\n(And what ${pr.name} had picked up about you in this group is gone too.)` : ''}`));
            }
            const r = engine.getRel(key);
            let text = `${pr.emoji} *${pr.name}* thinks of you as: *${r.tier}* (${r.score})`;
            if (owner && pr.romance) {
                const l = engine.getLove(key);
                text += `\n💞 Owner bond: *${l.stage}* (${l.value}/100) · ${l.days} day${l.days === 1 ? '' : 's'} in a row`;
            }
            return msg.reply(line(text));
        }

        return msg.reply(statusText(chat, p));
    }
};
