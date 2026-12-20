'use strict';
/**
 * Chatbot entry point, called from handlers/message.js for every non-command message.
 *
 * Nyra is the only persona. She answers when:
 *   - the message starts with her name ("nyra, what's 2+2"), or replies to anything the bot sent;
 *   - it is your own "message yourself" chat (the bot's own number), where every text is for her;
 *   - in PUBLIC mode, someone messages the bot's number in a DM (every text is for her).
 * Messages you type yourself in other chats (groups, DMs with friends) only reach her when you call her by name or
 * reply to her, so she never butts into your conversations. PRIVATE mode (default) only ever serves the owner.
 *
 * Voice: a voice note sent to her is transcribed and answered with a voice note (voice.js); asking in text works too
 * ("reply with a voice"). Any failure falls back to text.
 * Group chat memory (groupChat.js) lets her see what a group has been saying; `.chatbot off` silences a chat.
 */
const personas = require('./personas');
const state = require('./state');
const engine = require('./engine');
const stickers = require('./stickers');
const tools = require('./tools');
const voice = require('./voice');
const groupChat = require('./groupChat');

const COOLDOWN_MS = (() => { const n = Number(process.env.CHATBOT_COOLDOWN_MS); return Number.isFinite(n) && n >= 0 && process.env.CHATBOT_COOLDOWN_MS !== undefined && process.env.CHATBOT_COOLDOWN_MS !== '' ? n : 4000; })();
const MAX_INPUT = 800;

const CAPACITY_NOTICE_MS = 60 * 1000;
const capacityAt = new Map();     // chat -> ms of the last "brain capacity" notice
const lastAt = new Map();         // "chat|user" -> ms
const busy = new Set();           // "chat|user" while a reply is being produced
const ownTexts = new Map();       // text -> ms: our own outgoing messages echoing back as fromMe events
const markOwn = text => {
    const now = Date.now();
    ownTexts.set(String(text).trim(), now);
    if (ownTexts.size > 200) for (const [k, t] of ownTexts) if (now - t > 60000) ownTexts.delete(k);
};
const isOwnEcho = text => { const t = ownTexts.get(String(text).trim()); return !!t && Date.now() - t < 60000; };

const digits = j => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const SHOW_NAME = process.env.CHATBOT_SHOW_NAME === '1';      // off by default: plain replies. Replies are routed by message id, so no tag is needed

const publicMode = () => { try { return require('../../services/botState').getMode() === 'public'; } catch { return false; } };
/** The sender's display name as plain text ('' when WhatsApp sent none). */
const speakerName = msg => groupChat.cleanName(msg.pushName);

const decorate = (p, text) => (SHOW_NAME ? `${p.emoji} *${p.name}*\n${text}` : text);

/**
 * Runs a command on someone's behalf, through the SAME pipeline as a typed command (executeCommand): permissions,
 * cooldowns and group/private rules all apply to the person who asked, never to the bot.
 */
let executor = async ({ sock, msg, command, args, isOwner }) => {
    const { executeCommand } = require('../../handlers/commandHandler');     // lazy: it loads every plugin
    const config = require('../../config');
    return executeCommand({
        sock, msg, commandName: command, args,
        remoteJid: msg.from, prefix: sock.prefix || config.defaultPrefix || '.', userIsOwner: isOwner
    });
};
async function runTool(sock, msg, call, { isOwner, personaId, via }) {
    console.log(`[chatbot:${personaId}] ${digits(msg.sender)} -> ${call.command} ${call.args.join(' ')} (${via})`);
    try { await executor({ sock, msg, command: call.command, args: call.args, isOwner }); }
    catch (e) { console.error(`[chatbot:${personaId}] running ${call.command} failed:`, e?.message || e); }
}

/** The bot's own account numbers (phone and lid), to tell whether a reply is aimed at something the bot sent. */
const botDigits = sock => [sock?.user?.id, sock?.user?.lid].map(digits).filter(Boolean);
const quotesBot = (sock, msg) => {
    if (!msg.quoted) return false;
    const mine = botDigits(sock);
    return [msg.quoted.sender, msg.quoted.senderRaw].map(digits).some(d => d && mine.includes(d));
};

const MEDIA_WORDS = {
    stickerMessage: 'a sticker', imageMessage: 'a picture', videoMessage: 'a video',
    audioMessage: 'a voice note', documentMessage: 'a file'
};
/** What a reply with no words in it says, so the persona can answer a sticker or a picture too. */
const mediaLine = msg => `(replied with ${MEDIA_WORDS[msg.type] || 'some media'}, no words)`;

