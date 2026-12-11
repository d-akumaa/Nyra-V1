'use strict';
/**
 * Tool registry for the chatbot: which plugins may be triggered from natural language, how to show them
 * to the model, and how to turn what comes back into a safe command call.
 *
 * The model never runs anything. It can only name a command and its arguments; both are validated here
 * (the command must be a plugin that opted in with a `tool` manifest, see utils/toolManifest.js) and then
 * handed to executeCommand by the router, which enforces permissions, bans, cooldowns and group rules.
 *
 * Two ways in, cheapest first:
 *   1. fastMatch(): "nyra play soft and wet" -> the first word IS an opted-in `fast` command: no model call.
 *   2. select() + promptBlock(): the model is shown only the few tools whose words appear in the message,
 *      and answers with a `[[do: command args]]` tag (parsed by the engine). Plain chat never sees any tools.
 */

// where commands come from: the live plugin registry, or a fake one in tests
let source = null;
let warned = false;
const NONE = { get: () => null, all: () => new Map() };
/** The plugin registry. If it can't be loaded, tools simply don't exist: chat itself must never break because of this. */
function getSource() {
    if (source) return source;
    try {
        const h = require('../../handlers/commandHandler');      // lazy: loading it pulls in every plugin
        source = { get: h.getCommand, all: h.getAllCommands };
        return source;
    } catch (e) {
        if (!warned) { warned = true; console.error('[chatbot] tools are unavailable (plugin registry could not be loaded):', e?.message || e); }
        return NONE;
    }
}
const setSource = s => { source = s; };

const MAX_ARGS_CHARS = 200;
const MIN_WORD = 3;                      // 't', 's', 'k' style aliases never trigger a tool by themselves

/** Opted-in, enabled plugins: [{ name, aliases, tool }] */
function natural() {
    const out = [];
    for (const cmd of getSource().all().values()) {
        if (cmd && cmd.tool && cmd.enabled !== false) out.push(cmd);
    }
    return out;
}

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** words that make a tool relevant: its name, its (long enough) aliases and its keywords */
const wordsOf = cmd => [...new Set([cmd.name, ...(cmd.aliases || []), ...(cmd.tool?.keywords || [])]
    .map(w => String(w).toLowerCase()).filter(w => w.length >= MIN_WORD))];
const wordRe = words => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(esc).join('|')})(?:s|es|ing|ed)?(?![\\p{L}\\p{N}])`, 'iu');

/** The tools worth showing the model for this message (best matches first, at most `max`). */
function select(text, max = 6) {
    const t = String(text || '');
    if (!t.trim()) return [];
    const scored = [];
    for (const cmd of natural()) {
        const words = wordsOf(cmd);
        if (!words.length) continue;
        const hits = words.filter(w => wordRe([w]).test(t)).length;
        if (hits) scored.push({ cmd, hits });
    }
    return scored.sort((a, b) => b.hits - a.hits).slice(0, max).map(s => s.cmd);
}

/** The instruction block appended to the model's prompt for a selected set of tools ('' when none). */
function promptBlock(cmds) {
    if (!cmds || !cmds.length) return '';
    const lines = cmds.map(c => {
        const needs = c.tool.needs === 'reply' || c.tool.needs === 'media' ? ' (works on the message they reply to)' : '';
        return `- ${c.tool.usage}: ${c.tool.does}${needs}`;
    });
    return '[You can also DO things for people. If the user clearly asks you to do one of the following, answer with ONE short line in your own voice ' +
        'and end it with the tag [[do: <command> <arguments>]], taking the arguments from what they said. Use only these commands. ' +
        'If they are just chatting, or it is not clearly a request, do not use do at all.\n' + lines.join('\n') + ']';
}

/** Clean model/user text into safe argument words. */
function sanitizeArgs(str) {
    const s = String(str || '')
        .replace(/\[\[|\]\]/g, ' ')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_ARGS_CHARS);
    return s ? s.split(' ') : [];
}

/** "play soft and wet" / ".play soft and wet" -> { command: 'play', args: [...] } for an opted-in command, else null. */
function resolve(raw) {
    const text = String(raw || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
    if (!text) return null;
    const [word, ...rest] = text.split(/\s+/);
    const cmd = getSource().get(word.toLowerCase());
    if (!cmd || !cmd.tool || cmd.enabled === false) return null;
    return { command: cmd.name, args: sanitizeArgs(rest.join(' ')), tool: cmd.tool, word: word.toLowerCase() };
}

/**
 * No-model shortcut: the message starts with the name of an opted-in `fast` command ("play soft and wet").
 * Commands that need text but got none are not run (the model path or plain chat handles it).
 */
function fastMatch(text) {
    const call = resolve(text);
    if (!call || !call.tool.fast) return null;
    if (call.word !== call.command && call.word.length < MIN_WORD) return null;      // "nyra s ..." is not a request
    if (call.tool.needs === 'text' && !call.args.length) return null;
    return call;
}


/**
 * Media shortcuts: "nyra make this an mp3" sent as a reply to a video (or with media attached).
 * These commands need NO arguments, so there is nothing for a model to extract. Waiting for the model to
 * remember to add a hidden [[do: ...]] tag made them unreliable, so a clear request is matched here instead:
 *   - the message carries or replies to media of a type the command accepts,
 *   - it is short and reads like a request (make / turn / convert / remove / ...),
 *   - it names the target (mp3, image, gif, video, sticker, background).
 * When several targets are named, the LAST one wins ("turn this video into a sticker" -> sticker).
 * The command must still be an opted-in, enabled plugin (resolve), and it runs through executeCommand like any other.
 */
const MEDIA_INTENTS = [
    { command: 'toaudio',  from: ['videoMessage', 'audioMessage'],                  re: /\b(mp3|audio|sound)\b/gi },
    { command: 'toimg',    from: ['stickerMessage'],                                re: /\b(image|img|picture|pic|photo|png|jpg|jpeg)\b/gi },
    { command: 'tovid',    from: ['videoMessage', 'stickerMessage'],                re: /\b(video|vid|mp4)\b/gi },
    { command: 'togif',    from: ['imageMessage', 'videoMessage', 'stickerMessage'], re: /\bgif\b/gi },
    { command: 'removebg', from: ['imageMessage'],                                  re: /\b(background|bg|cut ?out|transparent)\b/gi },
    { command: 'sticker',  from: ['imageMessage', 'videoMessage'],                  re: /\bsticker\b/gi }
];
const REQUEST_CUE = /\b(make|turn|convert|change|transform|remove|erase|delete|cut|get|give|send|save|extract|need|want|can you|could you|please|pls|plz|into)\b/i;
const MEDIA_MAX_WORDS = 14;

/** (text after the name, type of the attached or replied-to media e.g. 'videoMessage') -> a call like resolve() returns, or null */
function mediaMatch(text, mediaType) {
    const t = String(text || '').toLowerCase().trim();
    if (!t || !mediaType) return null;
    if (t.split(/\s+/).length > MEDIA_MAX_WORDS || !REQUEST_CUE.test(t)) return null;
    let best = null;
    for (const it of MEDIA_INTENTS) {
        if (!it.from.includes(mediaType)) continue;
        let last = -1;
        for (const m of t.matchAll(it.re)) last = m.index;
        if (last >= 0 && (!best || last > best.at)) best = { it, at: last };
    }
    return best ? resolve(best.it.command) : null;
}

module.exports = { setSource, natural, select, promptBlock, resolve, fastMatch, mediaMatch, sanitizeArgs, wordsOf };
