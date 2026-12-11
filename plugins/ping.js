module.exports = {
    name: 'ping',
    description: 'Checks the bot\'s response latency.',
    category: 'general',
    aliases: ['p', 'latency', 'speed'],
    enabled: true,

    exec: async ({ sock, msg, remoteJid }) => {
        const FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零`;
        const chatJid = remoteJid || msg.from || msg.key?.remoteJid;
        const start = Date.now();

        const sent = await sock.sendMessage(chatJid, {
            text: `⏳ pinging around, hold on~\n\n${FOOTER}`
        });

        const latency = Date.now() - start;
        const vibe = latency < 150
            ? '💨 zoomies! that was fast~'
            : latency < 400
                ? '🏓 not bad at all~'
                : latency < 800
                    ? '🐢 a bit sluggish today...'
                    : '(╥﹏╥) ugh, painfully slow, sorry senpai';

        await sock.sendMessage(chatJid, {
            text: `🏓 *Pong!* ${latency}ms — ${vibe}\n\n${FOOTER}`,
            edit: sent.key
        });
    }
};
