'use strict';
// Voice replies: text cleanup, per-persona voices, Whisper transcription (fake HTTP), TTS -> Ogg/Opus (real ffmpeg, fake synth).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

process.env.CHATBOT_MEMORY_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-voice-')), 'm.json');
process.env.CHATBOT_GROUP_MEMORY_FILE = path.join(path.dirname(process.env.CHATBOT_MEMORY_FILE), 'g.json');
process.env.GROQ_API_KEYS = 'keyA,keyB';
delete process.env.CHATBOT_VOICE;

const root = path.join(__dirname, '..');
const resolve = p => require.resolve(path.join(root, p));
const posts = [];
let handler = () => ({ data: { text: ' hello   there ' } });
require.cache[resolve('utils/http.js')] = {
    id: resolve('utils/http.js'), filename: resolve('utils/http.js'), loaded: true,
    exports: { post: async (url, body, cfg) => { posts.push({ url, body, cfg }); return handler(cfg); } }
};
const voice = require(resolve('utils/chatbot/voice.js'));
const personas = require(resolve('utils/chatbot/personas.js'));

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }
const sine = () => {                                           // 1 s of a 440 Hz tone as a 16-bit mono WAV, built by hand
    const n = 16000, data = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / 16000) * 12000), i * 2);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
    h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
};
const vnMsg = (o = {}) => ({ type: 'audioMessage', message: { audioMessage: { ptt: true, seconds: 5, ...o } } });

test('every persona has her own voice, and an env var overrides it', () => {
    const names = personas.list().map(p => voice.voiceFor(p).name);
    assert.equal(new Set(names).size, names.length, `voices differ: ${names}`);
    assert.ok(names.every(n => /^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(n)));
    process.env.CHATBOT_VOICE_NYRA = ' en-GB-SoniaNeural ';
    assert.equal(voice.voiceFor(personas.byId('nyra')).name, 'en-GB-SoniaNeural');
    delete process.env.CHATBOT_VOICE_NYRA;
    assert.equal(voice.voiceFor(null).name.endsWith('Neural'), true);
});

test('speakable: actions, emoji, kaomoji, links and tags are removed; empty when nothing sayable is left', () => {
    assert.equal(voice.speakable('*sighs* fine, baka. 🖤 see https://x.io/a (╥﹏╥) <b>ok</b> & done [[mood:sad]]'), 'fine, baka. see b ok b done');
    assert.equal(voice.speakable('Oya, wetin dey happen? Omo!'), 'Oya, wetin dey happen? Omo!');
    assert.equal(voice.speakable('🖤🖤 *giggles*'), '');
    assert.equal(voice.speakable('...'), '');
    const long = voice.speakable('This is a sentence. '.repeat(60));
    assert.ok(long.length <= 450 && long.endsWith('.'));
});

test('isVoiceNote: only recorded voice notes, not music files or other media', () => {
    assert.equal(voice.isVoiceNote(vnMsg()), true);
    assert.equal(voice.isVoiceNote(vnMsg({ ptt: false })), false);
    assert.equal(voice.isVoiceNote({ type: 'imageMessage', message: {} }), false);
    assert.equal(voice.isVoiceNote({ type: 'audioMessage' }), false);
});

test('transcribe: sends the audio to Groq Whisper with a key and returns clean text', async () => {
    posts.length = 0;
    voice._test.setDownloader(async () => Buffer.from('ogg-bytes'));
    assert.equal(await voice.transcribe(vnMsg()), 'hello there');
    assert.equal(posts.length, 1);
    assert.match(posts[0].url, /api\.groq\.com\/openai\/v1\/audio\/transcriptions$/);
    assert.match(posts[0].cfg.headers.Authorization, /^Bearer key[AB]$/);
    assert.equal(posts[0].cfg.headers['Content-Type'], undefined, 'multipart boundary is left to the HTTP client');
    assert.equal(posts[0].body.get('model'), 'whisper-large-v3-turbo');
    assert.equal(posts[0].body.get('file').size, 9);
});

test('transcribe: a failing key falls over to the next; everything failing gives "" (text fallback)', async () => {
    posts.length = 0;
    voice._test.setDownloader(async () => Buffer.from('x'));
    let n = 0;
    handler = () => { if (n++ === 0) throw Object.assign(new Error('rate'), { response: { status: 429, data: { error: { message: 'slow down' } } } }); return { data: { text: 'ok then' } }; };
    assert.equal(await voice.transcribe(vnMsg()), 'ok then');
    assert.equal(posts.length, 2);
    assert.notEqual(posts[0].cfg.headers.Authorization, posts[1].cfg.headers.Authorization);
    handler = () => { throw new Error('down'); };
    assert.equal(await voice.transcribe(vnMsg()), '');
    handler = () => ({ data: { text: ' hello   there ' } });
});

