const { line } = require('../utils/ui');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebP = require('node-webpmux');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');


const { authorFor } = require('../utils/stickerMeta');
const MIN_FOR_PACK = 3;            // same minimum as .tg
const MAX_PER_PACK = 60;           // WhatsApp pack limit
const MAX_STATIC_BYTES = 100_000;  // WhatsApp per-sticker limits inside a pack
const MAX_ANIM_BYTES = 500_000;
const SESSION_TTL_MS = 10 * 60 * 1000; // idle sessions are dropped after 10 min

// Native "View sticker pack" sender lives in sp.js, reused exactly like tg.js does.
let SP = null;
try {
    const internals = require('./sp')._internals;
    if (internals?.sendNativePack) SP = internals;
} catch (e) {
    console.error('[SPM] could not load native pack sender from sp.js:', e.message);
}

// `${chat}|${senderDigits}` -> { name, stickers[], hashes:Set, sock, chat, at, timer, building }
const sessions = new Map();

const digits = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const keyOf = (chat, sender) => `${chat}|${digits(sender)}`;

function getSafeQuoted(msg) {
    if (!msg) return undefined;
    const key = msg.key || msg.raw?.key;
    let message = msg.message || msg.raw?.message;
    if (!key) return undefined;
    if (!message) message = { conversation: msg.body || msg.text || '' };
    return { key, message };
}

const fmtSize = (bytes) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;
const fmtClock = (ms) => {
    const t = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

/** Everything .spm status shows about a running session. */
function statusText(s, pref) {
    const total = s.stickers.length;
    const animated = s.stickers.filter(x => x.animated).length;
    const bytes = s.stickers.reduce((n, x) => n + x.webp.length, 0);
    const left = Math.max(0, s.at + SESSION_TTL_MS - Date.now());
    const skipped = [];
    if (s.dupes) skipped.push(`${s.dupes} duplicate${s.dupes > 1 ? 's' : ''}`);
    if (s.tooBig) skipped.push(`${s.tooBig} too big`);

    const rows = [
        `📦 *${s.name}*`,
        `Stickers: ${total}/${MAX_PER_PACK}  (${total - animated} static · ${animated} animated)`,
        `Slots left: ${MAX_PER_PACK - total}`,
        `Size: ${total ? fmtSize(bytes) : '0 KB'}`,
        `Skipped: ${skipped.length ? skipped.join(', ') : 'none'}`,
        `Idle timeout: ${fmtClock(left)} left (resets on every sticker)`,
        `Auto-convert images: ${s.auto ? 'on (every image you send is added)' : 'off'}`,
        ''
    ];
    if (total >= MAX_PER_PACK) rows.push(`✅ Pack is full. Send ${pref}spm finish to build it.`);
    else if (total >= MIN_FOR_PACK) rows.push(`✅ Ready. Send ${pref}spm finish to build it, or keep adding.`);
    else rows.push(`⏳ Need ${MIN_FOR_PACK - total} more sticker${MIN_FOR_PACK - total > 1 ? 's' : ''} before it can be built.`);
    return rows.join('\n');
}

function dropSession(key) {
    const s = sessions.get(key);
    if (s?.timer) clearTimeout(s.timer);
    sessions.delete(key);
}

function touch(key, s) {
    s.at = Date.now();
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => {
        if (sessions.get(key) !== s || s.building) return;
        sessions.delete(key);
        s.sock.sendMessage(s.chat, {
            text: line(`(・_・;) Sticker pack *${s.name}* timed out. ${s.stickers.length} sticker(s) discarded.`)
        }).catch(() => {});
    }, SESSION_TTL_MS);
    if (s.timer.unref) s.timer.unref();
}

/** Reads the first emoji out of a sticker's WhatsApp EXIF block, if it has one. */
async function readEmoji(webpBuffer) {
    try {
        const img = new WebP.Image();
        await img.load(webpBuffer);
        const exif = img.exif;
        if (!exif || exif.length < 23) return '✨';
        const text = exif.subarray(22).toString('utf8');
        const json = JSON.parse(text.slice(text.indexOf('{')));
        return json?.emojis?.[0] || '✨';
    } catch (e) {
        return '✨';
    }
}

/** Stamps the pack name / author onto a sticker, same layout tg.js and take.js use. */
async function stampMetadata(webpBuffer, packname, packId, emoji, author) {
    try {
        const img = new WebP.Image();
        await img.load(webpBuffer);
        const json = {
            'sticker-pack-id': packId,
            'sticker-pack-name': packname,
            'sticker-pack-publisher': author,
            'emojis': [emoji]
        };
        const exifAttr = Buffer.from([
            0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
            0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x16, 0x00, 0x00, 0x00
        ]);
        const jsonBuffer = Buffer.from(JSON.stringify(json), 'utf8');
        const exif = Buffer.concat([exifAttr, jsonBuffer]);
        exif.writeUIntLE(jsonBuffer.length, 14, 4);
        img.exif = exif;
        return await img.save(null);
    } catch (e) {
        console.error('[SPM] metadata injection error:', e.message);
        return webpBuffer;
    }
}