/** Does this message reach Nyra? -> { persona, said, bareCall, quotedPersona, synthetic? } | null */
function pickPersona(sock, msg, chat, text) {
    const nyra = personas.byId(state.DEFAULT);
    const quotedPersona = msg.quoted?.id && state.personaOfMessage(chat, msg.quoted.id) ? nyra : null;
    // 1) a reply to one of her own messages
    if (quotedPersona) return { persona: nyra, said: text, bareCall: false, quotedPersona };
    // 2) her name at the start of a message
    const called = personas.calledByName(text);
    if (called) {
        // just her name, as a reply to somebody's message: she reacts to that message instead of a bare "yes?"
        if (!called.rest && msg.quoted && msg.quoted.body && !quotesBot(sock, msg)) {
            return { persona: nyra, said: '(react to the message I replied to)', bareCall: false, quotedPersona: null, synthetic: true };
        }
        return { persona: nyra, said: called.rest, bareCall: !called.rest, quotedPersona: null };
    }
    // 3) a reply to ANYTHING else the bot sent (a command's result, media)
    if (quotesBot(sock, msg)) return { persona: nyra, said: text, bareCall: false, quotedPersona: null };
    return null;
}

/**
 * @returns {Promise<boolean>} true when the message was consumed by a persona
 * @param {object} ctx { isOwner, isFromMe }
 */