test('transcribe: too long, no download, off switch and no keys all give "" without calling the API', async () => {
    posts.length = 0;
    voice._test.setDownloader(async () => Buffer.from('x'));
    assert.equal(await voice.transcribe(vnMsg({ seconds: 600 })), '');
    voice._test.setDownloader(async () => null);
    assert.equal(await voice.transcribe(vnMsg()), '');
    voice._test.setDownloader(async () => { throw new Error('gone'); });
    assert.equal(await voice.transcribe(vnMsg()), '');
    voice._test.setDownloader(async () => Buffer.from('x'));
    process.env.CHATBOT_VOICE = '0';
    assert.equal(await voice.transcribe(vnMsg()), '');
    delete process.env.CHATBOT_VOICE;
    assert.equal(await voice.transcribe({ type: 'audioMessage' }), '');
    assert.equal(posts.length, 0);
});

test('speak: text -> Ogg/Opus voice note in the persona\'s voice (real ffmpeg)', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
    const asked = [];
    voice._test.setSynth(async (text, v) => { asked.push({ text, voice: v.name }); return sine(); });
    const ogg = await voice.speak(personas.byId('astolfo'), '*waves* Hi there! 🌸');
    assert.deepEqual(asked, [{ text: 'Hi there!', voice: voice.voiceFor(personas.byId('astolfo')).name }]);
    assert.equal(ogg.toString('ascii', 0, 4), 'OggS');
    assert.ok(ogg.includes(Buffer.from('OpusHead')), 'Opus inside Ogg, the voice-note format');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-vn-check-'));
    fs.writeFileSync(path.join(dir, 'a.ogg'), ogg);
    const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path.join(dir, 'a.ogg')]).toString());
    assert.equal(info.streams[0].codec_name, 'opus');
    assert.equal(info.streams[0].channels, 1);
    assert.ok(Number(info.streams[0].duration) > 0.8);
});

test('speak: nothing sayable, a TTS failure, an empty result, a timeout-style error or the off switch all give null', async () => {
    let calls = 0;
    voice._test.setSynth(async () => { calls++; return sine(); });
    assert.equal(await voice.speak(personas.byId('nyra'), '🖤 *giggles*'), null);
    assert.equal(calls, 0, 'no TTS call for nothing to say');
    voice._test.setSynth(async () => { throw new Error('service down'); });
    assert.equal(await voice.speak(personas.byId('nyra'), 'hello'), null);
    voice._test.setSynth(async () => Buffer.alloc(0));
    assert.equal(await voice.speak(personas.byId('nyra'), 'hello'), null);
    voice._test.setSynth(async () => sine());
    process.env.CHATBOT_VOICE = '0';
    assert.equal(await voice.speak(personas.byId('nyra'), 'hello'), null);
    delete process.env.CHATBOT_VOICE;
});

test('wantsVoice: asking for a voice reply in words, and only that', () => {
    for (const yes of ['Reply with a voice', 'Send a voice message son', 'send me a voice note', 'can you reply in a voice note?', 'answer in voice',
        'say it out loud', 'Nyra record a voice note saying hi', 'talk to me in a vn', 'voice note me pls', 'can u speak', 'respond with audio', 'use your voice']) {
        assert.equal(voice.wantsVoice(yes), true, yes);
    }
    for (const no of ['how are you', 'my voice is hoarse today', 'i love her voice', 'that voice acting was great', 'tell me a story', '', null,
        "don't send a voice note", 'no voice please', 'stop talking out loud', 'without a voice message']) {
        assert.equal(voice.wantsVoice(no), false, String(no));
    }
});

test('selfTest reports which stage fails', async () => {
    const voice = require('../utils/chatbot/voice');
    const r = await voice.selfTest({ id: 'nyra' });
    assert.ok(Array.isArray(r.steps) && r.steps.length >= 1);
    assert.equal(r.steps[0].step, 'msedge-tts installed');
});

test('sayText: exact words for "say ..." requests, and nothing for chatty uses of "say"', () => {
    assert.equal(voice.sayText('say we have bread'), 'we have bread');
    assert.equal(voice.sayText('Say "we have bread"'), 'we have bread');
    assert.equal(voice.sayText('pls say: good morning everyone'), 'good morning everyone');
    assert.equal(voice.sayText('can you say hello world'), 'hello world');
    assert.equal(voice.sayText('tts bread is life'), 'bread is life');
    assert.equal(voice.sayText('repeat after me: hi'), 'hi');
    assert.equal(voice.sayText('say this', 'quoted words'), 'quoted words');
    assert.equal(voice.sayText('read it out loud', 'x'), 'x');
    for (const no of ['say it out loud', 'say hi to my mom', 'say something', 'what do you say', 'I say no', '', 'say']) {
        assert.equal(voice.sayText(no), '', no);
    }
});

test("Nyra's voice is the young Ana voice and keeps its pitch through voiceFor", () => {
    const nyra = require('../utils/chatbot/personas').byId('nyra');
    assert.equal(voice.voiceFor(nyra).name, 'en-US-AnaNeural');
    assert.equal(voice.voiceFor(nyra).pitch, '+10Hz');
    process.env.CHATBOT_VOICE_NYRA = 'en-US-JennyNeural';
    try { assert.equal(voice.voiceFor(nyra).name, 'en-US-JennyNeural'); assert.equal(voice.voiceFor(nyra).pitch, '+10Hz'); }
    finally { delete process.env.CHATBOT_VOICE_NYRA; }
});
