/**
 * NYRA message UI kit: one place for how every reply looks. Deliberately light:
 * no boxes, just a small-caps title line and normal text underneath.
 *
 *   ✖ ᴇʀʀᴏʀ
 *   (╥﹏╥) Couldn't import that pack.
 *   ʀᴇᴀsᴏɴ › too many requests
 *
 *   > © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零
 *
 * Small caps are used for titles and labels only; sentences stay in the default font so
 * they remain easy to read.
 *
 *   card({ title, mood, rows, lines, hint })   build a reply on purpose
 *   line(text, opts?)                          auto-styles any plain reply text, so old
 *                                              `line(\`...\`)` calls get the new look
 *   ok / err / warn / info (text, title?)      shortcuts for line() with a mood
 */

const FOOTER = `> © 𝚴𝚾𝚸𝚨:零 • ᴀᴋᴜᴍᴀ零`;

const SMALL_CAPS = {
    a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ', h: 'ʜ', i: 'ɪ', j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ',
    n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ', s: 'ꜱ', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ'
};
/** "Group switches" -> "ɢʀᴏᴜᴘ ꜱᴡɪᴛᴄʜᴇꜱ" (only plain ASCII letters are converted). */
const sc = (text) => String(text).replace(/[a-zA-Z]/g, ch => SMALL_CAPS[ch.toLowerCase()] || ch);

const MOODS = {
    ok:    { tag: 'sᴜᴄᴄᴇss', deco: '✧' },
    error: { tag: 'ᴇʀʀᴏʀ',   deco: '✖' },
    warn:  { tag: 'ɴᴏᴛɪᴄᴇ',  deco: '☾' },
    info:  { tag: 'ɪɴꜰᴏ',    deco: '✦' },
    wait:  { tag: 'ᴡᴀɪᴛ',    deco: '⏳' }
};

const SEP = '›';

/**
 * @param {object} o
 * @param {string}  [o.title]   shown as the title line (plain ASCII is turned into small caps)
 * @param {'ok'|'error'|'warn'|'info'|'wait'} [o.mood='info']
 * @param {string}  [o.icon]    emoji used instead of the mood mark in front of the title
 * @param {Array<[string,string]|string>} [o.rows]  [label, value] pairs or ready-made lines
 * @param {string[]|string} [o.lines]               free lines under the title
 * @param {string}  [o.hint]    last line, e.g. "Try .menu <command>"
 * @param {boolean} [o.footer=true]
 */
function card({ title, mood = 'info', icon, rows = [], lines = [], hint, footer = true } = {}) {
    const m = MOODS[mood] || MOODS.info;
    const heading = title ? (/^[\x20-\x7E]+$/.test(title) ? sc(title) : title) : m.tag;
    const out = [`${icon || m.deco} ${heading}`];

    const body = Array.isArray(lines) ? lines : String(lines).split('\n');
    for (const l of body) out.push(l);
    for (const r of rows) out.push(Array.isArray(r) ? `${sc(r[0])} ${SEP} ${r[1]}` : r);
    if (hint) out.push(`⌯⌲ ${hint}`);
    return footer ? `${out.join('\n')}\n\n${FOOTER}` : out.join('\n');
}

// ───────────── auto-styling for plain text replies ─────────────

const OK_START = /^(?:✅|🟢|☀️|🌅|🎉|🎨|✨|💚|👑|🔓|🔔|▶️|⚡)/u;
const ERR_START = /^(?:❌|🚫|⛔|🔒|🔴|\(╥﹏╥\)|\(＞﹏＜\)|\(；)/u;
const WARN_START = /^(?:⚠️|⚠|\(・_・;\)|\(￢_￢\)|🌙|😴|🔕)/u;
const WAIT_START = /^(?:⏳|⌛|🔄|📦\s)/u;

function detectMood(first) {
    if (ERR_START.test(first)) return 'error';
    if (OK_START.test(first)) return 'ok';
    if (WAIT_START.test(first)) return 'wait';
    if (WARN_START.test(first)) return 'warn';
    return 'info';
}

// "🧪 *Rich HTML check*" / "⚙️ *GROUP SWITCHES*" -> a title line
const HEADING = /^(?:([^\s*]{1,8})\s+)?\*([^*\n]{2,34})\*\s*$/u;
// "Label: value", "*Label:* value", "*Label*: value"
const KV = /^\*?([A-Za-z][A-Za-z0-9 ./()'’-]{0,22}?)(?::\*|\*:|:)\s+(.+)$/u;
const BULLET = /^[•\-–]\s+(.*)$/u;
// a line that starts with a command, e.g. ".tg <link>  — loose stickers"
const CMDLINE = /^([.!#\/][a-z][\w-]*(?:\s.*)?)$/iu;

/**
 * Wraps ANY reply text in a card without losing a single character of content.
 * Idempotent: text that is already a card / has 『 』 is only given the footer.
 */
function line(text, opts = {}) {
    let t = String(text ?? '');
    t = t.replace(/\n*>\s*©[^\n]*$/u, '').replace(/\s+$/u, ''); // old per-plugin footer
    if (t.includes('『') || t.includes('╭─')) return `${t}\n${FOOTER}`; // legacy framed text: leave as is

    const rows = t.split('\n');
    const firstIdx = rows.findIndex(r => r.trim() !== '');
    if (firstIdx === -1) return `${FOOTER}`;
    const first = rows[firstIdx].trim();

    let mood = opts.mood || detectMood(first);
    let title = opts.title;
    let icon = opts.icon;
    let start = 0;

    const h = HEADING.exec(first);
    if (!title && h) {
        title = h[2];
        if (!icon && h[1]) icon = h[1];
        if (!opts.mood && h[1]) mood = detectMood(h[1]) === 'info' ? 'info' : detectMood(h[1]);
        start = firstIdx + 1;
        if (rows[start]?.trim() === '') start++; // blank line right after the heading
    }

    const body = [];
    for (let i = start; i < rows.length; i++) {
        const raw = rows[i];
        const s = raw.trim();
        if (s === '') { body.push(''); continue; }
        if (s.startsWith('>')) { body.push(s); continue; }

        const kv = KV.exec(s);
        const bl = BULLET.exec(s);
        if (kv) body.push(`${sc(kv[1].trim())} ${SEP} ${kv[2]}`);
        else if (bl) body.push(`◦ ${bl[1]}`);
        else if (CMDLINE.test(s)) body.push(`❯ ${s}`);
        else body.push(raw.replace(/\s+$/u, ''));
    }
    while (body.length && body[body.length - 1] === '') body.pop();
    while (body.length && body[0] === '') body.shift();

    return card({ title, mood, icon, lines: body, footer: opts.footer !== false });
}

const ok   = (text, title) => line(text, { mood: 'ok', title });
const err  = (text, title) => line(text, { mood: 'error', title });
const warn = (text, title) => line(text, { mood: 'warn', title });
const info = (text, title) => line(text, { mood: 'info', title });

module.exports = { FOOTER, sc, card, line, ok, err, warn, info, MOODS };
