const { line } = require('../../utils/ui');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const gemini = require('../../utils/gemini');
const llm = require('../../utils/llm');


async function getImage(msg) {
    const own = msg?.message?.imageMessage;
    const quoted = (msg?.quoted?.isMedia && msg?.quoted?.type === 'imageMessage') ? msg.quoted.message?.imageMessage : null;
    const imageMsg = own || quoted;
    if (!imageMsg) return null;
    const stream = await downloadContentFromMessage(imageMsg, 'image');
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    const buffer = Buffer.concat(chunks);
    return buffer.length ? { buffer, mime: imageMsg.mimetype || 'image/jpeg' } : null;
}

async function runGemini({ sock, msg, args, param, remoteJid, PREFIX, prefix }) {
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const pref = PREFIX || prefix || '.';

    if (String(args?.[0] || '').toLowerCase() === 'status') {
        const st = llm.status();
        const rows = st.length
            ? st.map(x => `▸ ${x.name} : ${x.keys} key${x.keys > 1 ? 's' : ''}${x.vision ? ' (reads images)' : ''}`)
            : ['(・_・;) No AI keys configured. See .env.ai.example.'];
        return msg.reply(line(['🤖 *AI providers* (tried top to bottom)', ...rows].join('\n')));
    }

    let prompt = (param || (Array.isArray(args) ? args.join(' ') : '') || '').trim();
    const quotedText = (msg?.quoted?.text || msg?.quoted?.body || '').trim();

    let image = null;
    try { image = await getImage(msg); } catch (e) { console.error('[gemini] image download failed:', e.message); }

    if (!prompt && image) prompt = 'Describe this image.';
    if (!prompt && quotedText) prompt = quotedText;
    else if (prompt && quotedText && !image) prompt = `${prompt}\n\nContext (replied-to message):\n${quotedText}`;

    if (!prompt) {
        return msg.reply(line(`(￢_￢) Ask me something, senpai.\n${pref}gemini <question>\nSend or reply to an image with it to ask about the image.`));
    }
    if (!llm.hasAny()) {
        return msg.reply(line('(・_・;) No AI provider is configured yet. Add a free key (GROQ_API_KEYS is the quickest) to .env, see .env.ai.example.'));
    }

    const react = (text) => (msg?.key ? sock.sendMessage(chat, { react: { text, key: msg.key } }).catch(() => {}) : null);
    await react('⏳');

    try {
        const { text, provider } = await llm.generate({ prompt: prompt.slice(0, 6000), system: gemini.SYSTEM, image });
        await msg.reply(line(`${gemini.toWhatsApp(text)}\n\n_via ${provider}_`));
        await react('✅');
    } catch (err) {
        console.error('[gemini] failed:', err.message);
        await react('❌');
        await msg.reply(line(err.code === 'IMAGE_NEEDS_GEMINI'
            ? '(・_・;) Only Gemini can read images and it is out of quota right now. Ask in text, or try again later.'
            : '(╥﹏╥) Every AI provider is out of quota or down right now. Try again shortly.'));
    }
}

module.exports = {
    name: 'gemini',
    aliases: ['gem'],
    command: ['gemini', 'gem'],
    category: 'ai',
    description: 'Ask the AI (Gemini, then free fallbacks). .gemini <question>, send/reply to an image, or .gemini status.',
    cooldown: 6,
    enabled: true,

    exec: async (ctx) => runGemini(ctx),
    execute: async (ctx) => runGemini(ctx)
};
