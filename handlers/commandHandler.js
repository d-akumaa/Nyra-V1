const fs = require('fs');
const path = require('path');
const logger = require('../services/logger');
const config = require('../config');
const { checkCooldown } = require('../services/cooldowns');
const { hasPermission, getUserRole, isStaffOrGroupAdmin } = require('../utils/permissions');
const groupStore = require('../services/groupStore');
const { normalizeTool } = require('../utils/toolManifest');

const commands = new Map();
const aliases = new Map();
const commandFiles = new Map();

function getAllPluginFiles(dirPath, arrayOfFiles = []) {
    if (!fs.existsSync(dirPath)) return arrayOfFiles;
    const files = fs.readdirSync(dirPath);

    files.forEach((file) => {
        const fullPath = path.join(dirPath, file);
        if (fs.statSync(fullPath).isDirectory()) {
            arrayOfFiles = getAllPluginFiles(fullPath, arrayOfFiles);
        } else if (file.endsWith('.js')) {
            arrayOfFiles.push(fullPath);
        }
    });

    return arrayOfFiles;
}

/**
 * The one place a plugin module becomes a command. Used by BOTH the initial load and hot-reload, so a field can
 * never be present on one path and missing on the other (hot-reload used to drop `clearance`, which silently
 * opened restricted commands to everyone).
 */
function buildCmdData(plugin) {
    return {
        name: plugin.name.toLowerCase(),
        description: plugin.description || 'No description provided.',
        category: plugin.category || 'misc',
        aliases: Array.isArray(plugin.aliases) ? plugin.aliases.map(a => a.toLowerCase()) : [],
        cooldown: typeof plugin.cooldown === 'number' ? plugin.cooldown : 3,
        enabled: plugin.enabled !== false,
        disabledReason: plugin.disabledReason || null,
        permission: plugin.permission ? plugin.permission.toUpperCase() : (plugin.ownerOnly ? 'OWNER' : 'USER'),
        ownerOnly: !!plugin.ownerOnly,
        groupOnly: !!plugin.groupOnly,
        privateOnly: !!plugin.privateOnly,
        hidden: !!plugin.hidden,
        clearance: plugin.clearance ? String(plugin.clearance).toUpperCase() : null,
        clearanceOpen: !!plugin.clearanceOpen,   // lets a group switch the command on for everyone (.cmd on/off)
        tool: normalizeTool(plugin),             // natural-language manifest (null = prefix-only)
        exec: plugin.exec || plugin.execute
    };
}

/** Warn when a new command name/alias takes over a word another plugin already owns (the newer one wins). */
function warnCollisions(cmdData, filePath) {
    const prev = commands.get(cmdData.name);
    if (prev) logger.warn(`⚠️ Duplicate command name '${cmdData.name}': ${path.basename(commandFiles.get(cmdData.name) || '?')} is replaced by ${path.basename(filePath)}.`);
    for (const word of cmdData.aliases) {
        const owner = aliases.get(word) || (commands.has(word) ? word : null);
        if (owner && owner !== cmdData.name) logger.warn(`⚠️ Alias '${word}' of '${cmdData.name}' (${path.basename(filePath)}) was already taken by '${owner}'. '${cmdData.name}' wins.`);
    }
}

