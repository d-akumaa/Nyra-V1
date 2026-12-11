const { line } = require('../../utils/ui');
const { search } = require('../../utils/aiSearch');


async function runGoogle({ sock, msg, args, param, remoteJid, PREFIX, prefix }) {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const pref = PREFIX || prefix || '.';
    const query = (param || (Array.isArray(args) ? args.join(' ') : '') || msg?.quoted?.text || '').trim();

    if (!query) {
        return msg.reply(line(`(￢_￢) What should I search for, senpai?\n${pref}google <query>`));
    }

    const react = (text) => (msg?.key ? sock.sendMessage(chat, { react: { text, key: msg.key } }).catch(() => {}) : null);
    await react('⏳');

    try {
        const { provider, answer, results } = await search(query.slice(0, 300));

        const body = results.slice(0, 5).map((r, i) =>
            `*${i + 1}. ${r.title || r.url}*\n${r.snippet ? r.snippet + '\n' : ''}${r.url}`
        ).join('\n\n');

        const head = answer ? `*${query}*\n${answer.slice(0, 500)}\n\n` : `*Results for:* ${query}\n\n`;
        await msg.reply(line(`${head}${body}\n\n_via ${provider}_`));
        await react('✅');
    } catch (err) {
        console.error('[google] failed:', err.message);
        await react('❌');
        await msg.reply(line('(╥﹏╥) Every search provider failed just now. Try again in a bit.'));
    }
}

module.exports = {
    name: 'google',
    aliases: ['gsearch', 'websearch'],
    command: ['google', 'gsearch', 'websearch'],
    category: 'ai',
    description: 'Web search. .google <query> (Tavily / Google via Serper / Exa, with a keyless fallback)',
    tool: {
        natural: true, needs: 'text',
        usage: 'google <search>',
        does: 'searches the web',
        keywords: ['search', 'look up']
    },
    cooldown: 5,
    enabled: true,

    exec: async (ctx) => runGoogle(ctx),
    execute: async (ctx) => runGoogle(ctx)
};