async function downloadSticker(stickerMessage) {
    const stream = await downloadContentFromMessage(stickerMessage, 'sticker');
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return Buffer.concat(chunks);
}

/**
 * Called from handlers/message.js for every sticker message, before the prefix check.
 * Returns true when the sticker belonged to an active session (so the handler stops there).
 */
async function collect(sock, msg) {
    const stickerMessage = msg?.message?.stickerMessage;
    if (!stickerMessage) return false;

    const chat = msg.from || msg.key?.remoteJid;
    const key = keyOf(chat, msg.sender);
    const s = sessions.get(key);
    if (!s || s.building) return false;

    const react = (text) => sock.sendMessage(chat, { react: { text, key: msg.key } }).catch(() => {});

    if (s.stickers.length >= MAX_PER_PACK) {
        await react('🚫');
        return true;
    }

    try {
        const raw = await downloadSticker(stickerMessage);
        const animated = !!stickerMessage.isAnimated;
        const limit = animated ? MAX_ANIM_BYTES : MAX_STATIC_BYTES;

        const hash = crypto.createHash('sha256').update(raw).digest('hex');
        if (s.hashes.has(hash)) { s.dupes++; await react('♻️'); touch(key, s); return true; }

        const emoji = await readEmoji(raw);
        const webp = await stampMetadata(raw, s.name, s.packId, emoji, authorFor(msg));

        if (webp.length > limit) {
            s.tooBig++;
            await react('⚠️');
            await sock.sendMessage(chat, {
                text: line(`(￢_￢) That sticker is too big for a pack (${Math.round(webp.length / 1000)} KB, limit ${Math.round(limit / 1000)} KB). Skipped.`)
            }, { quoted: getSafeQuoted(msg) });
            touch(key, s);
            return true;
        }

        s.hashes.add(hash);
        s.stickers.push({ webp, animated, emoji });
        touch(key, s);
        await react('✅');

        if (s.stickers.length === MAX_PER_PACK) {
            await sock.sendMessage(chat, {
                text: line(`(＾▽＾) That's ${MAX_PER_PACK} stickers, the pack limit. Send *finish* command to build it.`)
            }, { quoted: getSafeQuoted(msg) });
        }
    } catch (e) {
        console.error('[SPM] collect failed:', e.message);
        await react('❌');
    }
    return true;
}

/** The running ".spm auto" session for this sender in this chat, if there is one (used by plugins/sticker.js). */
function getAutoSession(chat, sender) {
    const s = sessions.get(keyOf(chat, sender));
    return s && s.auto && !s.building ? s : null;
}

/**
 * ".spm auto": an image sent while the pack session is in auto mode is turned into a sticker
 * and added to the pack, exactly like a sticker you would have sent yourself.
 */
async function autoAdd(sock, msg) {
    const imageMessage = msg?.message?.imageMessage;
    if (!imageMessage) return false;

    const chat = msg.from || msg.key?.remoteJid;
    const key = keyOf(chat, msg.sender);
    const s = sessions.get(key);
    if (!s || !s.auto || s.building) return false;

    const react = (text) => sock.sendMessage(chat, { react: { text, key: msg.key } }).catch(() => {});

    if (s.stickers.length >= MAX_PER_PACK) {
        await react('🚫');
        return true;
    }

    try {
        const stream = await downloadContentFromMessage(imageMessage, 'image');
        const chunks = [];
        for await (const c of stream) chunks.push(c);
        const raw = Buffer.concat(chunks);

        const hash = crypto.createHash('sha256').update(raw).digest('hex');
        if (s.hashes.has(hash)) { s.dupes++; await react('♻️'); touch(key, s); return true; }

        // Lossy webp that steps its quality down until it fits the in-pack limit (a pack sticker may be 100 KB at most).
        const { imageToWebp } = require('./sticker');
        const converted = await imageToWebp(raw, { qualities: [80, 60, 40, 25], maxBytes: MAX_STATIC_BYTES - 2000 });
        const webp = await stampMetadata(converted, s.name, s.packId, '👑', authorFor(msg));

        if (webp.length > MAX_STATIC_BYTES) {
            s.tooBig++;
            await react('⚠️');
            touch(key, s);
            return true;
        }

        s.hashes.add(hash);
        s.stickers.push({ webp, animated: false, emoji: '👑' });
        touch(key, s);
        await react('✅');

        if (s.stickers.length === MAX_PER_PACK) {
            await sock.sendMessage(chat, {
                text: line(`(＾▽＾) That's ${MAX_PER_PACK} stickers, the pack limit. Send *finish* command to build it.`)
            }, { quoted: getSafeQuoted(msg) });
        }
    } catch (e) {
        console.error('[SPM] auto add failed:', e.message);
        await react('❌');
    }
    return true;
}

