const { line } = require('../utils/ui');
const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const WebP = require('node-webpmux');
const { bestMention } = require('../utils/jidResolver');


const FFMPEG_TIMEOUT_MS = 20000;
const FFMPEG_MAX_BUFFER = 1024 * 1024;
const PURR_BASE = 'https://api.purrbot.site/v2';
// nekos.best requires a properly formatted User-Agent: name/version (url).
const USER_AGENT = 'NYRA-WhatsApp-Bot/1.0 (+https://github.com/d-akumaa/NYRA--whatsapp)';

const REACTIONS = {
    airkiss: 'blows an air kiss to', angrystare: 'angrily stares at', bite: 'bites',
    bleh: 'sticks their tongue out at', blush: 'blushes at', brofist: 'brofists',
    celebrate: 'celebrates with', cheers: 'cheers with', clap: 'claps for',
    confused: 'is confused by', cool: 'looks cool in front of', cry: 'cries in front of',
    cuddle: 'cuddles', dance: 'dances with', drool: 'drools over',
    evillaugh: 'laughs evilly at', facepalm: 'facepalms at', handhold: 'holds hands with',
    happy: 'is happy with', headbang: 'headbangs with', hug: 'hugs',
    huh: 'is confused by', kiss: 'kisses', laugh: 'laughs at',
    lick: 'licks', love: 'loves', mad: 'is mad at',
    nervous: 'gets nervous around', no: 'says no to', nom: 'nibbles on',
    nosebleed: 'gets a nosebleed looking at', nuzzle: 'nuzzles', nyah: 'nyah~s at',
    pat: 'pats', peek: 'peeks at', pinch: 'pinches',
    poke: 'pokes', pout: 'pouts at', punch: 'punches',
    roll: 'rolls around with', run: 'runs from', sad: 'is sad because of',
    scared: 'is scared of', shout: 'shouts at', shrug: 'shrugs at',
    shy: 'gets shy around', sigh: 'sighs at', sing: 'sings to',
    sip: 'sips tea while side-eyeing', slap: 'slaps', sleep: 'falls asleep next to',
    slowclap: 'gives a slow clap for', smack: 'smacks', smile: 'smiles at',
    smug: 'smugs at', sneeze: 'sneezes on', sorry: 'apologizes to',
    stare: 'stares at', stop: 'tells to stop', surprised: 'is surprised by',
    sweat: 'sweats nervously near', thumbsup: 'gives a thumbs up to', tickle: 'tickles',
    tired: 'is tired because of', wave: 'waves at', wink: 'winks at',
    woah: 'is amazed by', yawn: 'yawns at', yay: 'cheers for',
    yes: 'says yes to',
    angry: 'is angry at', comfy: 'gets comfy with', fluff: 'fluffs their fur at',
    lay: 'lays down next to', tail: 'wags their tail at',
    baka: 'screams baka at', bonk: 'bonks', bored: 'is bored around',
    feed: 'feeds', handshake: 'shakes hands with', highfive: 'high-fives',
    kick: 'kicks', lurk: 'lurks around', nod: 'nods at', nope: 'says nope to',
    peck: 'pecks', shoot: 'shoots', tableflip: 'flips a table because of',
    think: 'thinks about', yeet: 'yeets'
};

