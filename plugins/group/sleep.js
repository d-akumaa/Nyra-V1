const { line } = require('../../utils/ui');
const groupStore = require('../../services/groupStore');
const { getUserRole } = require('../../utils/permissions');
const config = require('../../config');


/**
 * Bot on/off switches.
 *
 *   sleep / arise (or "wake up")  -> this group only.
 *   slumber / awaken              -> every group.
 *   Every switch (and the status view) is OWNER ONLY. Everyone else is ignored or refused.
 *
 * Each works as a bare message with no prefix, like the chatbot names. The bare form
 * only counts when the WHOLE message is that word, and it is ignored (no reply) unless
 * the sender is allowed to use it. "sleep status" / "slumber status" show the state.
 *
 * NOTE: ".sleep" with a prefix is the reaction GIF in plugins/react.js (it registers
 * every reaction word as an alias, and aliases win), so "sleep" and "sleep status" are
 * intentionally prefix-free. The other words also work with a prefix (.arise, .slumber,
 * .awaken, .wake, .wakeup).
 *
 * While asleep, handlers/message.js ignores everyone except bot staff, so staff can
 * still run commands. Group admins who aren't staff can still wake the group. DMs are
 * never affected (use .dm for those).
 */

// typed command name -> [scope, action]
const COMMANDS = {
    arise: ['group', 'wake'],
    wake: ['group', 'wake'],
    wakeup: ['group', 'wake'],
    slumber: ['global', 'sleep'],
    awaken: ['global', 'wake']
};

// whole-message phrases (lowercased, punctuation stripped) -> [scope, action]
const PHRASES = {
    'sleep': ['group', 'sleep'],
    'arise': ['group', 'wake'],
    'wake up': ['group', 'wake'],
    'wakeup': ['group', 'wake'],
    'slumber': ['global', 'sleep'],
    'awaken': ['global', 'wake'],
    'sleep status': ['status'],
    'slumber status': ['status'],
    'awaken status': ['status'],
    'arise status': ['status']
};

function matchPhrase(text) {
    if (!text || text.length > 30) return null;
    const t = String(text).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    return PHRASES[t] || null;
}

/** True when a group should be ignored (asleep itself, or bot-wide slumber). */
function isSilenced(groupJid) {
    return groupStore.isGlobalSlumber() || groupStore.isAsleep(groupJid);
}

/** True for a prefixed control command like ".arise" (so it can pass the sleep gate). */
function isControlCommand(body, prefix) {
    if (!body || !body.startsWith(prefix)) return false;
    const name = body.slice(prefix.length).trim().split(/\s+/)[0]?.toLowerCase();
    return !!COMMANDS[name]; // "sleep" is not in here on purpose: .sleep is the reaction GIF
}

function statusText(msg, pref) {
    return line([
        '🛏️ *Sleep status*',
        `Global slumber: ${groupStore.isGlobalSlumber() ? '🌙 ON (asleep in all groups)' : '☀️ off'}`,
        msg.isGroup ? `This group: ${groupStore.isAsleep(msg.from) ? '😴 asleep' : '☀️ awake'}` : null,
        `Groups put to sleep individually: ${groupStore.countAsleep()}`,
        '',
        'Say these with no prefix:',
        '*sleep* / *arise* — this group (owner only)',
        '*slumber* / *awaken* — all groups (owner only)',
        '*sleep status* — this message',
        `(${pref}sleep is the reaction GIF, so it stays prefix-free.)`
    ].filter(x => x !== null).join('\n'));
}

/** Owner only: the bot's own account or a configured owner. Everyone else (mods, admins) is refused. */
async function allowed(sock, msg, scope, role, isFromMe) {
    return !!(isFromMe || role === 'OWNER');
}

/**
 * Applies the switch. `quiet` (bare-word form) suppresses refusals and "already"
 * notices, so ordinary chat containing the word never gets a reply.
 * Returns true if the message was a control request that we dealt with.
 */