function loadPlugins() {
    commands.clear();
    aliases.clear();
    commandFiles.clear();

    const pluginsDir = path.resolve(__dirname, '..', 'plugins');
    logger.info(`🔍 Scanning plugins directory: ${pluginsDir}`);

    if (!fs.existsSync(pluginsDir)) {
        fs.mkdirSync(pluginsDir, { recursive: true });
        logger.info('⚠️ Created missing "plugins" directory. Please add your plugin files.');
        return;
    }

    const files = getAllPluginFiles(pluginsDir);
    logger.info(`📂 Found ${files.length} potential plugin file(s) on disk.`);

    let loadedCount = 0;

    for (const filePath of files) {
        try {
            delete require.cache[require.resolve(filePath)];
            const plugin = require(filePath);

            if (!plugin.name || (typeof plugin.exec !== 'function' && typeof plugin.execute !== 'function')) {
                logger.warn(`❌ Skipping invalid plugin at: ${filePath} (Missing 'name' or execution function)`);
                continue;
            }

            const cmdData = buildCmdData(plugin);

            warnCollisions(cmdData, filePath);
            commands.set(cmdData.name, cmdData);
            commandFiles.set(cmdData.name, filePath);

            if (cmdData.aliases.length > 0) {
                for (const alias of cmdData.aliases) {
                    aliases.set(alias, cmdData.name);
                }
            }

            logger.info(`    ✅ Loaded plugin: [${cmdData.name}] (Category: ${cmdData.category}, Permission: ${cmdData.permission}${cmdData.clearance ? `, Clearance: ${cmdData.clearance}` : ''})`);
            loadedCount++;
        } catch (err) {
            logger.error(`❌ Failed to load plugin at ${filePath}:`, err.message);
        }
    }

    logger.info(`⚡ Plugin Engine initialized: Loaded ${loadedCount} plugin(s) with ${aliases.size} alias(es).`);
}

function getCommand(cmdName) {
    if (!cmdName) return null;
    const targetName = cmdName.toLowerCase();
    const actualName = aliases.get(targetName) || targetName;
    return commands.get(actualName);
}

/**
 * Unified execution pipeline that enforces constraints, permissions, timeouts, and cancellation signals.
 */
async function executeCommand({ sock, msg, commandName, args, remoteJid, prefix, PREFIX, userIsOwner, dbData = {} }) {
    if (!commandName) return false;

    const cmd = getCommand(commandName);
    if (!cmd) return false;

    const chatJid = remoteJid || msg?.key?.remoteJid || msg?.from;
    const prefixStr = prefix || PREFIX || config.defaultPrefix || '.';
    const sender = msg?.sender || msg?.key?.participant || msg?.key?.remoteJid || '';

    // Resolve owner status if not directly provided
    let isOwner = userIsOwner;
    if (typeof isOwner !== 'boolean') {
        const senderNumber = sender.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        const ownerNumbers = (config.owners || []).map(num => String(num).replace(/[^0-9]/g, '')).filter(Boolean);
        isOwner = !!msg?.key?.fromMe || ownerNumbers.includes(senderNumber);
    }

    // 1. Check Enabled State
    if (!cmd.enabled) {
        if (chatJid) {
            const reasonText = cmd.disabledReason ? `\n*Reason:* ${cmd.disabledReason}` : '';
            await sock.sendMessage(chatJid, { text: `⚠️ This command is currently disabled.${reasonText}` }, { quoted: msg }).catch(() => {});
        }
        return true;
    }

    const isGroup = chatJid ? chatJid.endsWith('@g.us') : false;
    const isPrivate = !isGroup;

    // 2. Check Group / Private Constraints
    if (cmd.groupOnly && !isGroup) {
        await sock.sendMessage(chatJid, { text: '👥 This command can only be used in group chats.' }, { quoted: msg }).catch(() => {});
        return true;
    }

    if (cmd.privateOnly && !isPrivate) {
        await sock.sendMessage(chatJid, { text: '🔒 This command can only be used in private messages.' }, { quoted: msg }).catch(() => {});
        return true;
    }

    // 3. Check Multi-tier Permission Hierarchy
    const requiredRole = cmd.permission || (cmd.ownerOnly ? 'OWNER' : 'USER');
    if (requiredRole !== 'USER') {
        const allowed = hasPermission(sender, requiredRole, dbData);
        if (!allowed) {
            logger.warn(`[BLOCKED] Sender (${sender}) with role [${getUserRole(sender, dbData)}] attempted restricted command [${requiredRole}]: ${prefixStr}${cmd.name}`);
            await sock.sendMessage(chatJid, {
                text: `❌ Access Denied. This command requires *${requiredRole}* clearance.`
            }, { quoted: msg }).catch(() => {});
            return true;
        }
    }

    // 4. Check Cooldowns (Owners bypass cooldowns)
    if (!isOwner && cmd.cooldown > 0 && sender) {
        const remaining = checkCooldown(sender, cmd.name, cmd.cooldown);
        if (remaining > 0) {
            await sock.sendMessage(chatJid, {
                text: `⏳ Please wait *${remaining}s* before using *${prefixStr}${cmd.name}* again.`
            }, { quoted: msg }).catch(() => {});
            return true;
        }
    }

    // 5. Execution Pipeline with Timeout & AbortSignal
    const COMMAND_TIMEOUT_MS = 120000;
    const controller = new AbortController();
    let timeoutId;

    const parsedArgs = Array.isArray(args) ? args : (args ? String(args).split(' ') : []);
    const paramStr = parsedArgs.join(' ');

    try {
        const execPromise = cmd.exec({
            sock,
            msg,
            args: parsedArgs,
            param: paramStr,
            remoteJid: chatJid,
            command: commandName,
            commandName,
            PREFIX: prefixStr,
            prefix: prefixStr,
            isOwner,
            userRole: getUserRole(sender, dbData),
            getCommand,
            reloadPlugin,
            signal: controller.signal
        });

        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(() => {
                controller.abort();
                reject(new Error(`Command timed out after ${COMMAND_TIMEOUT_MS / 1000}s`));
            }, COMMAND_TIMEOUT_MS);
        });

        await Promise.race([execPromise, timeoutPromise]);
    } catch (err) {
        logger.error(`❌ Execution error in plugin '${cmd.name}':`, err);

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        }

        await sock.sendMessage(chatJid, {
            text: `❌ Something went wrong running *${prefixStr}${cmd.name}*. Please try again in a moment.`
        }, { quoted: msg }).catch(() => {});
    } finally {
        clearTimeout(timeoutId);
    }

    return true;
}

