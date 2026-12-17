'use strict';
/**
 * Voice replies: a persona answers a voice note with a voice note, in her own voice.
 *
 *   hear:  the voice note is transcribed with Groq Whisper (the same free Groq keys the chatbot already uses).
 *   speak: her text reply is turned into speech with Microsoft Edge's free neural voices (npm `msedge-tts`, no key),
 *          then converted to an Ogg/Opus voice note with ffmpeg. Each persona has her own voice (personas.js,
 *          `voice`), overridable with CHATBOT_VOICE_<ID>=en-GB-SoniaNeural.
 *
 * Everything here fails soft: no Groq key, a long note, a TTS outage, a missing `msedge-tts` package or ffmpeg ->
 * transcribe()/speak() return ''/null and the router answers in text exactly as before.
 *
 * Env: CHATBOT_VOICE=0 turns it off · CHATBOT_VOICE_MAX_SECONDS=60 (longer notes are not transcribed)
 *      CHATBOT_STT_MODEL=whisper-large-v3-turbo · CHATBOT_VOICE_<ID>=<Edge voice name>
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const personas = require('./personas');

const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const enabled = () => process.env.CHATBOT_VOICE !== '0';
const MAX_SECONDS = () => num(process.env.CHATBOT_VOICE_MAX_SECONDS, 60);
const MAX_BYTES = 4 * 1024 * 1024;
const STT_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const STT_MODEL = () => process.env.CHATBOT_STT_MODEL || 'whisper-large-v3-turbo';
const TTS_MAX_CHARS = 450;
const TTS_TIMEOUT_MS = 25000;
const FALLBACK_VOICE = { name: 'en-US-AvaMultilingualNeural' };

const withTimeout = (p, ms, what) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
    Promise.resolve(p).then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
});

// ───────────── hearing: voice note -> text ─────────────
let download = async audioMessage => {
    const { downloadContentFromMessage } = require('@whiskeysockets/baileys');     // lazy: not needed to load this file
    const chunks = [];
    for await (const c of await downloadContentFromMessage(audioMessage, 'audio')) {
        chunks.push(c);
        if (chunks.reduce((n, x) => n + x.length, 0) > MAX_BYTES) return null;      // too big, stop early
    }
    return Buffer.concat(chunks);
};
let sttRound = 0;

/** Is this a recorded voice note (not a music file or other audio)? */
const isVoiceNote = msg => msg?.type === 'audioMessage' && msg.message?.audioMessage?.ptt === true;

