const FOOTER = `> © 𝚴𝚾𝚸𝨨:零 • ᴀᴋᴜᴍᴀ零`;

function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;

    if (!key) return undefined;

    if (!message) {
        message = { conversation: msg.body || msg.text || "" };
    }

    return { key, message };
}

module.exports = {
    name: 'weather',
    aliases: ['climate', 'forecast'],
    category: 'general',
    description: 'Gets the current weather for a specified location.',
    tool: {
        natural: true, needs: 'text',
        usage: 'weather <city or place>',
        does: 'shows the weather for a place',
        keywords: ['forecast', 'temperature', 'rain']
    },
    ownerOnly: false,
    enabled: true,

    exec: async ({ sock, msg, args, remoteJid }) => {
        const targetJid = remoteJid || msg.from || msg.key?.remoteJid;
        const quoted = getSafeQuoted(msg);
        const prefix = global.config?.defaultPrefix || '.';

        if (!args || args.length === 0) {
            return await sock.sendMessage(
                targetJid,
                {
                    text: `『 ᴡᴇᴀᴛʜᴇʀ 』\n` +
                          `───────────────\n` +
                          `▸ (￢_￢) Give me a location, senpai.\n` +
                          `▸ Usage: \`${prefix}weather <location>\`\n` +
                          `▸ Example: \`${prefix}weather London\`\n` +
                          `───────────────\n\n` +
                          `${FOOTER}`
                },
                { quoted }
            );
        }

        const location = args.join(' ');
        try {
            const response = await fetch(`https://wttr.in/${encodeURIComponent(location)}?format=3`);
            if (!response.ok) throw new Error('Failed to fetch weather data');

            const weatherText = await response.text();

            const report =
                `『 ᴡᴇᴀᴛʜᴇʀ ꜰᴏʀᴇᴄᴀsᴛ 』\n` +
                `───────────────\n` +
                `▸ ${weatherText.trim()}\n` +
                `───────────────\n\n` +
                `${FOOTER}`;

            await sock.sendMessage(targetJid, { text: report }, { quoted });
        } catch (err) {
            await sock.sendMessage(
                targetJid,
                {
                    text: `『 ᴇʀʀᴏʀ 』\n` +
                          `───────────────\n` +
                          `▸ (・_・;) Couldn't find weather for "*${location}*". Check the spelling or try again later.\n` +
                          `───────────────\n\n` +
                          `${FOOTER}`
                },
                { quoted }
            );
        }
    }
};