async function handle(sock, msg, { isOwner = false, isFromMe = false } = {}) {
    if (!msg) return false;
    if (msg.isGroup && state.isQuiet(msg.from)) return false;      // quiet mode: nobody answers, not even by name
    // a reply with no words (sticker, picture, voice note...) to something the bot sent still starts a conversation
    const isVoice = voice.isVoiceNote(msg);
    const wordless = !msg.body && msg.isMedia && (quotesBot(sock, msg) || (!msg.isGroup && isVoice));
    if (!msg.body && !wordless) return false;
    const chat = msg.from;
    const text = wordless ? mediaLine(msg) : String(msg.body);
    if (isFromMe && (isOwnEcho(text) || state.personaOfMessage(chat, msg.key?.id))) return false;
    const selfChat = !msg.isGroup && botDigits(sock).includes(digits(chat));      // "message yourself"

    let pick;
    let groupSeq = 0;
    if (msg.isGroup) {
        if (state.isOff(chat)) return false;
        if (msg.body && !wordless) groupSeq = groupChat.observe(chat, speakerName(msg), text, msg.sender);     // the group's recent chat
        pick = pickPersona(sock, msg, chat, text);
    } else if (selfChat || (!isFromMe && (isOwner || publicMode()))) {
        // your own chat, or someone DMing the bot in public mode: everything is for her ("nyra" at the start is dropped)
        const called = wordless ? null : personas.calledByName(text);
        const said = called ? called.rest : text;
        pick = { persona: personas.byId(state.DEFAULT), said, bareCall: !!called && !said, quotedPersona: null };
    } else if (isFromMe) {
        pick = pickPersona(sock, msg, chat, text);       // you in somebody else's DM: only when you call her
    } else {
        return false;                                    // a stranger in private mode
    }
    if (!pick || !pick.persona) return false;
    const { persona, said, bareCall, quotedPersona } = pick;

    // "nyra play soft and wet": the first word is an opted-in command, so run it with NO model call.
    // (commands keep their own per-command cooldown, so this can't be used to spam)
    const synthetic = wordless || pick.synthetic;      // text we wrote ourselves: never a command
    const fast = bareCall || synthetic ? null : tools.fastMatch(said);
    if (fast) {
        runTool(sock, msg, fast, { isOwner, personaId: persona.id, via: 'fast' });
        return true;
    }

    // "nyra make this an mp3" (reply to a video), "nyra remove the background": media commands with no arguments run
    // straight away, without waiting for the model to write a tag. Still goes through executeCommand.
    const media = bareCall || synthetic ? null : tools.mediaMatch(said, msg.mediaType);
    if (media) {
        runTool(sock, msg, media, { isOwner, personaId: persona.id, via: 'media' });
        return true;
    }

    const who = `${chat}|${digits(msg.sender)}`;
    if (busy.has(who)) return true;
    if (Date.now() - (lastAt.get(who) || 0) < COOLDOWN_MS) return true;     // consumed, silently
    lastAt.set(who, Date.now());
    busy.add(who);

    // answer in the background so a slow LLM never blocks the message loop
    (async () => {
        try {
            // a voice note: hear it first. If it can't be read, she answers it like any wordless reply, in text.
            let heard = '';
            if (isVoice && wordless && voice.enabled()) {
                sock.sendPresenceUpdate?.('recording', chat).catch?.(() => {});
                heard = await voice.transcribe(msg).catch(() => '');
                if (heard && msg.isGroup) groupSeq = groupChat.observe(chat, speakerName(msg), `(voice note) ${heard}`, msg.sender);
            }
            // "say we have bread": speak exactly those words (no model call); if speech fails, fall through to a normal reply
            if (!wordless && !bareCall && !synthetic && voice.enabled()) {
                const sayWords = voice.sayText(said, msg.quoted?.body);
                if (sayWords) {
                    sock.sendPresenceUpdate?.('recording', chat).catch?.(() => {});
                    const note = await voice.speak(persona, sayWords).catch(() => null);
                    if (note) {
                        const sent = await msg.reply({ audio: note, mimetype: 'audio/ogg; codecs=opus', ptt: true });
                        state.rememberMessage(chat, sent?.key?.id, persona.id);
                        return;
                    }
                }
            }
            // or they asked for one in words: "reply with a voice", "say it out loud"
            const voiceAsked = !heard && !wordless && !bareCall && !synthetic && voice.enabled() && voice.wantsVoice(said);
            const voiceWanted = !!heard || voiceAsked;
            if (!heard) sock.sendPresenceUpdate?.(voiceAsked ? 'recording' : 'composing', chat).catch?.(() => {});
            const key = engine.userKey(persona.id, msg.sender);
            const out = await engine.replyFull(persona.id, key, heard ? `(voice note) ${heard}`.slice(0, MAX_INPUT) : said.slice(0, MAX_INPUT), {
                speaker: speakerName(msg),
                quotedText: quotedPersona ? '' : (msg.quoted?.body || ''),     // replying to her own message: it's already in her memory
                isOwner,
                bareCall,
                groupJid: msg.isGroup ? chat : '',      // per-group notes and recent chat (DMs have none)
                groupSeq,                               // this message's own line in the recent chat (left out of the context)
                viaVoice: heard ? 'heard' : voiceAsked ? 'asked' : '',
                // only the few tools whose words appear in the message are shown to the model; plain chat shows none
                toolBlock: bareCall || synthetic ? '' : tools.promptBlock(tools.select(said))
            });

            // every provider is rate limited: say so in her voice, but at most once a minute per chat, and don't
            // make the notice something people can reply to (that reply would only hit the limit again)
            if (out.capacity) {
                if (Date.now() - (capacityAt.get(chat) || 0) < CAPACITY_NOTICE_MS) return;
                capacityAt.set(chat, Date.now());
                const shown = decorate(persona, out.text);
                markOwn(shown);
                await msg.reply(shown);
                return;
            }

            // the model may ask for a command ([[do: play soft and wet]]). It is only a request: it must name a plugin
            // that opted in, and it still runs through executeCommand as the person who asked.
            let call = null;
            if (out.action && !out.error) {
                call = tools.resolve(out.action);
                if (!call) console.log(`[chatbot:${persona.id}] ignored an action that is not an allowed tool: ${String(out.action).slice(0, 60)}`);
            }

            // a voice reply is never swapped for a sticker-only one
            const wantSticker = out.sticker === 'only' && !voiceWanted;
            if ((!wantSticker || out.error) && out.text) {
                // she heard a voice note, or was asked for one: answer with one (her own voice); if speech fails, fall through to text
                const note = voiceWanted && !out.error ? await voice.speak(persona, out.text).catch(() => null) : null;
                if (note) {
                    const sent = await msg.reply({ audio: note, mimetype: 'audio/ogg; codecs=opus', ptt: true });
                    state.rememberMessage(chat, sent?.key?.id, persona.id);
                } else {
                    await new Promise(r => setTimeout(r, engine.typingDelay(out.text)));
                    const shown = decorate(persona, out.text);
                    markOwn(shown);
                    const sent = await msg.reply(shown);
                    state.rememberMessage(chat, sent?.key?.id, persona.id);
                }
            }
            if (call) await runTool(sock, msg, call, { isOwner, personaId: persona.id, via: 'model' });
            if (!out.error && !call) {
                const s = await stickers.maybeSend(sock, chat, persona, {
                    userText: said, replyText: out.text, mood: out.mood, mode: voiceWanted && out.sticker === 'only' ? 'yes' : out.sticker, reply: wantSticker ? (c => msg.reply(c)) : null
                });
                if (s.sent) state.rememberMessage(chat, s.key?.id, persona.id);
                else if (wantSticker) {            // she wanted a sticker-only reply but none was found: say it in words
                    const shown = decorate(persona, out.text);
                    markOwn(shown);
                    const sent = await msg.reply(shown);
                    state.rememberMessage(chat, sent?.key?.id, persona.id);
                }
            }
        } catch (e) {
            console.error(`[chatbot:${persona.id}] reply failed:`, e?.message || e);
        } finally {
            sock.sendPresenceUpdate?.('paused', chat).catch?.(() => {});
            busy.delete(who);
        }
    })();
    return true;
}

module.exports = { handle, _test: { setExecutor: fn => { executor = fn; }, clearNotices: () => capacityAt.clear() } };
