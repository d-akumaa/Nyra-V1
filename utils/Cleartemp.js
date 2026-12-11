const { sweepTempFiles } = require('../../utils/tempCleanup');

const FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零`;

function line(text) {
    return `${text}\n\n${FOOTER}`;
}

module.exports = {
    name: 'cleartemp',
    aliases: ['clearcache', 'purgetemp'],
    category: 'owner',
    description: 'Deletes stale leftover temp files from sticker/video conversions and reports the space freed.',
    permission: 'OWNER',
    enabled: true,

    exec: async ({ msg }) => {
        const result = sweepTempFiles();

        if (result.deletedCount === 0) {
            return await msg.reply(line('(・_・;) Nothing stale to clean up right now.'));
        }

        let text = `🧹 Removed ${result.deletedCount} leftover temp file${result.deletedCount > 1 ? 's' : ''}, freed *${result.freedFormatted}*.`;
        if (result.errors.length) {
            text += `\n\n⚠️ ${result.errors.length} file(s) couldn't be removed:\n${result.errors.slice(0, 5).join('\n')}`;
        }
        await msg.reply(line(text));
    }
};
