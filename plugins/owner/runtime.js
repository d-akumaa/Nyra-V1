const os = require('os');

const FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零`;

function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;

    if (!key) return undefined;

    if (!message) {
        message = { conversation: msg.body || msg.text || "" };
    }

    return { key, message };
}

function formatUptime(seconds) {
    const d = Math.floor(seconds / (3600 * 24));
    const h = Math.floor((seconds % (3600 * 24)) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);

    let result = '';
    if (d > 0) result += `${d}d `;
    if (h > 0 || d > 0) result += `${h}h `;
    if (m > 0 || h > 0 || d > 0) result += `${m}m `;
    result += `${s}s`;
    return result.trim();
}

function formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

module.exports = {
    name: 'runtime',
    aliases: ['sys', 'stats', 'uptime'],
    category: 'owner',
    description: 'Shows bot uptime, Node.js version, platform, and system resource usage.',
    permission: 'MOD',
    enabled: true,

    exec: async ({ sock, msg, remoteJid }) => {
        const targetJid = remoteJid || msg.from || msg.key?.remoteJid;
        const quoted = getSafeQuoted(msg);

        const uptimeStr = formatUptime(process.uptime());
        const nodeVer = process.version;
        const platform = `${os.type()} (${os.release()} - ${os.arch()})`;
        const memoryUsage = formatBytes(process.memoryUsage().heapUsed);
        const totalMemory = formatBytes(os.totalmem());
        const freeMemory = formatBytes(os.freemem());
        const cpuCores = os.cpus().length;

        const text =
            `『 ʀᴜɴᴛɪᴍᴇ & sʏsᴛᴇᴍ 』\n` +
            `───────────────\n` +
            `▸ Uptime     : ${uptimeStr}\n` +
            `▸ Node.js    : ${nodeVer}\n` +
            `▸ Platform   : ${platform}\n` +
            `▸ CPU Cores  : ${cpuCores} Cores\n` +
            `▸ RAM Usage  : ${memoryUsage} / ${totalMemory}\n` +
            `▸ Free RAM   : ${freeMemory}\n` +
            `───────────────\n\n` +
            `${FOOTER}`;

        if (sock && targetJid) {
            await sock.sendMessage(targetJid, { text }, { quoted });
        } else if (msg.reply) {
            await msg.reply(text);
        }
    }
};
