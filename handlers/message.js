const config = require('../config');
const logger = require('../services/logger');
const botState = require('../services/botState');
const groupStore = require('../services/groupStore');
const { serializeMessage } = require('../utils/serialize');
const { detectDownloaderLink } = require('../utils/linkDetector');
const { getCommand, executeCommand } = require('./commandHandler');
const { isOwner, getUserRole, isStaffOrGroupAdmin, noteSelf } = require('../utils/permissions');
const { bestMention } = require('../utils/jidResolver');
const { resolvePendingConfirmation } = require('../utils/pendingConfirmations');
const { resolvePick } = require('../utils/pendingPicks');
const chatbot = require('../utils/chatbot');
const sleepSwitch = require('../plugins/group/sleep');

// Deduplication Cache per session socket
const sessionProcessedMessages = new Map();

// Group Metadata Cache (TTL: 3 minutes)
const metadataCache = new Map();
const METADATA_TTL = 3 * 60 * 1000;

// Periodic Pruning Routine: Sweep expired metadata every 5 minutes to prevent memory leaks
setInterval(() => {
    const now = Date.now();
    for (const [groupJid, entry] of metadataCache.entries()) {
        if (now - entry.timestamp > METADATA_TTL) {
            metadataCache.delete(groupJid);
        }
    }
}, 5 * 60 * 1000);

async function getCachedGroupMetadata(sock, groupJid) {
    const cached = metadataCache.get(groupJid);
    if (cached && (Date.now() - cached.timestamp < METADATA_TTL)) {
        return cached.data;
    }
    const data = await sock.groupMetadata(groupJid);
    metadataCache.set(groupJid, { data, timestamp: Date.now() });
    return data;
}

/**
 * Safely resolves participant JID and executes group participant removal
 */
async function executeKick(sock, senderJid, groupJid) {
    const metadata = await getCachedGroupMetadata(sock, groupJid);

    const botNum = sock.user.id.split('@')[0].split(':')[0];
    const botLid = sock.user.lid ? sock.user.lid.split('@')[0].split(':')[0] : null;

    const botParticipant = metadata.participants.find(p => {
        const pNum = p.id.split('@')[0].split(':')[0];
        return pNum === botNum || (botLid && pNum === botLid);
    });

    if (!botParticipant?.admin) {
        throw new Error('BOT_NOT_ADMIN');
    }

    const rawSenderNum = senderJid.split('@')[0].split(':')[0];
    const targetParticipant = metadata.participants.find(p => {
        const pNum = p.id.split('@')[0].split(':')[0];
        return pNum === rawSenderNum || p.id === senderJid;
    });

    if (!targetParticipant) {
        throw new Error('TARGET_NOT_IN_GROUP');
    }

    if (targetParticipant.admin) {
        throw new Error('TARGET_IS_ADMIN');
    }

    const resolvedKickJid = targetParticipant.id;
    logger.info(`[ANTILINK KICK] Group: ${groupJid} | Resolved Target JID: ${resolvedKickJid}`);

    return await sock.groupParticipantsUpdate(groupJid, [resolvedKickJid], 'remove');
}