async function finish({ sock, msg, chat, pref, key, s }) {
    const quoted = getSafeQuoted(msg);

    if (s.stickers.length < MIN_FOR_PACK) {
        return sock.sendMessage(chat, {
            text: line(`(・_・;) A pack needs at least ${MIN_FOR_PACK} stickers, you have ${s.stickers.length}. Keep sending, or use ${pref}spm cancel.`)
        }, { quoted });
    }
    if (!SP) {
        return sock.sendMessage(chat, { text: line("(╥﹏╥) Pack sender isn't available (sp.js failed to load).") }, { quoted });
    }

    s.building = true;
    if (s.timer) clearTimeout(s.timer);
    await sock.sendMessage(chat, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    const tmpFiles = [];
    try {
        fs.mkdirSync(SP.TEMP_DIR, { recursive: true });

        // Cover/preview are made with ffmpeg, which can't decode animated WebP, so prefer static stickers.
        const ordered = [...s.stickers.filter(x => !x.animated), ...s.stickers.filter(x => x.animated)];
        const srcs = ordered.slice(0, 4).map((x, i) => {
            const f = path.join(SP.TEMP_DIR, `spm_${Date.now()}_${i}.webp`);
            fs.writeFileSync(f, x.webp);
            tmpFiles.push(f);
            return f;
        });

        let coverWebp = s.stickers[0].webp;
        let thumbJpeg = null;
        try { coverWebp = await SP.makeCover(srcs[0], ordered[0].webp); } catch (e) { /* fall back to first sticker */ }
        try { thumbJpeg = await SP.makeThumb(srcs); } catch (e) { /* send without preview */ }

        await SP.sendNativePack({
            sock, chat, quoted,
            name: s.name,
            description: `Made by ${msg.pushName || 'a user'} with NYRA`,
            stickers: s.stickers,
            coverWebp, thumbJpeg,
            publisher: authorFor(msg)
        });

        await sock.sendMessage(chat, { react: { text: '✅', key: msg.key } }).catch(() => {});
        dropSession(key);
    } catch (e) {
        console.error('[SPM] native pack failed, sending loose:', e.message);
        for (const st of s.stickers) {
            await sock.sendMessage(chat, { sticker: st.webp }).catch(() => {});
            await new Promise(r => setTimeout(r, 400));
        }
        await sock.sendMessage(chat, {
            text: line("(╥﹏╥) I couldn't build the native pack, so I sent them as loose stickers instead.")
        }, { quoted });
        dropSession(key);
    } finally {
        for (const f of tmpFiles) { try { fs.unlinkSync(f); } catch (e) {} }
    }
}

async function runSpm(ctx) {
    const { sock, msg, args, param, prefix, PREFIX, remoteJid } = ctx;
    const chat = remoteJid || msg?.from || msg?.key?.remoteJid;
    if (!chat) return;
    const pref = prefix || PREFIX || '.';
    const quoted = getSafeQuoted(msg);
    const key = keyOf(chat, msg.sender);
    const raw = (param || (Array.isArray(args) ? args.join(' ') : '') || '').trim();
    const sub = raw.toLowerCase();
    const existing = sessions.get(key);

    if (sub === 'finish' || sub === 'done') {
        if (!existing) {
            return sock.sendMessage(chat, { text: line(`(￢_￢) You have no pack in progress. Start one with ${pref}spm <packname>`) }, { quoted });
        }
        if (existing.building) return;
        return finish({ sock, msg, chat, pref, key, s: existing });
    }

    if (sub === 'cancel' || sub === 'stop') {
        if (!existing) {
            return sock.sendMessage(chat, { text: line('(・_・;) Nothing to cancel.') }, { quoted });
        }
        const n = existing.stickers.length;
        dropSession(key);
        return sock.sendMessage(chat, { text: line(`(＾▽＾) Cancelled. ${n} sticker(s) discarded.`) }, { quoted });
    }

    // .spm auto <packname>  — start a pack that collects every image you send
    // .spm auto             — switch auto on for the pack already in progress
    // .spm auto off         — switch it off again (the pack and its stickers stay)
    if (sub === 'auto' || sub.startsWith('auto ')) {
        const autoName = raw.slice(4).trim();
        const autoSub = autoName.toLowerCase();
        if (existing && ['off', 'stop', 'pause'].includes(autoSub)) {
            existing.auto = false;
            touch(key, existing);
            return sock.sendMessage(chat, {
                text: line(`(＾▽＾) Auto-convert is off for *${existing.name}*. Send stickers yourself, or ${pref}spm auto to turn it back on. ${pref}spm finish builds the pack.`)
            }, { quoted });
        }
        if (existing && !autoName) {
            existing.auto = true;
            touch(key, existing);
            return sock.sendMessage(chat, {
                text: line(`(＾▽＾) Auto-convert is on for *${existing.name}*. Every image you send gets added (✅ means saved). ${pref}spm finish builds the pack.`)
            }, { quoted });
        }
        if (existing) {
            return sock.sendMessage(chat, {
                text: line(`(・_・;) You already have *${existing.name}* in progress (${existing.stickers.length} stickers). Use ${pref}spm auto to turn auto-convert on for it, or ${pref}spm finish / ${pref}spm cancel first.`)
            }, { quoted });
        }
        if (!autoName) {
            return sock.sendMessage(chat, {
                text: line(`(￢_￢) Give the pack a name: ${pref}spm auto <packname>`)
            }, { quoted });
        }
        const a = {
            name: autoName.slice(0, 60),
            packId: crypto.randomBytes(32).toString('hex'),
            stickers: [],
            hashes: new Set(),
            dupes: 0,
            tooBig: 0,
            auto: true,
            sock, chat,
            at: Date.now(),
            timer: null,
            building: false
        };
        sessions.set(key, a);
        touch(key, a);
        return sock.sendMessage(chat, {
            text: line(
                `(＾▽＾) Collecting for *${a.name}* with auto-convert on.\n` +
                `Send me images and each one is turned into a sticker and added (✅ means saved, max ${MAX_PER_PACK}, min ${MIN_FOR_PACK}). Stickers you send are added too.\n` +
                `${pref}spm status  — count, size, time left\n` +
                `${pref}spm finish  — build the pack\n` +
                `${pref}spm cancel  — abort\n` +
                `Session ends after 10 minutes of silence.`
            )
        }, { quoted });
    }

    if (sub === 'status' || (!raw && existing)) {
        if (!existing) {
            return sock.sendMessage(chat, { text: line(`(￢_￢) No pack in progress.\n${pref}spm <packname>  — start collecting\n${pref}spm finish  — build and send the pack\n${pref}spm cancel  — throw it away`) }, { quoted });
        }
        return sock.sendMessage(chat, { text: line(statusText(existing, pref)) }, { quoted });
    }

    if (!raw) {
        return sock.sendMessage(chat, {
            text: line(`(￢_￢) Make a pack from stickers you send:\n${pref}spm <packname>  — start collecting\n${pref}spm auto <packname>  — same, but every image you send is turned into a sticker for you\n${pref}spm status  — see how many you have\n${pref}spm finish  — build and send the pack\n${pref}spm cancel  — throw it away`)
        }, { quoted });
    }

    if (existing) {
        return sock.sendMessage(chat, {
            text: line(`(・_・;) You already have *${existing.name}* in progress (${existing.stickers.length} stickers). Use ${pref}spm finish or ${pref}spm cancel first.`)
        }, { quoted });
    }

    const s = {
        name: raw.slice(0, 60),
        packId: crypto.randomBytes(32).toString('hex'),
        stickers: [],
        hashes: new Set(),
        dupes: 0,
        tooBig: 0,
        auto: false,
        sock, chat,
        at: Date.now(),
        timer: null,
        building: false
    };
    sessions.set(key, s);
    touch(key, s);

    return sock.sendMessage(chat, {
        text: line(
            `(＾▽＾) Collecting for *${s.name}*.\n` +
            `Send me stickers now (✅ means saved, max ${MAX_PER_PACK}, min ${MIN_FOR_PACK}).\n` +
            `${pref}spm status  — count, size, time left\n` +
            `${pref}spm finish  — build the pack\n` +
            `${pref}spm cancel  — abort\n` +
            `Session ends after 10 minutes of silence.`
        )
    }, { quoted });
}

module.exports = {
    name: 'spm',
    aliases: [],
    command: ['spm'],
    category: 'converter',
    description: 'Builds a sticker pack from stickers you send. .spm <packname> to start, then send stickers, then .spm finish (or .spm cancel). .spm auto <packname> also turns every image you send into a sticker for the pack.',
    cooldown: 0,
    enabled: true,

    exec: async (ctx) => runSpm(ctx),
    execute: async (ctx) => runSpm(ctx),

    collect,
    autoAdd,
    getAutoSession
};