const REACTION_EMOJIS = {
    airkiss: '😘', angrystare: '😠', bite: '😬', bleh: '😝', blush: '😊', brofist: '👊',
    celebrate: '🎉', cheers: '🥂', clap: '👏', confused: '😕', cool: '😎', cry: '😢',
    cuddle: '🥰', dance: '💃', drool: '🤤', evillaugh: '😈', facepalm: '🤦', handhold: '🤝',
    happy: '😄', headbang: '🤘', hug: '🤗', huh: '🤨', kiss: '😘', laugh: '😂',
    lick: '👅', love: '❤️', mad: '😡', nervous: '😰', no: '🙅', nom: '😋',
    nosebleed: '🩸', nuzzle: '🥺', nyah: '😺', pat: '🖐️', peek: '👀', pinch: '🤏',
    poke: '👉', pout: '😤', punch: '👊', roll: '🙄', run: '🏃', sad: '😞',
    scared: '😱', shout: '📣', shrug: '🤷', shy: '🙈', sigh: '😮‍💨', sing: '🎤',
    sip: '☕', slap: '👋', sleep: '😴', slowclap: '👏', smack: '🤚', smile: '😊',
    smug: '😏', sneeze: '🤧', sorry: '🙏', stare: '👀', stop: '✋', surprised: '😲',
    sweat: '😅', thumbsup: '👍', tickle: '🤭', tired: '🥱', wave: '👋', wink: '😉',
    woah: '😮', yawn: '🥱', yay: '🙌', yes: '👍',
    angry: '😠', comfy: '🛋️', fluff: '🐾', lay: '🛌', tail: '🐕',
    baka: '🙄', bonk: '🔨', bored: '😑', feed: '🍽️', handshake: '🤝', highfive: '🙏',
    kick: '🦵', lurk: '🕵️', nod: '🙂', nope: '🚫', peck: '💋', shoot: '🔫',
    tableflip: '🤯', think: '🤔', yeet: '🚀'
};

const OTAKU_WORDS = new Set([
    'airkiss', 'angrystare', 'bite', 'bleh', 'blush', 'brofist', 'celebrate', 'cheers', 'clap',
    'confused', 'cool', 'cry', 'cuddle', 'dance', 'drool', 'evillaugh', 'facepalm', 'handhold',
    'happy', 'headbang', 'hug', 'huh', 'kiss', 'laugh', 'lick', 'love', 'mad', 'nervous', 'no',
    'nom', 'nosebleed', 'nuzzle', 'nyah', 'pat', 'peek', 'pinch', 'poke', 'pout', 'punch', 'roll',
    'run', 'sad', 'scared', 'shout', 'shrug', 'shy', 'sigh', 'sing', 'sip', 'slap', 'sleep',
    'slowclap', 'smack', 'smile', 'smug', 'sneeze', 'sorry', 'stare', 'stop', 'surprised',
    'sweat', 'thumbsup', 'tickle', 'tired', 'wave', 'wink', 'woah', 'yawn', 'yay', 'yes'
]);

const PURR_WORDS = new Set([
    'bite', 'blush', 'cry', 'cuddle', 'dance', 'hug', 'kiss', 'lick', 'pat', 'poke',
    'pout', 'slap', 'smile', 'tickle',
    'angry', 'comfy', 'fluff', 'lay', 'tail'
]);

const NEKOBEST_WORDS = new Set([
    'baka', 'bonk', 'bored', 'feed', 'handshake', 'highfive', 'kick', 'lurk', 'nod',
    'nope', 'peck', 'shoot', 'tableflip', 'think', 'yeet'
]);

const REACTION_WORDS = Object.keys(REACTIONS);
const ALL_ALIASES = REACTION_WORDS.flatMap(w => [w, `${w}-s`]).concat(['reactlist', 'reactions']);


const SMALL_CAPS_MAP = {
    a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
    j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ',
    s: 'ꜱ', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ',
    '-': '-'
};
function toSmallCaps(str) {
    return str.split('').map(ch => SMALL_CAPS_MAP[ch] || ch).join('');
}

async function fetchOtakuGifUrl(reaction) {
    const res = await axios.get('https://api.otakugifs.xyz/gif', {
        params: { reaction, format: 'gif' },
        timeout: 12000,
        headers: { 'User-Agent': USER_AGENT }
    });
    const url = res.data?.url;
    if (!url) throw new Error('otakugifs returned no url');
    return url;
}

async function fetchPurrGifUrl(reaction) {
    const res = await axios.get(`${PURR_BASE}/img/sfw/${reaction}/gif`, {
        timeout: 12000,
        headers: { 'User-Agent': USER_AGENT }
    });
    const url = res.data?.link;
    if (!url || res.data?.error) throw new Error(res.data?.message || 'purrbot returned no link');
    return url;
}

