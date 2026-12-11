const { line } = require('../utils/ui');

const BOLD_ITALIC_MAP = Object.create(null);

for (let i = 0; i < 26; i++) {
    BOLD_ITALIC_MAP[String.fromCharCode(65 + i)] = String.fromCodePoint(0x1D468 + i); // A-Z -> 𝑨-𝒁
    BOLD_ITALIC_MAP[String.fromCharCode(97 + i)] = String.fromCodePoint(0x1D482 + i); // a-z -> 𝒂-𝒛
}

function toBoldItalic(text) {
    let out = '';
    for (const ch of String(text || '')) {
        out += BOLD_ITALIC_MAP[ch] ?? ch;
    }
    return out;
}

const runFont = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const jid = remoteJid || msg.from || msg.key?.remoteJid;
    const pref = prefix || PREFIX || '.';
    const text = (param || (Array.isArray(args) ? args.join(' ') : '') || '').trim();

    if (!text) {
        return await msg.reply(line(`(￢_￢) Give me some text.\nUsage: ${pref}font <text>`));
    }

    if (msg?.key?.id) {
        await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    try {
        const converted = toBoldItalic(text);
        await msg.reply(converted);

        if (msg?.key?.id) {
            await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error('[font] error:', err.message || err);
        if (msg?.key?.id) {
            await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await msg.reply(line('(╥﹏╥) Couldn\'t convert that text right now.'));
    }
};

module.exports = {
    name: 'font',
    aliases: ['fonts', 'style'],
    category: 'tools',
    description: 'Converts text into bold italic Unicode (𝑨𝒌𝒖𝒎𝒂).',
    tool: {
        natural: true,
        needs: 'text',
        usage: 'font <text>',
        does: 'converts text into bold italic style',
        keywords: ['font', 'style', 'bold italic']
    },
    enabled: true,

    exec: runFont,
    execute: runFont
};
