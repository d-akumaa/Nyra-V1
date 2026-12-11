const { line } = require('../../utils/ui');
const { checkAdminStatus } = require('../../utils/adminCheck');
const { DEFAULTS, TEXT_MAX, sendGreeting } = require('../../utils/greetings');
const groupStore = require('../../services/groupStore');

const HELP = (cmd) =>
    `*Placeholders*\n` +
    `• @name — mentions the member\n` +
    `• @group — group name\n` +
    `• @desc — group description\n` +
    `• @count — member count\n` +
    `• @pp — member's profile picture (your text becomes its caption)\n\n` +
    `*Usage*\n` +
    `• \`.${cmd} on\` / \`.${cmd} off\`\n` +
    `• \`.${cmd} <your text>\` — set a custom message (text can go anywhere between placeholders, new lines are kept)\n` +
    `• \`.${cmd} test\` — preview it with you as the member\n` +
    `• \`.${cmd} reset\` — back to the default message\n\n` +
    `Example: \`.${cmd} @pp Hey @name, welcome to @group! Read the rules: @desc\``;

module.exports = {
    name: 'welcome',
    aliases: ['goodbye'],
    category: 'group',
    description: 'Welcome / goodbye messages: .welcome on|off|test|reset|<text> and the same for .goodbye. Placeholders: @name @group @desc @count @pp.',
    groupOnly: true,
    enabled: true,

    exec: async ({ sock, msg, commandName }) => {
        const adminState = await checkAdminStatus(sock, msg, { allowStaff: true, requireBotAdmin: false });
        if (!adminState) return;

        const kind = commandName === 'goodbye' ? 'goodbye' : 'welcome';
        const label = kind === 'goodbye' ? 'Goodbye' : 'Welcome';

        // Everything after the command word, with the admin's own line breaks/case kept.
        const raw = (msg.body || '').replace(/^\S+\s*/, '').trim();
        const word = raw.toLowerCase();
        const cfg = groupStore.getGreeting(msg.from, kind);

        if (!raw) {
            return await msg.reply(
                `👋 *${label} message:* ${cfg.enabled ? '✅ ON' : '❌ OFF'}\n` +
                `📝 *Text:* ${cfg.text ? 'custom' : 'default'}\n\n` +
                `${cfg.text ?? DEFAULTS[kind]}\n\n` +
                HELP(kind)
            );
        }

        if (word === 'on' || word === 'off') {
            groupStore.setGreeting(msg.from, kind, { enabled: word === 'on' });
            return await msg.reply(
                word === 'on'
                    ? `✅ ${label} messages are now *ON*.`
                    : `❌ ${label} messages are now *OFF*.`
            );
        }

        if (word === 'reset') {
            groupStore.setGreeting(msg.from, kind, { text: null });
            return await msg.reply(line(`🔄 ${label} message reset to the default.`));
        }

        if (word === 'test' || word === 'preview') {
            try {
                return await sendGreeting(sock, kind, msg.from, msg.senderRaw);
            } catch (err) {
                return await msg.reply(line(`(╥﹏╥) Couldn't send the preview: ${err.message}`));
            }
        }

        // Anything else is the new custom text.
        if (raw.length > TEXT_MAX) {
            return await msg.reply(line(`(￢_￢) That's too long — keep it under ${TEXT_MAX} characters.`));
        }
        groupStore.setGreeting(msg.from, kind, { text: raw, enabled: true });
        await msg.reply(
            `✅ Custom ${kind} message saved and turned *ON*.\n` +
            `Use \`.${kind} test\` to preview it.`
        );
    }
};
