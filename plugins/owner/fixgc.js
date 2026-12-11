const fs = require('fs');
const path = require('path');
const { line } = require('../../utils/ui');
const config = require('../../config');
const { restartBot } = require('../../handlers/connection');

const sessionDir = () => path.resolve(__dirname, '..', '..', config.paths.sessions || 'session');
const senderKeyFiles = () => fs.readdirSync(sessionDir()).filter(f => f.startsWith('sender-key-'));

module.exports = {
    name: 'fixgc',
    aliases: ['fixgroup', 'resetkeys'],
    category: 'owner',
    description: 'Fixes a group the bot can\'t read (no inbound messages at all): deletes its stored sender keys so WhatsApp sends fresh ones, then restarts. .fixgc list | .fixgc <group name or id> | .fixgc all',
    permission: 'OWNER',
    enabled: true,

    exec: async ({ sock, msg, args = [], prefix, PREFIX }) => {
        const p = prefix || PREFIX || '.';
        const what = String(args[0] || '').trim();
        let files;
        try { files = senderKeyFiles(); } catch (e) { return msg.reply(line(`⚠️ Couldn't read the session folder: ${e.message}`)); }
        // every group the bot is in, by name, with how many key files each has (0 = nothing ever decrypted there)
        const fetchGroups = async () => Object.values(await sock.groupFetchAllParticipating());
        const keysOf = jid => files.filter(f => f.includes(String(jid).replace(/@g\.us$/, ''))).length;
        if (what === 'list') {
            let gs;
            try { gs = await fetchGroups(); } catch (e) { return msg.reply(line(`⚠️ Couldn't fetch the group list: ${e.message}`)); }
            const rows = gs.map(g => ({ n: g.subject || '(no name)', id: g.id, k: keysOf(g.id) })).sort((a, b) => a.k - b.k);
            return msg.reply(line(`📋 *Groups the bot is in* (${rows.length})\nA 0 means no message from that group was ever decrypted.\n\n${rows.map(r => `${r.k === 0 ? '🔴' : '🟢'} ${r.n} — ${r.k} key file(s)`).join('\n')}\n\nReset one: \`${p}fixgc <part of the group name>\``));
        }
        if (!what || what === 'count') {
            const groups = new Set(files.map(f => (f.match(/(\d{8,}-?\d*)@g\.us/) || [])[1]).filter(Boolean));
            return msg.reply(line(`🔑 ${files.length} sender-key file(s) for ${groups.size} group(s).\n\n\`${p}fixgc <group id>\` resets one group (the number before @g.us, or the whole id)\n\`${p}fixgc all\` resets every group\n\nThe bot restarts afterwards. Keys are recreated by WhatsApp on the next message, nothing else is lost.`));
        }
        let id = what.replace(/@g\.us$/, '');
        if (what !== 'all' && !/^[\d-]{8,}$/.test(id)) {           // a group NAME (or part of it): look up its id
            const q = args.join(' ').toLowerCase();
            let gs = [];
            try { gs = (await fetchGroups()).filter(g => String(g.subject || '').toLowerCase().includes(q)); } catch (e) { return msg.reply(line(`⚠️ Couldn't fetch the group list: ${e.message}`)); }
            if (gs.length !== 1) return msg.reply(line(gs.length ? `More than one group matches: ${gs.map(g => g.subject).join(', ')}. Type more of the name.` : `No group of the bot matches "${q}". \`${p}fixgc list\` shows them all.`));
            id = gs[0].id.replace(/@g\.us$/, '');
        }
        const hit = what === 'all' ? files : files.filter(f => f.includes(id));
        if (!hit.length) return msg.reply(line(`No stored sender keys match *${id}*. If that group is still silent, send the first inbound log line from it.`));
        let n = 0;
        for (const f of hit) { try { fs.unlinkSync(path.join(sessionDir(), f)); n++; } catch { /* already gone */ } }
        await msg.reply(line(`🧹 Removed ${n} sender-key file(s). Restarting now; say something in the group afterwards.`));
        setTimeout(() => restartBot(), 800);
    }
};
