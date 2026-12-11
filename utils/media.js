const logger = require('../services/logger');

/**
 * Downloads a file from a URL and returns a Buffer.
 * @param {string} url - Direct media URL
 * @returns {Promise<Buffer>}
 */
async function getBuffer(url) {
    try {
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const arrayBuffer = await response.arrayBuffer();
        return Buffer.from(arrayBuffer);
    } catch (err) {
        logger.error(`❌ Failed to fetch buffer from URL (${url}):`, err.message);
        throw err;
    }
}

module.exports = {
    getBuffer
};