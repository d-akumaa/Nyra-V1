const { restartBot } = require('../../handlers/connection');

const FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零`;

const runRestart = async ({ msg }) => {
    await msg.reply(`🔄 *Restarting bot process...*\nBack in a few seconds.\n\n${FOOTER}`);

    setTimeout(() => restartBot(), 500);
};

module.exports = {
    name: 'restart',
    description: 'Restarts the bot process only (not the host server).',
    category: 'owner',
    aliases: ['rs', 'reboot'],
    ownerOnly: true,
    enabled: true,

    exec: async (ctx) => runRestart(ctx),
    execute: async (ctx) => runRestart(ctx)
};
