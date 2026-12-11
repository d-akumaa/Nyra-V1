const { line } = require('../../utils/ui');
const gemini = require('../../utils/gemini');
const llm = require('../../utils/llm');
const { search } = require('../../utils/aiSearch');


// Google Search grounding is paid-tier only on Gemini 3+, so on a free key it fails.
// After a failure we skip it for a while instead of paying its latency on every command.
const GROUNDING_RETRY_MS = 30 * 60 * 1000;
let groundingDownUntil = 0;

const SEARCH_SYSTEM = gemini.SYSTEM + ' Answer ONLY from the search results provided. If they do not contain the answer, say so. ' +
    'Cite sources by their [number].';

const sourceLines = (sources, n = 4) => sources.slice(0, n).map((s, i) => `${i + 1}. ${s.title}\n${s.url}`).join('\n');

async function runGeminiSearch({ sock, msg, args, param, remoteJid, PREFIX, prefix }) {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const pref = PREFIX || prefix || '.';
    const query = (param || (Array.isArray(args) ? args.join(' ') : '') || msg?.quoted?.text || '').trim().slice(0, 400);

    if (!query) {
        return msg.reply(line(`(￢_￢) What should I look up, senpai?\n${pref}gs <question>`));
    }

    const react = (text) => (msg?.key ? sock.sendMessage(chat, { react: { text, key: msg.key } }).catch(() => {}) : null);
    await react('⏳');

    try {
        // 1) Gemini with Google Search grounding (needs a billing-enabled key)
        if (gemini.hasKey() && Date.now() >= groundingDownUntil) {
            try {
                const { text, sources } = await gemini.generate({ prompt: query, system: gemini.SYSTEM, grounded: true, timeout: 60000 });
                let out = gemini.toWhatsApp(text);
                if (sources.length) out += `\n\n*Sources*\n${sourceLines(sources)}`;
                await msg.reply(line(`${out}\n\n_via Gemini + Google Search_`));
                return await react('✅');
            } catch (err) {
                if (err.code !== 'NO_KEY') groundingDownUntil = Date.now() + GROUNDING_RETRY_MS;
                console.warn('[gs] grounded call failed, falling back to search + Gemini:', err.message.slice(0, 200));
            }
        }

        // 2) Fallback: search chain, then let Gemini write the answer from the results
        const { provider, answer, results } = await search(query);
        const top = results.slice(0, 5);

        if (llm.hasAny()) {
            try {
                const context = top.map((r, i) => `[${i + 1}] ${r.title}\n${r.snippet}\n${r.url}`).join('\n\n');
                const { text, provider: ai } = await llm.generate({
                    prompt: `Question: ${query}\n\nSearch results:\n${context}`,
                    system: SEARCH_SYSTEM
                });
                const out = `${gemini.toWhatsApp(text)}\n\n*Sources*\n${sourceLines(top.map(r => ({ title: r.title, url: r.url })), 4)}`;
                await msg.reply(line(`${out}\n\n_via ${provider} + ${ai}_`));
                return await react('✅');
            } catch (err) {
                console.warn('[gs] Gemini summarising failed, sending raw results:', err.message.slice(0, 200));
            }
        }

        // 3) No Gemini at all: plain results
        const body = top.map((r, i) => `*${i + 1}. ${r.title}*\n${r.snippet ? r.snippet + '\n' : ''}${r.url}`).join('\n\n');
        await msg.reply(line(`${answer ? answer.slice(0, 500) + '\n\n' : ''}${body}\n\n_via ${provider}_`));
        await react('✅');
    } catch (err) {
        console.error('[gs] failed:', err.message);
        await react('❌');
        await msg.reply(line('(╥﹏╥) Search failed on every provider right now. Try again in a bit.'));
    }
}

module.exports = {
    name: 'geminisearch',
    aliases: ['gs', 'ask'],
    command: ['geminisearch', 'gs', 'ask'],
    category: 'ai',
    description: 'Gemini answer backed by live web search, with sources. .gs <question>',
    cooldown: 8,
    enabled: true,

    exec: async (ctx) => runGeminiSearch(ctx),
    execute: async (ctx) => runGeminiSearch(ctx)
};
