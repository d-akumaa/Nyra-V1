const ui = require('../utils/ui');

const PIC_TIMEOUT_MS = 15000;

function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;
    if (!key) return undefined;
    if (!message) message = { conversation: msg.body || msg.text || '' };
    return { key, message };
}

const withTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { timeout: true })), ms))
]);

/** WhatsApp answers 401 (hidden) / 404 (none) when there is simply no picture to give. */
const statusOf = (err) => Number(err?.data ?? err?.output?.statusCode ?? err?.statusCode ?? 0);

/** "+234 801-234-5678", "(234) 801 2345678", "@2348012345678" -> "2348012345678" */
function digitsFrom(args) {
    let d = String(args || '').replace(/[^0-9]/g, '');
    if (d.startsWith('00')) d = d.slice(2); // 00234... -> 234...
    return d;
}

async function fetchPicture(sock, jid) {
    try {
        return await withTimeout(sock.profilePictureUrl(jid, 'image'), PIC_TIMEOUT_MS);
    } catch (err) {
        const s = statusOf(err);
        if (s === 401 || s === 403 || s === 404) return null;     // really no picture / hidden
        try {                                                      // slow or flaky: settle for the small one
            return await withTimeout(sock.profilePictureUrl(jid, 'preview'), PIC_TIMEOUT_MS);
        } catch (e2) {
            return null;
        }
    }
}

module.exports = {
    name: 'getpp',
    aliases: ['pp', 'profilepic'],
    category: 'utility',
    description: 'Fetches a user\'s WhatsApp profile picture (mention, reply, phone number with country code, or self).',
    ownerOnly: false,
    enabled: true,

    exec: async ({ sock, msg, args, remoteJid, PREFIX, prefix }) => {
        const targetJid = remoteJid || msg.from || msg.key?.remoteJid;
        const quoted = getSafeQuoted(msg);
        const react = (text) => (msg?.key ? sock.sendMessage(targetJid, { react: { text, key: msg.key } }).catch(() => {}) : null);
        const say = (content) => sock.sendMessage(targetJid, { text: content }, { quoted });

        const contextInfo = msg.message?.extendedTextMessage?.contextInfo || msg.raw?.message?.extendedTextMessage?.contextInfo;
        let userJid = '';
        let typedNumber = '';

        if (contextInfo?.mentionedJid?.length > 0) {
            userJid = contextInfo.mentionedJid[0];
        } else if (contextInfo?.participant) {
            userJid = contextInfo.participant;
        } else if (args && args.length) {
            typedNumber = digitsFrom(args.join(''));        // join ALL parts: "+234 801 234 5678"
            if (typedNumber.length < 7 || typedNumber.length > 15) {
                const p = PREFIX || prefix || '.';
                return say(ui.card({
                    title: 'Profile picture', mood: 'warn',
                    lines: [`(￢_￢) That doesn't look like a phone number.`, `❯ ${p}getpp 2348012345678`, `❯ ${p}getpp @mention  (or reply to someone)`],
                    hint: 'Include the country code, no leading 0'
                }));
            }
            if (/^0\d/.test(args.join('').replace(/[^0-9+]/g, '')) && !String(args.join('')).includes('+')) {
                // e.g. 0801..., a local number: we cannot guess the country
                const p = PREFIX || prefix || '.';
                return say(ui.card({
                    title: 'Profile picture', mood: 'warn',
                    lines: ['(￢_￢) That number starts with 0, so I can\'t tell the country.', `❯ ${p}getpp 2348012345678`],
                    hint: 'Use the full international number'
                }));
            }
        }

        if (!userJid && !typedNumber) {
            userJid = msg.key?.participant || msg.participant || targetJid;
        }

        react('⏳');

        // A typed number: ask WhatsApp for its real id (also fixes numbers that need a different form)
        if (typedNumber) {
            userJid = `${typedNumber}@s.whatsapp.net`;
            try {
                const res = await withTimeout(sock.onWhatsApp(typedNumber), 10000);
                const hit = Array.isArray(res) ? res[0] : null;
                if (hit && hit.exists === false) {
                    react('❌');
                    return say(ui.card({
                        title: 'Not found', mood: 'error',
                        lines: [`(╥﹏╥) *+${typedNumber}* isn't on WhatsApp.`],
                        hint: 'Check the number and country code'
                    }));
                }
                if (hit?.jid) userJid = hit.jid;
            } catch (err) { /* lookup failed: try the plain id anyway */ }
        }

        const ppUrl = await fetchPicture(sock, userJid);

        if (!ppUrl) {
            react('❌');
            return say(ui.card({
                title: 'Profile picture', mood: 'error',
                lines: [`(・_・;) No dice, @${userJid.split('@')[0]} has no profile pic, or their privacy settings are blocking it.`]
            }));
        }

        try {
            await sock.sendMessage(
                targetJid,
                {
                    image: { url: ppUrl },
                    caption: ui.card({ title: 'Profile picture', icon: '🖼️', rows: [['Target', `@${userJid.split('@')[0]}`]] }),
                    mentions: [userJid]
                },
                { quoted }
            );
            react('✅');
        } catch (err) {
            console.error('[getpp] send failed:', err.message);
            react('❌');
            say(ui.card({ title: 'Profile picture', mood: 'error', lines: ['(╥﹏╥) Found the picture but couldn\'t send it. Try again.'] }));
        }
    }
};
