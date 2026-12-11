const fs = require('fs');
const path = require('path');
const { getAllCommands, getCommand } = require('../handlers/commandHandler');
const config = require('../config');
const botState = require('../services/botState');
const ui = require('../utils/ui');
const { getUserRole } = require('../utils/permissions');

const LOCAL_IMAGE_PATH = path.join(__dirname, '../assets/menu.jpeg');

const CATEGORY_META = {
    general:    { icon: '🌐', label: 'General' },
    downloader: { icon: '⬇️', label: 'Downloads' },
    converter:  { icon: '🎨', label: 'Converter' },
    image:      { icon: '🖼️', label: 'Image' },
    anime:      { icon: '🌸', label: 'Anime' },
    fun:        { icon: '🎮', label: 'Fun' },
    ai:         { icon: '🤖', label: 'AI' },
    group:      { icon: '🛡️', label: 'Group' },
    utility:    { icon: '🧩', label: 'Utility' },
    tools:      { icon: '🔧', label: 'Tools' },
    owner:      { icon: '👑', label: 'Owner' }
};
const CATEGORY_ORDER = ['general', 'downloader', 'converter', 'image', 'anime', 'fun', 'ai', 'group', 'utility', 'tools', 'owner'];

const FACES = ['(￢‿￢)', '(˶ᵔ ᵕ ᵔ˶)', '(◕‿◕✿)', '(๑˃ᴗ˂)ﻭ', '٩(◕‿◕)۶', '(≧◡≦)'];
const ROW_WIDTH = 30; // characters of commands per line in the main menu

const meta = (key) => CATEGORY_META[key] || { icon: '✨', label: key.charAt(0).toUpperCase() + key.slice(1) };

function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;
    if (!key) return undefined;
    if (!message) message = { conversation: msg.body || msg.text || '' };
    return { key, message };
}

function greeting() {
    const h = new Date().getHours();
    if (h < 5) return 'ᴜᴘ ꜱᴏ ʟᴀᴛᴇ';
    if (h < 12) return 'ɢᴏᴏᴅ ᴍᴏʀɴɪɴɢ';
    if (h < 17) return 'ɢᴏᴏᴅ ᴀꜰᴛᴇʀɴᴏᴏɴ';
    if (h < 22) return 'ɢᴏᴏᴅ ᴇᴠᴇɴɪɴɢ';
    return 'ʟᴀᴛᴇ ɴɪɢʜᴛ ᴠɪʙᴇs';
}

function uptime() {
    const s = Math.floor(process.uptime());
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** Packs ".a · .b · .c" onto lines of about ROW_WIDTH characters. */
function packRows(names, prefix) {
    const rows = [];
    let cur = '';
    for (const n of names) {
        const item = `${prefix}${n}`;
        if (cur && (cur.length + 3 + item.length) > ROW_WIDTH) { rows.push(cur); cur = item; }
        else cur = cur ? `${cur} · ${item}` : item;
    }
    if (cur) rows.push(cur);
    return rows;
}

const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);

