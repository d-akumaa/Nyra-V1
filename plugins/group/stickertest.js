const personas = require('../../utils/chatbot/personas');
const stickers = require('../../utils/chatbot/stickers');

module.exports = {
    name: 'stickertest',
    aliases: ['sttest'],
    category: 'group',
    description: 'Owner only. Tests chatbot stickers for a personality: .stickertest <name> [send]',
    groupOnly: false,
    enabled: true,

    exec: async ({ sock, msg, args = [], prefix, PREFIX, isOwner }) => {
        const p = prefix || PREFIX || '.';
        if (!(isOwner || msg.fromMe)) return msg.reply('🔒 Owner only.');

        const send = args.some(a => String(a).toLowerCase() === 'send');
        const nameArg = args.find(a => String(a).toLowerCase() !== 'send');
        const persona = personas.byAny(nameArg || 'nyra');
        if (!persona) return msg.reply(`Unknown personality. Try: ${personas.list().map(x => x.id).join(', ')}`);

        const packs = personas.packsFor(persona.id);
        await msg.reply(`🧪 Testing *${persona.name}* | packs: ${packs.length ? packs.join(', ') : 'NONE (packs.json empty/invalid or no token)'} | token: ${process.env.TELEGRAM_BOT_TOKEN ? 'set' : 'MISSING'}\nThis takes a moment...`);

        // capture the stickers module's own log lines to learn which source answered
        const lines = [];
        const origLog = console.log, origWarn = console.warn;
        console.log = (...a) => { lines.push(a.join(' ')); };
        console.warn = (...a) => { lines.push('WARN ' + a.join(' ')); };

        const rows = [], warns = new Set();
        try {
            for (const mood of Object.keys(stickers.MOODS)) {
                const start = lines.length;
                let buf = null;
                try { buf = await stickers.getSticker(persona, mood); } catch (e) { lines.push('WARN ' + (e?.message || e)); }
                const mine = lines.slice(start);
                const via = (mine.find(l => /via from/.test(l)) || '').match(/via from(\w+)/);
                const src = buf ? (via ? via[1] : '?') : 'NONE';
                mine.filter(l => l.startsWith('WARN')).forEach(l => warns.add(l.slice(5, 140)));
                rows.push(`${buf ? (src === 'Telegram' ? '✅' : '🟡') : '❌'} ${mood}: ${src}`);
                if (buf && send) await sock.sendMessage(msg.from, { sticker: buf });
            }
        } finally { console.log = origLog; console.warn = origWarn; }

        const tg = rows.filter(r => r.endsWith('Telegram')).length, kl = rows.filter(r => r.endsWith('Klipy')).length, none = rows.filter(r => r.endsWith('NONE')).length;
        let out = `*Sticker test: ${persona.name}*\n${rows.join('\n')}\n\n✅ Telegram: ${tg}  🟡 Klipy: ${kl}  ❌ none: ${none}`;
        if (warns.size) out += `\n\n⚠️ Warnings:\n${[...warns].slice(0, 5).join('\n')}`;
        out += `\n\nTip: \`${p}stickertest ${persona.id} send\` also sends each sticker.`;
        return msg.reply(out);
    }
};
