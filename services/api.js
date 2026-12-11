const axios = require('axios');
const logger = require('./logger');

// In-Memory Response Cache with TTL
const apiCache = new Map();
const DEFAULT_TTL = 5 * 60 * 1000; // 5 minutes cache expiration

class ApiService {
    constructor() {
        this.client = axios.create({
            timeout: 15000, // 15 seconds global timeout
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'application/json, text/plain, */*'
            }
        });
    }

    /**
     * Performs an HTTP GET request with built-in caching, automatic retries, and exponential backoff.
     * @param {string} url - Target URL
     * @param {Object} [config={}] - Axios config options (params, headers, retries)
     * @param {boolean} [useCache=true] - Whether to cache the response
     * @param {number} [ttl=300000] - Cache time-to-live in ms
     * @returns {Promise<any>} Response data
     */
    async get(url, config = {}, useCache = true, ttl = DEFAULT_TTL) {
        const cacheKey = url + JSON.stringify(config.params || {});
        const now = Date.now();

        // 1. Check Cache
        if (useCache && apiCache.has(cacheKey)) {
            const cached = apiCache.get(cacheKey);
            if (now < cached.expiresAt) {
                logger.info(`[API CACHE HIT] ${url}`);
                return cached.data;
            } else {
                apiCache.delete(cacheKey);
            }
        }

        // 2. Execute with Retry Logic
        const maxRetries = config.retries || 3;
        let attempt = 0;

        while (attempt < maxRetries) {
            try {
                attempt++;
                const response = await this.client.get(url, config);
                
                // Save to Cache
                if (useCache) {
                    apiCache.set(cacheKey, {
                        data: response.data,
                        expiresAt: now + ttl
                    });
                }

                return response.data;
            } catch (err) {
                logger.warn(`⚠️ API GET failed for ${url} (Attempt ${attempt}/${maxRetries}): ${err.message}`);
                
                if (attempt >= maxRetries) {
                    throw new Error(`API request failed after ${maxRetries} attempts: ${err.message}`);
                }

                // Exponential backoff delay (1s, 2s, 3s...)
                await new Promise(resolve => setTimeout(resolve, attempt * 1000));
            }
        }
    }

    /**
     * Performs an HTTP POST request with automatic retry logic.
     */
    async post(url, data = {}, config = {}) {
        const maxRetries = config.retries || 3;
        let attempt = 0;

        while (attempt < maxRetries) {
            try {
                attempt++;
                const response = await this.client.post(url, data, config);
                return response.data;
            } catch (err) {
                logger.warn(`⚠️ API POST failed for ${url} (Attempt ${attempt}/${maxRetries}): ${err.message}`);
                
                if (attempt >= maxRetries) {
                    throw new Error(`API POST request failed after ${maxRetries} attempts: ${err.message}`);
                }

                await new Promise(resolve => setTimeout(resolve, attempt * 1000));
            }
        }
    }

    /**
     * Clears the API response cache manually.
     */
    clearCache() {
        apiCache.clear();
        logger.info('🧹 API response cache cleared.');
    }
}

module.exports = new ApiService();