// "reply with a voice", "send a voice message", "say it out loud", "answer in a voice note": a text message asking for one
const ASK_VOICE = [
    /\b(?:send|sent|sending|reply|respond|answer|say|speak|talk|give|record|use|try)\b[^.!?\n]{0,30}?\b(?:voice[\s-]?(?:note|message|msg|memo|reply|clip)s?|voice|vn|audio)\b/i,
    /\b(?:in|with|via|by|through|using)\s+(?:a\s+|your\s+|ur\s+)?(?:voice[\s-]?(?:note|message|msg|memo)?|vn)\b/i,
    /\bvoice[\s-]?(?:note|message|msg)\s+(?:me|pls|please|now)\b/i,
    /\b(?:out\s+loud|aloud)\b/i,
    /\bcan\s+(?:you|u)\s+(?:speak|talk)\b/i
];
const NO_VOICE = /\b(?:don'?t|dont|do\s+not|no|stop|never|without|not)\b[^.!?\n]{0,20}\b(?:voice|vn|audio|aloud|out\s+loud)\b/i;
/** Did this text message ask for the answer as a voice note? (the person did not send one) */
const wantsVoice = text => { const t = String(text || ''); return !!t && !NO_VOICE.test(t) && ASK_VOICE.some(re => re.test(t)); };

// "say we have bread", "tts hello world", "repeat after me: ...": read these exact words aloud (no model involved)
const SAY_RE = /^(?:(?:hey|yo|hi)[\s,]+)?(?:(?:please|pls|plz)[\s,]+)?(?:(?:can|could|will|would)\s+(?:you|u)\s+)?(?:(?:please|pls|plz)[\s,]+)?(?:say|tts|repeat\s+after\s+me|read\s+out|read\s+aloud)\b[\s:,\-]*(.+)$/is;
const SAY_NOT = /^(?:something|anything|a\s|an\s|sth|what|why|how|it\b|that\b|you\b|me\b|hi\s+to|hello\s+to|hey\s+to|bye\s+to|goodbye\s+to|more|less|so\b|again\b|out\s+loud|aloud|yes\b|no\b)/i;
const SAY_THIS = /^(?:say|read|tts|speak)\s+(?:this|that|it)(?:\s+(?:out\s+loud|aloud))?\W*$/i;
/** The exact words to speak for a "say ..." request ('' when it is not one). `quoted` = the replied-to text, for "say this". */
function sayText(text, quoted = '') {
    const t = String(text || '').trim();
    if (!t) return '';
    if (SAY_THIS.test(t)) return String(quoted || '').trim().slice(0, 1000);
    const m = SAY_RE.exec(t);
    if (!m) return '';
    const words = m[1].trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
    if (!words || SAY_NOT.test(words)) return '';
    return words.slice(0, 1000);
}

/** What was said in this voice note: text, or '' when it can't be read (no key, too long, silence, API trouble). */
async function transcribe(msg) {
    const a = msg?.message?.audioMessage;
    if (!enabled() || !a) return '';
    if (Number(a.seconds) > MAX_SECONDS()) { console.log(`[chatbot-voice] voice note too long (${a.seconds}s), not transcribed`); return ''; }
    const keys = require('./engine').groupKeys();
    if (!keys.length) return '';
    let buf;
    try { buf = await download(a); } catch (e) { console.warn('[chatbot-voice] could not download the voice note:', e?.message || e); return ''; }
    if (!buf || !buf.length || buf.length > MAX_BYTES) return '';

    const http = require('../http');
    for (let i = 0; i < keys.length; i++) {                           // rotate keys; a failing key falls over to the next
        const key = keys[(sttRound + i) % keys.length];
        try {
            const form = new FormData();
            form.append('file', new Blob([buf], { type: 'audio/ogg' }), 'voice.ogg');
            form.append('model', STT_MODEL());
            form.append('response_format', 'json');
            form.append('temperature', '0');
            const res = await http.post(STT_URL, form, { headers: { Authorization: `Bearer ${key}` }, timeout: 30000, maxBodyLength: Infinity });
            sttRound = (sttRound + i + 1) % keys.length;
            const text = String(res?.data?.text || '').replace(/\s+/g, ' ').trim();
            return text.slice(0, 800);
        } catch (e) {
            console.warn(`[chatbot-voice] transcription failed with key …${key.slice(-4)}:`, e?.response?.status || '', e?.response?.data?.error?.message || e?.message || e);
        }
    }
    return '';
}

// ───────────── speaking: text -> voice note ─────────────
/** Her words as something a voice can read: no *actions*, emoji, kaomoji, links or markup; short. '' when nothing is left. */
function speakable(text) {
    let v = String(text || '')
        .replace(/\[\[[^\]]*\]\]?/g, ' ')
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/\*[^*\n]*\*/g, ' ')                                   // *tiny actions*
        .replace(/\([^\p{L}\p{N})]*\)/gu, ' ')                          // kaomoji like (╥﹏╥)
        .replace(/[^\p{L}\p{N}\s.,!?;:'’"()\-…~]/gu, ' ')               // emoji, symbols, anything SSML could choke on
        .replace(/\s+/g, ' ').trim();
    if (v.length > TTS_MAX_CHARS) {
        const cut = v.slice(0, TTS_MAX_CHARS);
        const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
        v = (end > 100 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '')).trim();
    }
    return (v.match(/\p{L}/gu) || []).length >= 2 ? v : '';
}

/** The Edge voice for a persona: { name, rate? }. */
function voiceFor(persona) {
    const env = process.env[`CHATBOT_VOICE_${String(persona?.id || '').toUpperCase()}`];
    return env ? { ...(persona?.voice || {}), name: env.trim() } : (persona?.voice || FALLBACK_VOICE);
}