async function fetchNekosBestGifUrl(reaction) {
    const res = await axios.get(`https://nekos.best/api/v2/${reaction}`, {
        timeout: 12000,
        headers: { 'User-Agent': USER_AGENT }
    });
    const url = res.data?.results?.[0]?.url;
    if (!url) throw new Error('nekos.best returned no url');
    return url;
}

const REACTION_SOURCES = {
    otaku: { words: OTAKU_WORDS, fetch: fetchOtakuGifUrl },
    purr: { words: PURR_WORDS, fetch: fetchPurrGifUrl },
    nekobest: { words: NEKOBEST_WORDS, fetch: fetchNekosBestGifUrl }
};

// ── Live reaction lists ────────────────────────────────────────────────────
// The hardcoded word sets above can drift as the APIs add/remove reactions.
// otakugifs and nekos.best publish their lists, so we read them (at load and
// every 6h) and use those instead; the static sets are only the fallback when
// a list can't be fetched. PurrBot has no list endpoint we rely on.
const DISCOVERY_TTL_MS = 6 * 60 * 60 * 1000;
const live = { at: 0, otaku: null, nekobest: null };

async function refreshLiveWords() {
    if (Date.now() - live.at < DISCOVERY_TTL_MS) return;
    live.at = Date.now(); // set first so failures don't cause a retry on every message

    const [otaku, neko] = await Promise.allSettled([
        axios.get('https://api.otakugifs.xyz/gif/allreactions', { timeout: 8000, headers: { 'User-Agent': USER_AGENT } }),
        axios.get('https://nekos.best/api/v2/endpoints', { timeout: 8000, headers: { 'User-Agent': USER_AGENT } })
    ]);

    if (otaku.status === 'fulfilled') {
        const d = otaku.value.data;
        const list = Array.isArray(d) ? d : d?.reactions;
        if (Array.isArray(list) && list.length) live.otaku = new Set(list.map(w => String(w).toLowerCase()));
    } else {
        console.error('[react] otakugifs list unavailable:', otaku.reason?.response?.status || otaku.reason?.message);
    }

    if (neko.status === 'fulfilled') {
        const d = neko.value.data;
        if (d && typeof d === 'object') {
            const gifs = Object.entries(d).filter(([, v]) => v?.format === 'gif').map(([k]) => k.toLowerCase());
            if (gifs.length) live.nekobest = new Set(gifs);
        }
    } else {
        console.error('[react] nekos.best list unavailable:', neko.reason?.response?.status || neko.reason?.message);
    }

    // Tell the owner which of our reactions no live source offers any more.
    const known = [live.otaku, live.nekobest].every(Boolean);
    if (known) {
        const orphaned = REACTION_WORDS.filter(w =>
            !live.otaku.has(w) && !live.nekobest.has(w) && !PURR_WORDS.has(w)
        );
        if (orphaned.length) console.warn('[react] no live source offers:', orphaned.join(', '));
    }
}

function wordsFor(key) {
    return live[key] || REACTION_SOURCES[key].words;
}

refreshLiveWords().catch(() => {});

async function fetchReactionGifUrl(reaction) {
    refreshLiveWords().catch(() => {}); // refresh in the background when stale

    const entries = Object.entries(REACTION_SOURCES);
    let candidates = entries.filter(([key]) => wordsFor(key).has(reaction));
    // If the live lists exclude it everywhere, still try the static sets rather than give up.
    if (!candidates.length) candidates = entries.filter(([, s]) => s.words.has(reaction));
    if (!candidates.length) throw new Error(`no source has reaction "${reaction}"`);

    const shuffled = candidates
        .map(c => ({ c, sort: Math.random() }))
        .sort((a, b) => a.sort - b.sort)
        .map(({ c }) => c);

    let lastErr;
    for (const [name, source] of shuffled) {
        try {
            return await source.fetch(reaction);
        } catch (e) {
            console.error(`[react] ${name} failed for "${reaction}": ${e.response?.status || ''} ${e.message}`);
            lastErr = e;
        }
    }
    throw lastErr;
}

