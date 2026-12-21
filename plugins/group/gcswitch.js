const { line } = require('../../utils/ui');
const groupStore = require('../../services/groupStore');
const { isOwner, isGroupAdmin } = require('../../utils/permissions');


const SWITCHES = {
    autodl: {
        label: 'Auto-Download',
        aliases: ['autodownload', 'dl'],
        description: 'Auto-download Twitter/X, Pinterest, Instagram, TikTok, Facebook, MediaFire, Snapchat, Spotify, or Reddit links with no prefix needed.',
        get: (jid) => groupStore.getAutoDownload(jid),
        set: (jid, val) => { if (val) groupStore.setXsAuto(jid, false); groupStore.setAutoDownload(jid, val); }
    },
    nsfw: {
        label: 'NSFW Commands',
        aliases: [],
        description: 'Allow NSFW category commands (.cum, .yaoi, etc.) in this chat.',
        get: (jid) => groupStore.getNsfw(jid),
        set: (jid, val) => groupStore.setNsfw(jid, val)
    }
};

function resolveSwitch(input) {
    if (!input) return null;
    const key = input.toLowerCase();
    if (SWITCHES[key]) return key;
    for (const [switchKey, sw] of Object.entries(SWITCHES)) {
        if (sw.aliases.includes(key)) return switchKey;
    }
    return null;
}

function buildMenu(chatJid, prefixStr) {
    const rows = Object.entries(SWITCHES).map(([key, sw]) => {
        const status = sw.get(chatJid) ? '🟢 ON' : '🔴 OFF';
        return `• *${key}* — ${status}\n  ${sw.description}`;
    });

    return line(
        `⚙️ *GROUP SWITCHES*\n\n` +
        rows.join('\n\n') +
        `\n\n*Usage:* ${prefixStr}enable <name>  /  ${prefixStr}disable <name>\n` +
        `e.g. \`${prefixStr}enable autodl\``
    );
}

const runGcSwitch = async ({ sock, msg, args, remoteJid, PREFIX, prefix, commandName }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    if (!msg.isGroup) {
        return await msg.reply(line('❌ This command only works in groups.'));
    }

    const prefixStr = PREFIX || prefix || '.';
    const isDisable = commandName === 'disable';

    const targetKey = resolveSwitch(args[0]);

    if (!targetKey) {
        return await msg.reply(buildMenu(chatJid, prefixStr));
    }

    const allowed = msg.fromMe || isOwner(msg.sender) || await isGroupAdmin(sock, msg.from, msg.sender);
    if (!allowed) {
        return await msg.reply(line('❌ Only the bot owner or group admins can toggle group switches.'));
    }

    const sw = SWITCHES[targetKey];
    sw.set(chatJid, !isDisable);

    await msg.reply(line(`⚙️ *${sw.label}* is now *${isDisable ? 'OFF' : 'ON'}* for this group.`));
};

module.exports = {
    name: 'enable',
    aliases: ['disable'],
    category: 'group',
    description: 'Toggles per-group feature switches (e.g. .enable autodl). Run with no args for the menu. Group admins/owner only.',
    groupOnly: true,
    enabled: true,

    exec: runGcSwitch,
    execute: runGcSwitch
};
