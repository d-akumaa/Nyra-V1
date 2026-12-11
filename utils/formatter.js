/**
 * WhatsApp Text Formatting Helpers
 */
const formatter = {
    bold: (text) => `*${text}*`,
    italic: (text) => `_${text}_`,
    strikethrough: (text) => `~${text}~`,
    code: (text) => `\`${text}\``,
    codeBlock: (text) => `\`\`\`\n${text}\n\`\`\``,
    quote: (text) => text.split('\n').map(line => `> ${line}`).join('\n')
};

module.exports = formatter;