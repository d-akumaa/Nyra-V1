const { line } = require('../utils/ui');
const fs = require('fs');
const path = require('path');
const { sendHtml, checkSupport } = require('../utils/richHtml');

const FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零`;
const PAGE = path.join(__dirname, '..', 'assets', 'html', 'xo.html');

module.exports = {
    name: 'xo',
    description: 'Plays tic-tac-toe in an interactive in-chat page (vs the bot, or 2 players on one phone). ".xo check" tests whether your Baileys can send these.',
    category: 'fun',
    aliases: ['ttt', 'tictactoe'],
    enabled: true,

    exec: async ({ sock, msg, args, param, remoteJid }) => {
        const jid = remoteJid || msg.from || msg.key?.remoteJid;
        const arg = String(param || (args && args[0]) || '').trim().toLowerCase();

        // ".xo check": nothing is sent to the chat except a report
        if (arg === 'check') {
            const s = checkSupport();
            const lines = [
                `🧪 *Rich HTML check*`,
                s.ok ? `✅ Baileys keeps the rich-message fields. Games should render.`
                     : `❌ ${s.reason}`,
                `sock.sendHtml: ${typeof sock.sendHtml === 'function' ? 'available' : 'not available'}`,
            ];
            return await sock.sendMessage(jid, { text: `${lines.join('\n')}\n\n${FOOTER}` }, { quoted: msg.raw || msg });
        }

        let html;
        try {
            html = fs.readFileSync(PAGE, 'utf8');
        } catch (e) {
            console.error('[XO] page missing:', e.message);
            return await msg.reply(line('(╥﹏╥) The game file is missing: assets/html/xo.html'));
        }

        try {
            const r = await sendHtml(sock, jid, html);
            console.log(`[XO] sent via ${r.method}`);
        } catch (e) {
            console.error('[XO] send failed:', e.message);
            await msg.reply(
                `(╥﹏╥) I can't send in-chat games with this setup.\n` +
                `Reason: ${e.message}\n\nRun .xo check for details.`
            );
        }
    }
};
