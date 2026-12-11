const { line, FOOTER } = require('../utils/ui');
const axios = require('axios');


const LANG_ALIASES = {
    english: 'en', spanish: 'es', french: 'fr', german: 'de', italian: 'it',
    portuguese: 'pt', russian: 'ru', japanese: 'ja', korean: 'ko',
    chinese: 'zh-CN', mandarin: 'zh-CN', cantonese: 'zh-TW', arabic: 'ar',
    hindi: 'hi', dutch: 'nl', turkish: 'tr', vietnamese: 'vi',
    indonesian: 'id', thai: 'th', polish: 'pl', swedish: 'sv', greek: 'el',
    hebrew: 'he', ukrainian: 'uk', filipino: 'tl', tagalog: 'tl',
    swahili: 'sw', yoruba: 'yo', igbo: 'ig', hausa: 'ha', urdu: 'ur',
    bengali: 'bn', persian: 'fa', farsi: 'fa', czech: 'cs', danish: 'da',
    finnish: 'fi', norwegian: 'no', romanian: 'ro', hungarian: 'hu',
    malay: 'ms', punjabi: 'pa', tamil: 'ta', telugu: 'te', gujarati: 'gu',
    marathi: 'mr', amharic: 'am', somali: 'so', zulu: 'zu', afrikaans: 'af'
};

const CODE_PATTERN = /^[a-z]{2}(-[A-Z]{2})?$/;

const LANG_NAMES_BY_CODE = Object.fromEntries(
    Object.entries(LANG_ALIASES).map(([name, code]) => [code, name])
);

function displayName(code) {
    const name = LANG_NAMES_BY_CODE[code];
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : code.toUpperCase();
}

const runTranslate = async ({ sock, msg, args, remoteJid, PREFIX, prefix }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const prefixStr = PREFIX || prefix || '.';

    if (!args || args.length === 0) {
        return await msg.reply(line(`(￢_￢) Specify a target language.\n▸ Usage: \`${prefixStr}translate english <text>\` or reply to a message with \`${prefixStr}translate japanese\``));
    }

    const langInput = args[0].toLowerCase();
    const targetLang = LANG_ALIASES[langInput] || (CODE_PATTERN.test(args[0]) ? args[0] : null);

    if (!targetLang) {
        return await msg.reply(line(`(・_・;) Don't recognize the language "${args[0]}". Use a full name (e.g. \`japanese\`, \`spanish\`) or a language code (e.g. \`ja\`, \`es\`).`));
    }

    let textToTranslate = args.slice(1).join(' ').trim();

    if (!textToTranslate && msg?.quoted?.body) {
        textToTranslate = msg.quoted.body.trim();
    }

    if (!textToTranslate) {
        return await msg.reply(line(`(￢_￢) Give me text to translate, or reply to a message containing text.`));
    }

    if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: "⏳", key: msg.key } }).catch(() => {});

    try {
        const res = await axios.get('https://translate.googleapis.com/translate_a/single', {
            params: { client: 'gtx', sl: 'auto', tl: targetLang, dt: 't', q: textToTranslate },
            timeout: 12000
        });

        const chunks = res.data?.[0];
        const translated = Array.isArray(chunks) ? chunks.map(c => c[0]).join('') : null;
        const detectedLang = res.data?.[2];

        if (!translated) throw new Error('Translation API returned no result');

        const fromLabel = detectedLang ? `${displayName(detectedLang)} → ` : '';
        const responseText = `『 ᴛʀᴀɴsʟᴀᴛɪᴏɴ (${fromLabel}${displayName(targetLang)}) 』\n───────────────\n▸ ${translated}\n───────────────\n\n${FOOTER}`;
        await msg.reply(responseText);

        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: "✅", key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('translate Plugin Error:', err.message || err);
        if (msg?.key?.id) await sock.sendMessage(chatJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
        await msg.reply(line('(╥﹏╥) Translation failed. Try again in a moment.'));
    }
};

module.exports = {
    name: 'translate',
    aliases: ['tr', 'trans'],
    command: ['translate', 'tr', 'trans'],
    category: 'tools',
    description: 'Translates text into a target language.',
    tool: {
        natural: true, needs: 'text',
        usage: 'translate <language> <text>',
        does: 'translates text into a language',
        keywords: ['translation', 'say in']
    },
    enabled: true,

    exec: async (ctx) => runTranslate(ctx),
    execute: async (ctx) => runTranslate(ctx)
};