async function handleMessages(sock, messageUpdate) {
    try {
        const { type, messages } = messageUpdate;
        if (type !== 'notify' && type !== 'append') return;
        if (!messages || !messages.length) return;

        noteSelf(sock);      // the bot's own number is the owner

        // Isolate deduplication cache per session socket
        const sessionId = sock.sessionId || 'main';
        if (!sessionProcessedMessages.has(sessionId)) {
            sessionProcessedMessages.set(sessionId, new Set());
        }
        const processedMessages = sessionProcessedMessages.get(sessionId);

        for (const rawMessage of messages) {
            if (!rawMessage.message) continue;

            const msg = await serializeMessage(sock, rawMessage);
            if (!msg) continue;

            // 🛑 1. SESSION-ISOLATED DEDUPLICATION CHECK
            if (msg.id) {
                if (processedMessages.has(msg.id)) continue;
                processedMessages.add(msg.id);
                setTimeout(() => processedMessages.delete(msg.id), 10000);
            }

            const isFromMe = msg.fromMe || rawMessage.key?.fromMe;
            const userIsOwner = isOwner(msg.sender) || isFromMe;

            // 🔁 1.5. PENDING CONFIRMATION CHECK (e.g. .purge waiting on y/n)
            // Runs before mute/antilink/mode gating on purpose — a muted or
            // mode-restricted user's y/n reply still needs to reach the
            // command that's waiting on it, not get silently eaten first.
            if (msg.body && resolvePendingConfirmation(msg.from, msg.sender, msg.body)) {
                continue;
            }

            // 🛡️ 2. PASSIVE GROUP MODERATION
            // Skips the owner, bot staff (MOD/SUPER_MOD) and WhatsApp group
            // admins. Staff are checked first (no network); group metadata is
            // only consulted when the message would actually be actioned.
            let moderationExempt = userIsOwner;
            if (msg.isGroup && !moderationExempt) {
                const waLinkRegexProbe = /(chat\.whatsapp\.com\/|wa\.me\/|whatsapp\.com\/)/i;
                const wouldAct =
                    groupStore.isMuted(msg.from, msg.sender) ||
                    (groupStore.getAntilink(msg.from) !== 'off' && waLinkRegexProbe.test(msg.body));

                const jids = [msg.sender, msg.senderRaw];
                if (getUserRole(msg.sender) !== 'USER') {
                    moderationExempt = true;
                } else if (wouldAct) {
                    const metadata = await getCachedGroupMetadata(sock, msg.from).catch(() => null);
                    const { exempt } = await isStaffOrGroupAdmin(sock, msg.from, jids, metadata || undefined);
                    moderationExempt = exempt;
                }
            }

            if (msg.isGroup && !moderationExempt) {
                // Auto-delete muted users
                if (groupStore.isMuted(msg.from, msg.sender)) {
                    try {
                        await sock.sendMessage(msg.from, { delete: msg.key });
                    } catch (e) {
                        logger.error('[MUTE] Failed to delete muted user message:', e);
                    }
                    continue; 
                }

                // WHATSAPP-ONLY ANTILINK PROTECTION
                const antilinkMode = groupStore.getAntilink(msg.from);
                const waLinkRegex = /(chat\.whatsapp\.com\/|wa\.me\/|whatsapp\.com\/)/i;

                if (antilinkMode !== 'off' && waLinkRegex.test(msg.body)) {
                    try {
                        await sock.sendMessage(msg.from, { delete: msg.key });

                        const senderMention = bestMention(msg.senderRaw, msg.sender);
                        const rawSenderNum = senderMention.tag.slice(1);

                        if (antilinkMode === 'warn') {
                            const warnCount = groupStore.addWarning(msg.from, msg.sender);
                            groupStore.logAction(msg.from, {
                                action: 'warn', by: 'antilink', target: msg.sender,
                                reason: 'WhatsApp link', count: warnCount
                            });

                            if (warnCount >= 3) {
                                groupStore.resetWarnings(msg.from, msg.sender);
                                
                                try {
                                    await executeKick(sock, msg.senderRaw, msg.from);
                                    groupStore.logAction(msg.from, {
                                        action: 'remove', by: 'antilink', target: msg.sender,
                                        reason: `WhatsApp link (${antilinkMode})`
                                    });
                                    await sock.sendMessage(msg.from, {
                                        text: `🚫 @${rawSenderNum} reached **3/3 warnings** and was kicked for sending WhatsApp links!`,
                                        mentions: [senderMention.jid]
                                    });
                                } catch (kickErr) {
                                    if (kickErr.message === 'BOT_NOT_ADMIN') {
                                        await sock.sendMessage(msg.from, {
                                            text: `⚠️ @${rawSenderNum} reached **3/3 warnings**, but I am not an Admin in this group!`,
                                            mentions: [senderMention.jid]
                                        });
                                    } else if (kickErr.message === 'TARGET_IS_ADMIN') {
                                        await sock.sendMessage(msg.from, {
                                            text: `⚠️ @${rawSenderNum} reached **3/3 warnings**, but I cannot kick an Admin!`,
                                            mentions: [senderMention.jid]
                                        });
                                    } else {
                                        logger.error('[ANTILINK KICK FAILED]', kickErr);
                                        await sock.sendMessage(msg.from, {
                                            text: `⚠️ @${rawSenderNum} reached **3/3 warnings**, but I couldn't remove them.`,
                                            mentions: [senderMention.jid]
                                        });
                                    }
                                }
                            } else {
                                await sock.sendMessage(msg.from, {
                                    text: `⚠️ @${rawSenderNum}, WhatsApp links are strictly prohibited!\n\n🔰 **Warning:** ${warnCount}/3`,
                                    mentions: [senderMention.jid]
                                });
                            }
                        } else if (antilinkMode === 'kick') {
                            try {
                                await executeKick(sock, msg.senderRaw, msg.from);
                                    groupStore.logAction(msg.from, {
                                        action: 'remove', by: 'antilink', target: msg.sender,
                                        reason: `WhatsApp link (${antilinkMode})`
                                    });
                                await sock.sendMessage(msg.from, {
                                    text: `🚫 Removed @${rawSenderNum} for posting a WhatsApp link.`,
                                    mentions: [senderMention.jid]
                                });
                            } catch (kickErr) {
                                if (kickErr.message === 'BOT_NOT_ADMIN') {
                                    await sock.sendMessage(msg.from, {
                                        text: `⚠️ I need Admin privileges to remove @${rawSenderNum}!`,
                                        mentions: [senderMention.jid]
                                    });
                                } else if (kickErr.message === 'TARGET_IS_ADMIN') {
                                    await sock.sendMessage(msg.from, {
                                        text: `⚠️ Cannot remove @${rawSenderNum} because they are a group Admin!`,
                                        mentions: [senderMention.jid]
                                    });
                                } else {
                                    logger.error('[ANTILINK KICK FAILED]', kickErr);
                                    await sock.sendMessage(msg.from, {
                                        text: `⚠️ Could not remove @${rawSenderNum}.`,
                                        mentions: [senderMention.jid]
                                    });
                                }
                            }
                        }
                        continue;
                    } catch (e) {
                        logger.error('[ANTILINK] Failed to enforce antilink:', e);
                    }
                }
            }

            // 🔒 3. MODE CHECK
            // Private mode: only the owner (the bot's own number) is served. Public mode: everyone,
            // while OWNER-tier commands still need the owner.
            const currentMode = botState.getMode ? botState.getMode() : 'public';
            const senderRole = isFromMe ? 'OWNER' : getUserRole(msg.sender);

            if (currentMode === 'private' && senderRole === 'USER') {
                continue;
            }

            // 😴 3.6. SLEEP / SLUMBER SWITCHES
            // Bare words ("sleep", "arise", "wake up", "slumber", "awaken") flip the bot
            // off/on for this group or for every group; allowed senders only, silent for
            // everyone else. Then, while this group is asleep (or the whole bot is in
            // slumber), plain users are ignored outright: no commands, no auto-download,
            // no chatbot, no sticker collector. Bot staff still get through, and the
            // control commands themselves pass so group admins can wake the group.
            if (msg.body) {
                const handled = await sleepSwitch.handleNoPrefix(sock, msg, { role: senderRole, isFromMe })
                    .catch(err => { logger.error(`[${sessionId}] sleep switch failed:`, err); return false; });
                if (handled) continue;
            }
            if (msg.isGroup && senderRole === 'USER' && sleepSwitch.isSilenced(msg.from)) {
                const gatePrefix = sock.prefix || config.defaultPrefix || '.';
                if (!sleepSwitch.isControlCommand(msg.body, gatePrefix)) continue;
            }

            // 🔗 3.5. NO-PREFIX LINK AUTO-DOWNLOAD
            // Bare links to known downloader sites (Twitter/X, Pinterest, Instagram,
            // TikTok, Facebook, MediaFire, Snapchat, Spotify, Reddit) trigger the
            // matching downloader plugin directly — no command prefix needed.
            // DMs: always on. Groups: opt-in per group via `.dl on` (groupStore).
            // Runs BEFORE the prefix check so it also catches a link sent inside
            // a message that happens to start with the prefix but isn't a real
            // command (e.g. ".check this out https://twitter.com/...").
            if (!isFromMe && msg.body) {
                const autoDlActive = msg.isGroup ? groupStore.getAutoDownload(msg.from) : true;

                // .x-s auto: Twitter/X links become stickers by themselves. Only when auto-download is OFF
                // (auto-download would otherwise grab the same link).
                if (!autoDlActive && msg.isGroup && groupStore.getXsAuto(msg.from)) {
                    const xl = detectDownloaderLink(msg.body);
                    if (xl && xl.commandName === 'twitter' && getCommand('x-s')) {
                        if (bannedEntry) {
                            await notifyBanned(msg, bannedEntry);
                            continue;
                        }
                        logger.info(`[${sessionId}] [XS-AUTO] ${msg.pushName} posted a Twitter/X link`);
                        executeCommand({
                            sock, msg, commandName: 'x-s', args: [xl.url], remoteJid: msg.from,
                            prefix: config.defaultPrefix || '.', userIsOwner
                        }).catch(err => logger.error(`[${sessionId}] x-s auto failed:`, err));
                        continue;
                    }
                }

                if (autoDlActive) {
                    const linkMatch = detectDownloaderLink(msg.body);

                    if (linkMatch) {
                        const cmd = getCommand(linkMatch.commandName);

                        if (cmd) {
                            logger.info(`[${sessionId}] [AUTO-DL] ${msg.pushName} triggered '${linkMatch.commandName}' via no-prefix link`);

                            executeCommand({
                                sock,
                                msg,
                                commandName: linkMatch.commandName,
                                args: [linkMatch.url],
                                remoteJid: msg.from,
                                prefix: config.defaultPrefix || '.',
                                userIsOwner
                            }).catch(err => {
                                logger.error(`[${sessionId}] Unhandled failure during auto-download of '${linkMatch.commandName}':`, err);
                            });

                            continue;
                        }
                    }
                }
            }

            // 🔢 3.9. NUMBER-REPLY PICKS (e.g. replying "3" to a .video search list)
            if (msg.body && msg.quoted?.id) {
                const pick = resolvePick(msg.from, msg.quoted.id, [msg.sender, msg.senderRaw], msg.body);
                if (pick) {
                    if (!pick.ok) {
                        await msg.reply(`(￢_￢) Pick a number from 1 to ${pick.count}.`).catch(() => {});
                        continue;
                    }
                    Promise.resolve(pick.onPick(pick.n, msg)).catch(err => {
                        logger.error(`[${sessionId}] Number-pick handler failed:`, err);
                    });
                    continue;
                }
            }

            // 🧩 3.9 STICKER COLLECTOR (.spm): stickers have no body, so grab them before the prefix check
            if (msg.message?.stickerMessage) {
                try {
                    const spm = require('../plugins/spm');
                    if (spm.collect && await spm.collect(sock, msg)) continue;
                } catch (err) {
                    logger.error(`[${sessionId}] spm collector failed:`, err);
                }
            }

            // 🖼️ 3.95 AUTO STICKER (.s auto / .spm auto): images have no command, so turn them into stickers before the prefix check
            if (msg.message?.imageMessage) {
                try {
                    const stickerPlugin = require('../plugins/sticker');
                    if (stickerPlugin.autoHandle && stickerPlugin.autoHandle(sock, msg, sock.prefix || config.defaultPrefix || '.')) continue;
                } catch (err) {
                    logger.error(`[${sessionId}] auto sticker failed:`, err);
                }
            }

            // ⚙️ 4. PREFIX CHECK
            const prefix = sock.prefix || config.defaultPrefix || '.';
            
            if (!msg.body || !msg.body.startsWith(prefix)) {
                // 🤖 chat personalities. Groups: Nyra is on by default; replies to a persona's messages or her name
                // opening a message reach her (utils/chatbot). DMs: see utils/chatbot (self-chat always, strangers only in public mode).
                if ((msg.body || msg.isMedia)) {
                    const consumed = await chatbot.handle(sock, msg, {
                        isOwner: userIsOwner,
                        isFromMe
                    }).catch(err => { logger.error(`[${sessionId}] chatbot failed:`, err); return false; });
                    if (consumed) continue;
                }
                if (msg.body && !isFromMe) {
                    logger.info(`[${sessionId}] [MSG-IGNORED] (${msg.pushName}): ${msg.body.slice(0, 40)} (Expected prefix: '${prefix}')`);
                }
                continue;
            }

            // 🚀 5. COMMAND DISPATCHER
            const fullCommand = msg.body.slice(prefix.length).trim().split(/ +/);
            const commandName = fullCommand.shift()?.toLowerCase();
            const args = fullCommand;

            if (!commandName) continue;

            const cmd = getCommand(commandName);
            if (!cmd) {
                logger.warn(`[UNKNOWN COMMAND] User typed '${prefix}${commandName}' on [${sessionId}] but no plugin matched.`);
                continue;
            }


            logger.info(`[${sessionId}] [EXEC] ${msg.pushName} ran: ${prefix}${cmd.name} (Category: ${cmd.category} | Mode: ${currentMode})`);

            // Delegate execution to centralized executeCommand pipeline asynchronously
            executeCommand({
                sock,
                msg,
                commandName,
                args,
                remoteJid: msg.from,
                prefix,
                userIsOwner
            }).catch(err => {
                logger.error(`[${sessionId}] Unhandled failure during execution of '${commandName}':`, err);
            });
        }
    } catch (err) {
        logger.error('Error in message handler:', err);
    }
}

module.exports = handleMessages;