async function downloadBuffer(url) {
    const { data } = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 20000,
        headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    return Buffer.from(data);
}

function cleanup(...files) {
    files.forEach(file => {
        if (file && fs.existsSync(file)) {
            try { fs.unlinkSync(file); } catch (e) {}
        }
    });
}

async function addMetadata(webpBuffer, packname, author, emoji) {
    try {
        const img = new WebP.Image();
        await img.load(webpBuffer);

        const json = {
            'sticker-pack-id': crypto.randomBytes(32).toString('hex'),
            'sticker-pack-name': packname,
            'sticker-pack-publisher': author,
            'emojis': [emoji || '💫']
        };

        const exifAttr = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
        const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8');
        let exif = Buffer.concat([exifAttr, jsonBuffer]);
        exif.writeUIntLE(jsonBuffer.length, 14, 4);

        img.exif = exif;
        return await img.save(null);
    } catch (e) {
        console.error('Metadata injection error:', e);
        return webpBuffer;
    }
}

function convertGifToWebpSticker(tempInput, tempOutput, isLow) {
    return new Promise((resolve, reject) => {
        const scaleSize = isLow ? '384' : '512';
        const fps = isLow ? '10' : '12';
        const duration = isLow ? '5' : '7';

        const vf = `scale=${scaleSize}:${scaleSize}:force_original_aspect_ratio=decrease,format=rgba,pad=${scaleSize}:${scaleSize}:(ow-iw)/2:(oh-ih)/2:color=#00000000,fps=${fps}`;
        const compression = isLow
            ? '-c:v libwebp -lossless 0 -q:v 25 -preset icon'
            : '-c:v libwebp -lossless 0 -q:v 55 -preset default';

        const cmd = `ffmpeg -i "${tempInput}" -t ${duration} -vf "${vf}" -loop 0 -an -vsync 0 ${compression} -y "${tempOutput}"`;

        exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, (err, stdout, stderr) => {
            if (err) return reject(new Error(stderr || err.message));
            resolve();
        });
    });
}

function convertGifToMp4(tempInput, tempOutput) {
    return new Promise((resolve, reject) => {
        const cmd = `ffmpeg -i "${tempInput}" -movflags faststart -pix_fmt yuv420p -vf "scale=trunc(iw/2)*2:trunc(ih/2)*2" -an -y "${tempOutput}"`;

        exec(cmd, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER }, (err, stdout, stderr) => {
            if (err) return reject(new Error(stderr || err.message));
            resolve();
        });
    });
}

function buildReactionList() {
    const sorted = [...REACTION_WORDS].sort();
    const displayWords = sorted.map(w => toSmallCaps(w));
    const maxLen = Math.max(...displayWords.map(w => w.length));

    const rows = [];
    for (let i = 0; i < displayWords.length; i += 2) {
        const left = `• ${displayWords[i]}`.padEnd(maxLen + 4);
        const right = displayWords[i + 1] ? `• ${displayWords[i + 1]}` : '';
        rows.push(`${left}${right}`);
    }

    return line(
        `💫 *ʀᴇᴀᴄᴛɪᴏɴ ᴄᴏᴍᴍᴀɴᴅs* (${sorted.length} ᴀᴠᴀɪʟᴀʙʟᴇ)\n\n` +
        rows.join('\n') +
        `\n\nᴜsᴀɢᴇ:\n` +
        `\`.hug @user\` or reply — sends a gif with caption\n` +
        `\`.hug-s\` — same reaction, sent as a sticker instead (no caption)`
    );
}

