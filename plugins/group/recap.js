const { line } = require('../../utils/ui');
const engine = require('../../utils/chatbot/engine');
const groupChat = require('../../utils/chatbot/groupChat');

const COOLDOWN_MS = 45 * 1000;
const MIN_LINES = 5;
const DEFAULT_LINES = 60;
const last = new Map();      // chat -> last recap time

/** "50" -> 50 lines, "2h" / "30m" -> that much time. Anything else: the default. */
function parseWindow(raw) {
    const m = String(raw || '').trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)?$/);
    if (!m) return { n: DEFAULT_LINES, withinMs: 12 * 3600000 };
    const v = Number(m[1]);
    if (!m[2]) return { n: Math.max(10, Math.min(groupChat.MAX_LINES, Math.round(v))), withinMs: 12 * 3600000 };
    return { n: groupChat.MAX_LINES, withinMs: Math.max(1, v) * (/^h/.test(m[2]) ? 3600000 : 60000) };
}

const messages = lines => [
    {
        role: 'system',
        content: 'You write short, neutral recaps of a WhatsApp group chat for someone who missed it. Reply with 3 to 6 short bullet lines starting with "• ". ' +
            'Say who said or decided what, keep real names as written, and mention any plan, question left open, or running joke. ' +
            'Use ONLY what is in the chat: never invent anything, never add opinions, keep it clean (no profanity), and do not mention that you are an AI.'
    },
    { role: 'user', content: `Chat, oldest first:\n${lines.map(l => `${l.who}: ${l.text}`).join('\n')}\n\nWrite the recap.` }
];

module.exports = {
    name: 'recap',
    aliases: ['catchup', 'missed'],
    category: 'group',
    description: 'Short recap of what the group has been saying. .recap, .recap 100 (messages) or .recap 2h',
    groupOnly: true,
    enabled: true,
    tool: {
        natural: true, needs: 'none',
        usage: 'recap',
        does: 'summarises what the group has been talking about recently, for someone who missed it',
        keywords: ['recap', 'catch me up', 'what did i miss', 'what i missed', 'summary of the chat']
    },

    exec: async ({ msg, args = [], prefix, PREFIX }) => {
        const chat = msg.from;
        const p = prefix || PREFIX || '.';
        if (Date.now() - (last.get(chat) || 0) < COOLDOWN_MS) return msg.reply(line('⏳ I just did one, give it a moment.'));
        const lines = groupChat.window(chat, parseWindow(args[0]));
        if (lines.length < MIN_LINES) {
            return msg.reply(line(`🫥 There isn't enough to recap yet. I only keep the last few hours of chat while the chatbot is on, and only since the last restart.\nTry \`${p}recap\` after the group has talked a bit.`));
        }
        last.set(chat, Date.now());
        try {
            const raw = await engine.complete(messages(lines));
            const text = String(raw || '').replace(/\[\[[\s\S]*?\]\]/g, '').trim();
            if (!text) throw new Error('empty recap');
            const from = lines[0].at, mins = Math.max(1, Math.round((Date.now() - from) / 60000));
            return msg.reply(line(`📝 *Recap* — last ${lines.length} messages (about ${mins >= 120 ? Math.round(mins / 60) + ' h' : mins + ' min'})\n\n${text.slice(0, 1500)}`));
        } catch (e) {
            last.delete(chat);
            console.error('[recap] failed:', e?.message || e);
            return msg.reply(line(e?.code === 'CAPACITY' ? '😮‍💨 The AI is resting right now, try again in a minute.' : '⚠️ Could not write the recap, try again in a moment.'));
        }
    }
};
module.exports._test = { parseWindow, messages, reset: () => last.clear() };
