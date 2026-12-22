require('dotenv').config();
const path = require('path');

/**
 * Parses comma-separated string from .env into a clean array of strings.
 */
function parseArrayEnv(envVar, fallback = []) {
    if (!envVar) return fallback;
    return envVar.split(',').map(item => item.trim()).filter(Boolean);
}

const config = {
    // Environment State
    env: process.env.NODE_ENV || 'development',
    isDev: (process.env.NODE_ENV || 'development') === 'development',

    // Identity
    botName: process.env.BOT_NAME || '𝚴𝚾𝚸𝚨:零',
    defaultPrefix: process.env.DEFAULT_PREFIX || '.',

    // Ownership & Security
    // Optional extra trusted numbers (digits, comma separated). The bot's own number is always the owner.
    owners: parseArrayEnv(process.env.BOT_OWNERS, []),

    // Dynamic Pairing Settings (Controlled via .env)
    // true / True / 1 / yes / on, with stray spaces or quotes tolerated
    usePairingCode: /^(true|1|yes|on)$/i.test(String(process.env.USE_PAIRING_CODE || '').trim().replace(/^['"]|['"]$/g, '').split('#')[0].trim()),
    phoneNumber: (process.env.BOT_PHONE_NUMBER || '').replace(/[^0-9]/g, ''),

    // File System Paths
    paths: {
        root: path.join(__dirname, '..'),
        sessions: path.join(__dirname, 'sessions'),
        data: path.join(__dirname, 'data'),
        logs: path.join(__dirname, 'logs'),
        temp: path.join(__dirname, 'temp'),
        assets: path.join(__dirname, 'assets')
    },

    // Logging settings
    logLevel: process.env.LOG_LEVEL || 'info',

    // Third-party API keys
    klipyApiKey: process.env.KLIPY_API_KEY || '',

    // Image-tool provider keys (rmbg / enhance). Each supports multiple
    // comma-separated keys (e.g. several free-tier accounts of the same
    // provider) — the plugin rotates through keys, then providers, in
    // order, falling through automatically when one is out of quota.
    imageProviders: {
        removebg: parseArrayEnv(process.env.REMOVEBG_API_KEYS),
        clipdrop: parseArrayEnv(process.env.CLIPDROP_API_KEYS),
        photoroom: parseArrayEnv(process.env.PHOTOROOM_API_KEYS),
        deepai: parseArrayEnv(process.env.DEEPAI_API_KEYS)
    }
};

/**
 * Validates critical configuration before letting the app start.
 */
function validateConfig() {
    // Nothing is required: the bot's own number is the owner. BOT_PHONE_NUMBER is only needed for pairing-code login.
}

validateConfig();

module.exports = config;
