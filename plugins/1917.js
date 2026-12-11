const { line } = require('../utils/ui');
const axios = require('axios');


const SUCCESS_FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零's Archives`;


function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;

    if (!key) return undefined;
    if (!message) {
        message = { conversation: msg.body || msg.text || '' };
    }
    return { key, message };
}

const run1917 = async ({ sock, msg, remoteJid, param, args, PREFIX, prefix }) => {
    const jid = remoteJid || msg.from || msg.key?.remoteJid;
    const pref = PREFIX || prefix || '.';

    let text = (param || (Array.isArray(args) ? args.join(' ') : '')).trim();
    if (!text) {
        text = msg?.quoted?.body || '';
    }
    text = text.trim();

    const quoted = getSafeQuoted(msg);

    if (!text) {
        return await sock.sendMessage(jid, {
            text: line(
                `(・_・;) Nani? Give me some text to turn into the 1917 logo.\n` +
                `Example:\n${pref}1917 KIRA-X`
            )
        }, { quoted });
    }

    try {
        await sock.sendMessage(jid, {
            react: { text: "🎨", key: msg.key }
        }).catch(() => {});

        const { data } = await axios.get(
            `https://jerrycoder.oggyapi.workers.dev/ephoto/1917style?text=${encodeURIComponent(text)}`,
            { timeout: 15000 }
        );

        console.log("1917 API Response:", data);

        const imageUrl =
            data?.result ||
            data?.url ||
            data?.image ||
            data?.data?.url;

        if (!imageUrl) {
            throw new Error("No image URL returned from API.");
        }

        await sock.sendMessage(
            jid,
            {
                image: { url: imageUrl },
                caption: `✨ 1917 Style\n📝 ${text}\n\n${SUCCESS_FOOTER}`
            },
            { quoted }
        );

        await sock.sendMessage(jid, {
            react: { text: "✅", key: msg.key }
        }).catch(() => {});

    } catch (err) {
        console.error("1917 ERROR:", err.message);

        await sock.sendMessage(jid, {
            text: line('(╥﹏╥) Gomen, the logo generator flopped. Try again in a bit.')
        }, { quoted }).catch(() => {});

        await sock.sendMessage(jid, {
            react: { text: "❌", key: msg.key }
        }).catch(() => {});
    }
};

module.exports = {
    name: '1917',
    aliases: ['1917style'],
    command: ['1917', '1917style'],
    category: 'image',
    description: 'Generates a 1917-style text logo image.',
    enabled: true,

    exec: run1917,
    execute: run1917
};
