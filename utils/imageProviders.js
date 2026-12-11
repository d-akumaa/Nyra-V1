const axios = require('axios');
const FormData = require('form-data');
const config = require('../config');
const logger = require('../services/logger');

/**
 * Generic runner: tries each { label, run } entry in order, moving to the
 * next on ANY failure (quota exhausted, invalid key, timeout, provider
 * outage — doesn't matter which). Returns the first successful Buffer.
 * Throws a combined error only if every entry failed.
 */
async function runChain(providers, buffer) {
    if (!providers.length) {
        throw new Error('No API keys configured for this tool. Add at least one provider key to your .env file.');
    }

    const failures = [];

    for (const { label, run } of providers) {
        try {
            const result = await run(buffer);
            if (result && result.length) return result;
            throw new Error('Empty response body');
        } catch (err) {
            const reason = err.response
                ? `HTTP ${err.response.status}${err.response.data ? ' - ' + safeStringify(err.response.data) : ''}`
                : (err.message || 'Unknown error');
            logger.warn(`[image-provider] ${label} failed, trying next: ${reason}`);
            failures.push(`${label}: ${reason}`);
        }
    }

    throw new Error(`All providers failed.\n${failures.join('\n')}`);
}

function safeStringify(data) {
    try {
        if (Buffer.isBuffer(data)) return data.toString('utf8').slice(0, 200);
        return JSON.stringify(data).slice(0, 200);
    } catch (_) {
        return '[unreadable response]';
    }
}

// ---------------------------------------------------------------------
// Background removal adapters
// ---------------------------------------------------------------------

async function removeBgDotCom(buffer, apiKey) {
    const formData = new FormData();
    formData.append('image_file', buffer, { filename: 'image.jpg' });
    formData.append('size', 'auto');

    const res = await axios.post('https://api.remove.bg/v1.0/removebg', formData, {
        headers: { ...formData.getHeaders(), 'X-Api-Key': apiKey },
        responseType: 'arraybuffer',
        timeout: 25000,
        validateStatus: () => true
    });

    if (res.status !== 200) throw makeHttpError(res);
    return Buffer.from(res.data);
}

async function clipdropRemoveBg(buffer, apiKey) {
    const formData = new FormData();
    formData.append('image_file', buffer, { filename: 'image.jpg' });

    const res = await axios.post('https://clipdrop-api.co/remove-background/v1', formData, {
        headers: { ...formData.getHeaders(), 'x-api-key': apiKey },
        responseType: 'arraybuffer',
        timeout: 25000,
        validateStatus: () => true
    });

    if (res.status !== 200) throw makeHttpError(res);
    return Buffer.from(res.data);
}

async function photoroomRemoveBg(buffer, apiKey) {
    const formData = new FormData();
    formData.append('image_file', buffer, { filename: 'image.jpg' });

    const res = await axios.post('https://sdk.photoroom.com/v1/segment', formData, {
        headers: { ...formData.getHeaders(), 'x-api-key': apiKey },
        responseType: 'arraybuffer',
        timeout: 25000,
        validateStatus: () => true
    });

    if (res.status !== 200) throw makeHttpError(res);
    return Buffer.from(res.data);
}

// ---------------------------------------------------------------------
// Upscale / enhance adapters
// ---------------------------------------------------------------------

async function clipdropUpscale(buffer, apiKey) {
    const formData = new FormData();
    formData.append('image_file', buffer, { filename: 'image.jpg' });

    const res = await axios.post(
        'https://clipdrop-api.co/image-upscaling/v1/upscale?target_width=2048&target_height=2048',
        formData,
        {
            headers: { ...formData.getHeaders(), 'x-api-key': apiKey },
            responseType: 'arraybuffer',
            timeout: 30000,
            validateStatus: () => true
        }
    );

    if (res.status !== 200) throw makeHttpError(res);
    return Buffer.from(res.data);
}

async function deepaiUpscale(buffer, apiKey) {
    const formData = new FormData();
    formData.append('image', buffer, { filename: 'image.jpg' });

    const res = await axios.post('https://api.deepai.org/api/torch-srgan', formData, {
        headers: { ...formData.getHeaders(), 'api-key': apiKey },
        timeout: 30000,
        validateStatus: () => true
    });

    if (res.status !== 200 || !res.data?.output_url) throw makeHttpError(res);

    // DeepAI returns a JSON pointer to the result — fetch the actual image bytes
    const imgRes = await axios.get(res.data.output_url, { responseType: 'arraybuffer', timeout: 20000 });
    return Buffer.from(imgRes.data);
}

function makeHttpError(res) {
    const err = new Error(`HTTP ${res.status}`);
    err.response = res;
    return err;
}

// ---------------------------------------------------------------------
// Public: build the ordered provider chain from whatever keys are configured
// ---------------------------------------------------------------------

function buildChain(providerDefs) {
    const providers = [];
    for (const { keys, label, run } of providerDefs) {
        (keys || []).forEach((key, i) => {
            providers.push({
                label: keys.length > 1 ? `${label} (#${i + 1})` : label,
                run: (buffer) => run(buffer, key)
            });
        });
    }
    return providers;
}

async function removeBackground(buffer) {
    const providers = buildChain([
        { keys: config.imageProviders.removebg, label: 'remove.bg', run: removeBgDotCom },
        { keys: config.imageProviders.clipdrop, label: 'ClipDrop', run: clipdropRemoveBg },
        { keys: config.imageProviders.photoroom, label: 'PhotoRoom', run: photoroomRemoveBg }
    ]);
    return runChain(providers, buffer);
}

async function upscaleImage(buffer) {
    const providers = buildChain([
        { keys: config.imageProviders.clipdrop, label: 'ClipDrop', run: clipdropUpscale },
        { keys: config.imageProviders.deepai, label: 'DeepAI', run: deepaiUpscale }
    ]);
    return runChain(providers, buffer);
}

module.exports = { removeBackground, upscaleImage };