function reloadPlugin(cmdName) {
    const targetName = cmdName.toLowerCase();
    const actualName = aliases.get(targetName) || targetName;
    const filePath = commandFiles.get(actualName);

    if (!filePath || !fs.existsSync(filePath)) {
        return { success: false, message: `Command '${cmdName}' does not exist or file is missing.` };
    }

    try {
        const oldCmd = commands.get(actualName);
        if (oldCmd && oldCmd.aliases) {
            for (const alias of oldCmd.aliases) {
                aliases.delete(alias);
            }
        }

        delete require.cache[require.resolve(filePath)];
        const plugin = require(filePath);

        if (!plugin.name || (typeof plugin.exec !== 'function' && typeof plugin.execute !== 'function')) {
            return { success: false, message: `Reload failed: Plugin structure invalid.` };
        }

        const cmdData = buildCmdData(plugin);   // same builder as the initial load: keeps clearance + tool manifest

        commands.set(cmdData.name, cmdData);
        commandFiles.set(cmdData.name, filePath);

        if (cmdData.aliases.length > 0) {
            for (const alias of cmdData.aliases) {
                aliases.set(alias, cmdData.name);
            }
        }

        logger.info(`🔄 Hot-reloaded plugin: [${cmdData.name}]`);
        return { success: true, command: cmdData.name };

    } catch (err) {
        logger.error(`Error hot-reloading plugin '${cmdName}':`, err);
        return { success: false, message: err.message };
    }
}

function setPluginState(cmdName, state) {
    const targetName = cmdName.toLowerCase();
    const actualName = aliases.get(targetName) || targetName;
    const cmd = commands.get(actualName);

    if (!cmd) return false;
    cmd.enabled = Boolean(state);
    return true;
}

function getAllCommands() {
    return commands;
}

module.exports = {
    loadPlugins,
    getCommand,
    executeCommand,
    reloadPlugin,
    setPluginState,
    commands,
    aliases,
    getAllCommands,
    _buildCmdData: buildCmdData   // exposed for tests only
};