async function apply({ sock, msg, scope, action, role, isFromMe, quiet }) {
    const reply = (text) => msg.reply(line(text)).catch(() => {});

    if (scope === 'group' && !msg.isGroup) {
        if (!quiet) await reply('(・_・;) That one is for groups. Use *slumber* / *awaken* for the whole bot.');
        return !quiet;
    }

    if (!(await allowed(sock, msg, scope, role, isFromMe))) {
        if (!quiet) {
            await reply(scope === 'global'
                ? '❌ Only the bot owner can do that.'
                : '❌ Only the bot owner can do that.');
        }
        return !quiet;
    }

    if (scope === 'group') {
        const jid = msg.from;
        if (action === 'sleep') {
            if (groupStore.isAsleep(jid)) { if (!quiet) await reply('😴 Already asleep in this group.'); return true; }
            groupStore.setAsleep(jid, true);
            await reply('😴 *Zzz...* I\'m asleep in this group. I\'ll ignore everyone except bot staff.\nAdmins: say *arise* to wake me.');
        } else {
            const had = groupStore.isAsleep(jid);
            const slumbering = groupStore.isGlobalSlumber();
            if (had) groupStore.setAsleep(jid, false);
            if (slumbering) {
                await reply(`${had ? '☀️ This group is switched back on, but ' : '🌙 '}I'm in *global slumber* right now, so I'm still asleep everywhere.\nThe owner or a super mod must say *awaken*.`);
            } else if (had) {
                await reply('☀️ *Arise!* I\'m awake again in this group.');
            } else if (!quiet) {
                await reply('☀️ I\'m already awake here.');
            }
        }
        return true;
    }

    // global
    if (action === 'sleep') {
        if (groupStore.isGlobalSlumber()) { if (!quiet) await reply('🌙 Already in global slumber.'); return true; }
        groupStore.setGlobalSlumber(true);
        await reply('🌙 *Slumber.* I\'m asleep in ALL groups (DMs are unaffected). Bot staff can still use me.\nSay *awaken* to wake me everywhere.');
    } else {
        if (!groupStore.isGlobalSlumber()) { if (!quiet) await reply('🌅 I\'m not in global slumber.'); return true; }
        groupStore.setGlobalSlumber(false);
        const still = groupStore.countAsleep();
        await reply('🌅 *Awakened.* I\'m back in every group.' +
            (still ? `\n(${still} group${still > 1 ? 's were' : ' was'} put to sleep individually and ${still > 1 ? 'stay' : 'stays'} asleep. Say *arise* there.)` : ''));
    }
    return true;
}

/** Called from handlers/message.js for non-prefixed messages. Returns true if consumed. */
async function handleNoPrefix(sock, msg, { role, isFromMe }) {
    const hit = matchPhrase(msg.body);
    if (!hit) return false;
    if (hit[0] === 'status') {
        // read-only, but same rule as the switches: silent unless the owner asks
        const ok = await allowed(sock, msg, 'group', role, isFromMe);
        if (!ok) return false;
        await msg.reply(statusText(msg, sock?.prefix || config.defaultPrefix || '.')).catch(() => {});
        return true;
    }
    return apply({ sock, msg, scope: hit[0], action: hit[1], role, isFromMe, quiet: true });
}

async function run({ sock, msg, args, commandName, PREFIX, prefix }) {
    const hit = COMMANDS[String(commandName || '').toLowerCase()];
    if (!hit) return;
    const pref = PREFIX || prefix || '.';

    const isFromMe = !!(msg.fromMe || msg.key?.fromMe);
    const role = isFromMe ? 'OWNER' : getUserRole(msg.sender);

    if (String(args?.[0] || '').toLowerCase() === 'status') {
        if (!(await allowed(sock, msg, 'group', role, isFromMe))) return msg.reply(line('❌ Only the bot owner can do that.')).catch(() => {});
        return msg.reply(statusText(msg, pref));
    }
    return apply({ sock, msg, scope: hit[0], action: hit[1], role, isFromMe, quiet: false });
}

module.exports = {
    name: 'arise',
    aliases: ['wake', 'wakeup', 'slumber', 'awaken'],
    category: 'group',
    description: 'Bot on/off. OWNER ONLY. Say (no prefix): sleep / arise = this group; slumber / awaken = all groups; "sleep status" = state. .arise/.slumber/.awaken also work with a prefix.',
    enabled: true,

    exec: run,
    execute: run,

    handleNoPrefix,
    isSilenced,
    isControlCommand
};
