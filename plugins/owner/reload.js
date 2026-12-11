const { line } = require('../../utils/ui');
const { spawnSync } = require('child_process');
const { reloadPlugin, loadPlugins } = require('../../handlers/commandHandler');
const config = require('../../config');

function pullLatest() {
    const fetchRes = spawnSync('git', ['fetch', 'origin'], { cwd: process.cwd() });
    if (fetchRes.error || fetchRes.status !== 0) {
        return { success: false, message: (fetchRes.stderr?.toString() || fetchRes.error?.message || 'git fetch failed').trim() };
    }

    let resetRes = spawnSync('git', ['reset', '--hard', 'origin/main'], { cwd: process.cwd() });
    if (resetRes.status !== 0) {
        resetRes = spawnSync('git', ['reset', '--hard', 'origin/master'], { cwd: process.cwd() });
    }
    if (resetRes.error || resetRes.status !== 0) {
        return { success: false, message: (resetRes.stderr?.toString() || resetRes.error?.message || 'git reset failed').trim() };
    }

    return { success: true };
}

module.exports = {
    name: 'reload',
    description: 'Pulls the latest code from GitHub and hot-reloads a plugin (or all plugins), no restart needed.',
    category: 'owner',
    aliases: ['rl', 'refresh'],
    permission: 'OWNER',
    exec: async ({ sock, msg, args }) => {
        if (!args[0]) {
            return msg.reply(line('(￢_￢) Specify a command to reload (or use `.reload all`).'));
        }

        const pull = pullLatest();
        if (!pull.success) {
            await msg.reply(line(`(・_・;) Couldn't pull the latest changes from GitHub — reloading from disk as-is.\n▸ ${pull.message}`));
        }

        const target = args[0].toLowerCase();
        if (target === 'all') {
            loadPlugins();
            return msg.reply(pull.success
                ? '🔄 *Pulled latest changes and reloaded all plugins!*'
                : '🔄 *Reloaded all plugins from current disk state.*');
        }

        const result = reloadPlugin(target);
        if (result.success) {
            return msg.reply(pull.success
                ? `✅ Pulled latest changes and hot-reloaded: *${result.command}*`
                : `✅ Hot-reloaded from current disk state: *${result.command}*`);
        } else {
            return msg.reply(line(`(╥﹏╥) Reload failed: ${result.message}`));
        }
    }
};
