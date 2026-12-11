const { line } = require('../utils/ui');
const fs = require('fs');
const path = require('path');


const runToggle = async ({ sock, msg, args, remoteJid, PREFIX, prefix, reloadPlugin, commandName }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';
    const isDisable = commandName === 'cmdoff';

    const targetCmd = args[0]?.toLowerCase();
    const reason = args.slice(1).join(' ').trim();

    if (!targetCmd) {
        return await msg.reply(line(`(￢_￢) Which command, senpai?\nUsage: ${prefixStr}${isDisable ? 'cmdoff' : 'cmdon'} <cmd> [reason]`));
    }

    const filePath = path.join(__dirname, `${targetCmd}.js`);
    if (!fs.existsSync(filePath)) {
        return await msg.reply(line(`(・_・;) Couldn't find a plugin file named \`${targetCmd}.js\`. Double-check the command name.`));
    }

    try {
        let fileContent = fs.readFileSync(filePath, 'utf-8');

        if (isDisable) {
            fileContent = fileContent.replace(/enabled:\s*true/g, 'enabled: false');

            if (/disabledReason:/.test(fileContent)) {
                if (reason) {
                    fileContent = fileContent.replace(/disabledReason:\s*['"`].*?['"`]/g, `disabledReason: "${reason}"`);
                } else {
                    fileContent = fileContent.replace(/disabledReason:\s*['"`].*?['"`],?/g, '');
                }
            } else if (reason) {
                fileContent = fileContent.replace(/(enabled:\s*false,)/g, `$1\n    disabledReason: "${reason}",`);
            }
        } else {
            fileContent = fileContent.replace(/enabled:\s*false/g, 'enabled: true');
            fileContent = fileContent.replace(/disabledReason:\s*['"`].*?['"`],?\s*/g, '');
        }

        fs.writeFileSync(filePath, fileContent);

        if (typeof reloadPlugin === 'function') {
            reloadPlugin(targetCmd);
        } else {
            const resolvedPath = require.resolved ? require.resolve(filePath) : null;
            if (resolvedPath && require.cache[resolvedPath]) {
                delete require.cache[resolvedPath];
            }
        }

        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});

        const responseText = isDisable
            ? `✅ Command \`.${targetCmd}\` has been sealed away.${reason ? `\n*Reason:* ${reason}` : ''}`
            : `✅ Command \`.${targetCmd}\` has been unsealed and is live again.`;

        await msg.reply(line(responseText));

    } catch (err) {
        console.error('Toggle Error:', err);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await msg.reply(line('(╥﹏╥) That toggle backfired. Check the console logs.'));
    }
};

module.exports = {
    name: 'cmdon',
    aliases: ['cmdoff', 'togglecmd'],
    category: 'owner',
    description: 'Enables or disables a command, optionally with a reason (super mods and up).',
    enabled: true,
    permission: 'SUPER_MOD',

    exec: async (ctx) => runToggle(ctx),
    execute: async (ctx) => runToggle(ctx)
};