module.exports = {
    name: 'menu',
    aliases: ['help', 'h', 'cmds'],
    category: 'utility',
    description: 'Shows the command menu. ".menu <section>" opens one section, ".menu <command>" shows details.',
    ownerOnly: false,
    enabled: true,

    exec: async ({ sock, msg, args, remoteJid }) => {
        const targetJid = remoteJid || msg.from || msg.key?.remoteJid;
        const prefix = config.defaultPrefix || config.prefix || '.';
        const quoted = getSafeQuoted(msg);

        const sendMessage = async (content, withImage = false) => {
            if (sock && targetJid) {
                if (withImage && fs.existsSync(LOCAL_IMAGE_PATH)) {
                    try {
                        const imageBuffer = fs.readFileSync(LOCAL_IMAGE_PATH);
                        return await sock.sendMessage(targetJid, { image: imageBuffer, caption: content }, { quoted });
                    } catch (err) {
                        console.warn(`[MENU] Local image load failed (${err.message}). Falling back to text mode.`);
                    }
                }
                return await sock.sendMessage(targetJid, { text: content }, { quoted });
            }
            return await msg.reply(content);
        };

        // gather visible commands by section
        const commandsMap = getAllCommands();
        const unique = commandsMap ? Array.from(new Set(commandsMap.values())) : [];
        const visible = unique.filter(c => c.enabled && !c.hidden);
        const listedCount = visible.filter(c => (c.category || 'misc').toLowerCase() !== 'owner').length;
        const sections = {};
        for (const cmd of visible) {
            const cat = (cmd.category || 'misc').toLowerCase();
            (sections[cat] = sections[cat] || []).push(cmd);
        }
        for (const k of Object.keys(sections)) sections[k].sort((a, b) => a.name.localeCompare(b.name));
        const sectionKeys = Object.keys(sections).sort((a, b) => {
            const ia = CATEGORY_ORDER.indexOf(a), ib = CATEGORY_ORDER.indexOf(b);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
        });

        // The owner section is never listed in the main menu; ".menu owner" shows it, to the owner only.
        const isOwner = !!(msg?.key?.fromMe || getUserRole(msg?.sender) === 'OWNER');
        const publicKeys = sectionKeys.filter(k => k !== 'owner');

        // ── .menu <something>: a section, or one command
        if (args && args[0]) {
            const wanted = args[0].toLowerCase().replace(prefix, '');

            if (wanted === 'owner') {
                if (!isOwner) {
                    return await sendMessage(ui.card({ title: 'Owner only', mood: 'error', lines: ['(￢_￢) That section is for the owner only.'] }));
                }
            }

            const secKey = sectionKeys.find(k => k === wanted || meta(k).label.toLowerCase() === wanted);
            if (secKey) {
                const m = meta(secKey);
                const rows = sections[secKey].map(c => `${prefix}${c.name}  ─  ${clip(c.description || 'No description.', 46)}`);
                return await sendMessage(ui.card({
                    title: m.label, icon: m.icon, mood: 'info',
                    lines: rows,
                    hint: `${prefix}menu <command> for full details`
                }));
            }

            const cmd = getCommand(wanted);
            if (!cmd) {
                return await sendMessage(ui.card({
                    title: 'Not found', mood: 'warn',
                    lines: [`(・_・;) No record of "*${wanted}*" exists.`],
                    hint: `${prefix}menu for the full list`
                }));
            }
            const access = cmd.ownerOnly ? 'Owner only' : cmd.permission && cmd.permission !== 'USER'
                ? `${cmd.permission.replace('_', ' ')} and up` : 'Everyone';
            return await sendMessage(ui.card({
                title: cmd.name, icon: meta((cmd.category || 'misc').toLowerCase()).icon, mood: 'info',
                lines: [cmd.description || 'No description available.', ''],
                rows: [
                    ['Section', meta((cmd.category || 'misc').toLowerCase()).label],
                    ['Aliases', cmd.aliases?.length ? cmd.aliases.map(a => `${prefix}${a}`).join(' · ') : 'none'],
                    ['Access', access],
                    ['Where', cmd.groupOnly ? 'Groups only' : cmd.privateOnly ? 'DMs only' : 'Anywhere'],
                    ['Cooldown', `${cmd.cooldown || 3}s`]
                ]
            }));
        }

        // ── main menu
        if (!visible.length) {
            return await sendMessage(ui.card({ title: 'Empty', mood: 'warn', lines: ['No commands registered yet.'] }));
        }

        const botName = config.botName || '𝚴𝚾𝚸𝚨:零';
        const mode = (botState.getMode ? botState.getMode() : 'public').toUpperCase();
        const face = FACES[Math.floor(Math.random() * FACES.length)];

        const out = [];
        out.push(`✦ ${botName}`);
        out.push(`${greeting()}, *${msg.pushName || 'senpai'}* ${face}`);
        out.push('');
        out.push(`${ui.sc('prefix')} › ${prefix}   ${ui.sc('mode')} › ${mode}`);
        out.push(`${ui.sc('commands')} › ${listedCount}   ${ui.sc('uptime')} › ${uptime()}`);
        out.push(`${ui.sc('dev')} › ᴀᴋᴜᴍᴀ零`);

        for (const key of publicKeys) {
            const m = meta(key);
            const cmds = sections[key];
            out.push('');
            out.push(`${m.icon} ${ui.sc(m.label)} · ${cmds.length}`);
            for (const row of packRows(cmds.map(c => c.name), prefix)) out.push(row);
        }

        out.push('');
        out.push(`⌯⌲ ${prefix}menu <section> · ${prefix}menu <command>`);
        out.push('');
        out.push(ui.FOOTER);

        await sendMessage(out.join('\n'), true);
    }
};