/** Edge neural TTS -> a WebM/Opus Buffer. Needs the `msedge-tts` package (listed in package.json). */
let synth = async (text, voice) => {
    const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');     // lazy: a missing package only disables voice
    const tts = new MsEdgeTTS();
    try {
        await tts.setMetadata(voice.name, OUTPUT_FORMAT.WEBM_24KHZ_16BIT_MONO_OPUS);
        const prosody = {};
        if (voice.rate && voice.rate !== 1) prosody.rate = voice.rate;
        if (voice.pitch) prosody.pitch = voice.pitch;                    // e.g. '+8Hz': higher = younger
        const { audioStream } = await tts.toStream(text, Object.keys(prosody).length ? prosody : undefined);
        return await new Promise((resolve, reject) => {
            const chunks = [];
            audioStream.on('data', c => chunks.push(c));
            audioStream.on('error', reject);
            audioStream.on('end', () => resolve(Buffer.concat(chunks)));
            audioStream.on('close', () => resolve(Buffer.concat(chunks)));      // (resolving twice is harmless)
        });
    } finally { try { tts.close?.(); } catch { /* already closed */ } }
};

/** Any audio Buffer -> Ogg/Opus mono 48 kHz, the format WhatsApp plays as a voice note. */
function toVoiceNote(buf) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-vn-'));
    const inp = path.join(dir, 'in.bin'), out = path.join(dir, 'out.ogg');
    fs.writeFileSync(inp, buf);
    return new Promise((resolve, reject) => {
        execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', inp, '-vn', '-c:a', 'libopus', '-b:a', '32k', '-ar', '48000', '-ac', '1', '-application', 'voip', '-f', 'ogg', out],
            { timeout: 30000 }, (err, _o, stderr) => {
                try {
                    if (err) return reject(new Error(String(stderr || err.message).slice(-200)));
                    const ogg = fs.readFileSync(out);
                    ogg.length ? resolve(ogg) : reject(new Error('ffmpeg made an empty file'));
                } catch (e) { reject(e); }
                finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp dir cleanup */ } }
            });
    });
}

/** Runs every stage of speaking and says which one broke: [{ step, ok, info }], plus the finished note when it all works. */
async function selfTest(persona, text = 'Hello, this is a voice test. If you can hear me, voice replies work.') {
    const steps = []; let note = null;
    const step = async (name, fn) => {
        try { const info = await fn(); steps.push({ step: name, ok: true, info: info || '' }); return true; }
        catch (e) { steps.push({ step: name, ok: false, info: String(e?.message || e).slice(0, 200) }); return false; }
    };
    if (process.env.CHATBOT_VOICE === '0') return { steps: [{ step: 'switch', ok: false, info: 'CHATBOT_VOICE=0 turns voice off' }], note };
    let raw;
    if (!await step('msedge-tts installed', () => { require('msedge-tts'); })) return { steps, note };
    if (!await step('text to speech (Edge)', async () => { raw = await withTimeout(synth(text, voiceFor(persona)), TTS_TIMEOUT_MS, 'text-to-speech'); if (!raw?.length) throw new Error('empty audio'); return `${raw.length} bytes, ${voiceFor(persona).name}`; })) return { steps, note };
    if (!await step('ffmpeg to Ogg/Opus', async () => { note = await toVoiceNote(raw); return `${note.length} bytes`; })) return { steps, note };
    const keys = (() => { try { return require('./engine').groupKeys(); } catch { return []; } })();
    steps.push({ step: 'Groq key for listening', ok: keys.length > 0, info: keys.length ? `${keys.length} key(s)` : 'no GROQ_API_KEYS: voice notes cannot be transcribed' });
    return { steps, note };
}

/** A ready-to-send Ogg/Opus voice note Buffer of `text` in the persona's voice, or null (then send text instead). */
async function speak(persona, text) {
    if (!enabled()) return null;
    const t = speakable(text);
    if (!t) return null;
    try {
        const raw = await withTimeout(synth(t, voiceFor(persona)), TTS_TIMEOUT_MS, 'text-to-speech');
        if (!raw || !raw.length) throw new Error('empty audio');
        return await toVoiceNote(raw);
    } catch (e) {
        const hint = e?.code === 'MODULE_NOT_FOUND' ? ' (the msedge-tts package is not installed on this server: run npm install)'
            : /ENOENT/.test(String(e?.message)) ? ' (ffmpeg was not found on this server)' : '';
        console.warn(`[chatbot-voice] ${persona?.id || '?'} could not speak, replying in text${hint}:`, e?.message || e);
        return null;
    }
}

module.exports = {
    enabled, selfTest, isVoiceNote, wantsVoice, sayText, transcribe, speak, speakable, voiceFor, toVoiceNote,
    _test: { setSynth: fn => { synth = fn; }, setDownloader: fn => { download = fn; } }
};
