const { line } = require('../../utils/ui');
const imageGen = require('../../utils/imageGen');
require('../../config'); // loads .env


const RATIO_RE = /^\d{1,2}:\d{1,2}$/;
const MAX_PROMPT = 500;

function parseInput(raw) {
    let ratio = '1:1';
    const words = [];
    const toks = raw.split(/\s+/).filter(Boolean);
    for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        const low = t.toLowerCase();
        if ((low === '--ratio' || low === '-r') && RATIO_RE.test(toks[i + 1] || '')) { ratio = toks[++i]; continue; }
        if (RATIO_RE.test(t)) { ratio = t; continue; }
        words.push(t);
    }
    return { prompt: words.join(' ').trim(), ratio };
}

async function runImagine({ sock, msg, args, param, remoteJid, PREFIX, prefix }) {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const pref = PREFIX || prefix || '.';
    const raw = (param || (Array.isArray(args) ? args.join(' ') : '') || msg?.quoted?.text || '').trim();
    const { prompt, ratio } = parseInput(raw);

    if (!prompt) {
        return msg.reply(line(
            `(￢_￢) Describe the image, senpai.\n${pref}imagine <prompt>\n` +
            `${pref}imagine <prompt> 16:9  — aspect ratio (default 1:1; e.g. 9:16, 3:2)`
        ));
    }
    const react = (text) => (msg?.key ? sock.sendMessage(chat, { react: { text, key: msg.key } }).catch(() => {}) : null);
    await react('⏳');
    const slow = !(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN) && !process.env.POLLINATIONS_API_KEY;
    if (slow) await msg.reply(line('⏳ Drawing on the free community queue, this can take a minute or two~'));

    try {
        const r = await imageGen.generate(prompt.slice(0, MAX_PROMPT), ratio);
        const caption = line(`*${prompt.slice(0, 200)}*\n_${r.provider} • ${r.model} • ${ratio}_`);
        await msg.reply(r.buffer ? { image: r.buffer, caption } : { image: { url: r.url }, caption });
        await react('✅');
    } catch (err) {
        console.error('[imagine] failed:', err.message.slice(0, 300));
        await react('❌');
        await msg.reply(line('(╥﹏╥) Every image provider failed or is busy right now. Try again in a minute, or simplify the prompt.'));
    }
}

module.exports = {
    name: 'imagine',
    aliases: ['aiimg', 'anigen'],
    command: ['imagine', 'aiimg', 'anigen'],
    category: 'ai',
    description: 'AI image generation (free provider chain). .imagine <prompt> [16:9]',
    tool: {
        natural: true, needs: 'text',
        usage: 'imagine <picture description>',
        does: 'creates an AI picture from a description',
        keywords: ['draw', 'generate']
    },
    cooldown: 20,
    enabled: true,

    exec: async (ctx) => runImagine(ctx),
    execute: async (ctx) => runImagine(ctx)
};
