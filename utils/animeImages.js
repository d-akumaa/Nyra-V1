'use strict';
const axios = require('axios');

function isValidImageBuffer(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
    if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return true;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return true;
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return true;
    if (buf.toString('utf8', 0, 4) === 'RIFF' && buf.toString('utf8', 8, 12) === 'WEBP') return true;
    return false;
}

function shuffleArray(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

async function searchImageBuffer(prefix, term) {
    const searchQuery = `${prefix} ${term}`.trim();

    const searchApis = [
        `https://api.siputzx.my.id/api/s/pinterest?query=${encodeURIComponent(searchQuery)}`,
        `https://api.vreden.web.id/api/pinterest?query=${encodeURIComponent(searchQuery)}`,
        `https://api.ryzendesu.vip/api/search/pinterest?query=${encodeURIComponent(searchQuery)}`,
        `https://widipe.com/pinterest?text=${encodeURIComponent(searchQuery)}`
    ];

    let results = [];

    for (const searchUrl of searchApis) {
        try {
            const res = await axios.get(searchUrl, {
                timeout: 10000,
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36' }
            });
            const data = res.data;

            let rawList = [];
            if (Array.isArray(data)) rawList = data;
            else if (Array.isArray(data.result)) rawList = data.result;
            else if (Array.isArray(data.data)) rawList = data.data;
            else if (Array.isArray(data.results)) rawList = data.results;
            else if (Array.isArray(data.images)) rawList = data.images;
            else if (data.result && Array.isArray(data.result.images)) rawList = data.result.images;
            else if (data.result && Array.isArray(data.result.data)) rawList = data.result.data;

            if (rawList && rawList.length > 0) {
                results = rawList;
                break;
            }
        } catch (e) {
            continue;
        }
    }

    if (!results || results.length === 0) {
        throw new Error(`No results found for "${searchQuery}"`);
    }

    results = shuffleArray(results).slice(0, Math.min(results.length, 12));

    const isPinPage = (v) => typeof v === 'string' && /pinterest\.com\/pin\//i.test(v);
    const looksLikeImage = (v) => typeof v === 'string' && v.startsWith('http') && !isPinPage(v) &&
        (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(v) || v.includes('pinimg.com'));

    for (const item of results) {
        let imgUrl = null;
        if (typeof item === 'string') {
            imgUrl = item;
        } else {
            const candidates = [
                item.image, item.image_url, item.imageUrl, item.thumbnail,
                item.media, item.media_url, item.direct_link, item.direct_url, item.img,
                Array.isArray(item.images) ? item.images[0] : null,
                item.images && typeof item.images === 'object' ? Object.values(item.images).find(v => typeof v === 'string') : null
            ];
            imgUrl = candidates.find(v => looksLikeImage(v));

            if (!imgUrl) {
                imgUrl = Object.values(item).find(v => looksLikeImage(v));
            }
        }

        if (!imgUrl || typeof imgUrl !== 'string' || !imgUrl.startsWith('http')) continue;

        try {
            const imgRes = await axios.get(imgUrl, {
                responseType: 'arraybuffer',
                timeout: 10000,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36',
                    'Referer': 'https://www.pinterest.com/'
                }
            });

            const buffer = Buffer.from(imgRes.data);
            const contentType = imgRes.headers['content-type'] || '';

            if (contentType.includes('text') || contentType.includes('json') || !isValidImageBuffer(buffer)) {
                continue;
            }

            return buffer;
        } catch (e) {
            continue;
        }
    }

    throw new Error(`All image links for "${searchQuery}" were invalid or corrupted`);
}


module.exports = { isValidImageBuffer, shuffleArray, searchImageBuffer };