const runReaction = async ({ sock, msg, remoteJid, commandName, command }) => {
    const chatJid = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chatJid) return;

    const typed = (commandName || command || '').toLowerCase();

    if (typed === 'react' || typed === 'reactlist' || typed === 'reactions') {
        return await msg.reply(buildReactionList());
    }

    const stickerMode = typed.endsWith('-s');
    const reactionWord = stickerMode ? typed.slice(0, -2) : typed;

    if (!REACTIONS[reactionWord]) {
        return await msg.reply(line(`(￢_￢) Never heard of "${reactionWord}"...`));
    }

    // Mention people by the JID WhatsApp addressed them with (a LID in LID
    // groups) — that's the form the client turns into the profile name.
    // Resolved phone JIDs are only used to tell whether sender == target.
    const sender = bestMention(msg.senderRaw, msg.sender);
    const targetRaw = msg.quoted?.senderRaw || msg.mentionsRaw?.[0] || null;
    const targetResolved = msg.quoted?.sender || msg.mentions?.[0] || null;
    const target = targetRaw ? bestMention(targetRaw, targetResolved) : null;
    const isSelf = !target || target.jid === sender.jid || (targetResolved && targetResolved === msg.sender);

    if (msg?.key?.id) {
        await sock.sendMessage(chatJid, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    }

    const timestamp = Date.now();
    const tempInput = path.join(__dirname, `../temp_react_${timestamp}.gif`);
    const tempOutput = path.join(__dirname, `../temp_react_${timestamp}.${stickerMode ? 'webp' : 'mp4'}`);

    try {
        const gifUrl = await fetchReactionGifUrl(reactionWord);
        const buffer = await downloadBuffer(gifUrl);
        fs.writeFileSync(tempInput, buffer);

        if (stickerMode) {
            const { PACKNAME: packname, authorFor } = require('../utils/stickerMeta');
        const author = authorFor(msg);
            const emoji = REACTION_EMOJIS[reactionWord];

            await convertGifToWebpSticker(tempInput, tempOutput, false);
            let rawBuffer = fs.readFileSync(tempOutput);
            let finalBuffer = await addMetadata(rawBuffer, packname, author, emoji);

            if (finalBuffer.length > 1000000) {
                cleanup(tempOutput);
                await convertGifToWebpSticker(tempInput, tempOutput, true);
                rawBuffer = fs.readFileSync(tempOutput);
                finalBuffer = await addMetadata(rawBuffer, packname, author, emoji);
            }

            await msg.reply({ sticker: finalBuffer });
        } else {
            await convertGifToMp4(tempInput, tempOutput);
            const videoBuffer = fs.readFileSync(tempOutput);

            const mentions = [sender.jid];
            let captionText;

            if (isSelf) {
                captionText = `*${sender.tag}* ${REACTIONS[reactionWord]} themselves! 😂`;
            } else {
                captionText = `*${sender.tag}* ${REACTIONS[reactionWord]} *${target.tag}*`;
                mentions.push(target.jid);
            }

            await msg.reply({
                video: videoBuffer,
                gifPlayback: true,
                mimetype: 'video/mp4',
                caption: line(captionText),
                mentions
            });
        }

        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '✅', key: msg.key } }).catch(() => {});
        }
    } catch (err) {
        console.error(`reaction (${reactionWord}) error:`, err.response?.status || '', err.message || err);
        if (msg?.key?.id) {
            await sock.sendMessage(chatJid, { react: { text: '❌', key: msg.key } }).catch(() => {});
        }
        await msg.reply(line('(╥﹏╥) Couldn\'t fetch that reaction right now... try again in a moment?'));
    } finally {
        cleanup(tempInput, tempOutput);
    }
};

module.exports = {
    name: 'react',
    aliases: ALL_ALIASES,
    category: 'fun',
    description: 'Anime reaction gifs/stickers (hug, kiss, slap, pat, and 85+ more). Use .<word> for a gif, .<word>-s for a sticker. .reactlist shows all words.',
    cooldown: 5,
    enabled: true,

    exec: async (ctx) => runReaction(ctx),
    execute: async (ctx) => runReaction(ctx)
};
