const { line } = require('../../utils/ui');
const groupStore = require('../../services/groupStore');
const { isOwner, isGroupAdmin } = require('../../utils/permissions');

module.exports = {
    name: 'dl',
    aliases: ['autodl', 'autodownload'],
    category: 'group',
    description: 'Toggles no-prefix link auto-download for this group (owner/admins only).',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg, args }) => {
        if (!msg.isGroup) {
            return await msg.reply(line('❌ This command only works in groups.'));
        }

        const allowed = msg.fromMe || isOwner(msg.sender) || await isGroupAdmin(sock, msg.from, msg.sender);
        if (!allowed) {
            return await msg.reply(line('❌ Only the bot owner or group admins can toggle this.'));
        }

        const choice = args[0]?.toLowerCase();

        if (choice !== 'on' && choice !== 'off') {
            const current = groupStore.getAutoDownload(msg.from);
            return await msg.reply(
                `📥 *Auto-Download:* ${current ? 'ON' : 'OFF'}\n\n` +
                `When ON, links to Twitter/X, Pinterest, Instagram, TikTok, Facebook, MediaFire, ` +
                `Snapchat, Spotify, or Reddit sent in this group are downloaded automatically — ` +
                `no command prefix needed.\n\nUsage: \`.dl on\` or \`.dl off\``
            );
        }

        const stopXs = choice === 'on' && groupStore.getXsAuto(msg.from);
        if (stopXs) groupStore.setXsAuto(msg.from, false);          // the two would grab the same link
        groupStore.setAutoDownload(msg.from, choice === 'on');
        await msg.reply(line(`📥 Auto-download for links is now *${choice.toUpperCase()}* in this group.${stopXs ? '\n(.x-s auto was switched off, they can\'t run together.)' : ''}`));
    }
};
