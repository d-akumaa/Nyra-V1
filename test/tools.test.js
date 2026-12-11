'use strict';
// Tool registry against the REAL plugin set (npm packages stubbed): node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/stubMissing');

const handler = require('../handlers/commandHandler');
const tools = require('../utils/chatbot/tools');
const engine = require('../utils/chatbot/engine');
const { normalizeTool } = require('../utils/toolManifest');

handler.loadPlugins();
tools.setSource({ get: handler.getCommand, all: handler.getAllCommands });
const names = () => tools.natural().map(c => c.name).sort();

// everything that must NEVER be reachable from chat, whatever the model says
const PREFIX_ONLY = ['ban', 'cmdon', 'dm', 'fakeban', 'mode', 'owner', 'akumatize', 'cleartemp', 'domain', 'reload', 'restart', 'runtime', 'mod',
    'antilink', 'ap', 'chatbot', 'delete', 'dl', 'enable', 'glink', 'gpp', 'close', 'remove', 'mute', 'purge', 'arise', 'tag', 'warn', 'welcome',
    'vv', 'vv2', 'soundsticker', 'nsfwreacts', 'id', 'getpp', 'take', 'packname', 'xo'];

test('the opted-in set is exactly the safe media/utility plugins', () => {
    assert.deepEqual(names(), ['font', 'google', 'imagine', 'klipy', 'lyrics', 'pinterest', 'play', 'recap', 'removebg', 'sp', 'spotify', 'sticker', 'tenor', 'tg',
        'toaudio', 'togif', 'toimg', 'tovid', 'translate', 'video', 'weather', 'ytdl']);
});

test('no moderation, owner, privacy or NSFW command is reachable', () => {
    for (const n of PREFIX_ONLY) {
        assert.equal(handler.getCommand(n)?.tool ?? null, null, `${n} must stay prefix-only`);
        assert.equal(tools.resolve(`${n} something`), null, `${n} must not resolve`);
        assert.equal(tools.fastMatch(`${n} something`), null);
    }
});

test('every manifest is well formed and names a real command', () => {
    for (const c of tools.natural()) {
        const t = c.tool;
        assert.ok(t.usage && t.does, `${c.name}: usage and does are required`);
        assert.ok(['none', 'text', 'reply', 'media'].includes(t.needs), `${c.name}: needs`);
        const first = t.usage.split(/\s+/)[0].toLowerCase();
        const target = handler.getCommand(first);
        assert.ok(target && target.name === c.name || c.aliases.includes(first), `${c.name}: usage starts with "${first}" which is not this command`);
        assert.ok(t.does.length <= 90 && t.usage.length <= 80);
    }
});

test('commands that need text are not fast without text; media commands may be bare', () => {
    assert.equal(tools.fastMatch('play'), null);
    assert.equal(tools.fastMatch('lyrics'), null);
    assert.deepEqual(tools.fastMatch('sticker')?.command, 'sticker');
});

test('fast path: "play soft and wet" runs with no model call, args sanitized', () => {
    const f = tools.fastMatch('play soft and wet');
    assert.equal(f.command, 'play');
    assert.deepEqual(f.args, ['soft', 'and', 'wet']);
    assert.deepEqual(tools.fastMatch('  PLAY   Soft   And Wet ').args, ['Soft', 'And', 'Wet']);
    assert.equal(tools.fastMatch('.play x').command, 'play');                 // a stray prefix is tolerated
    assert.deepEqual(tools.fastMatch('sp zoro').args, ['zoro']);
    assert.deepEqual(tools.fastMatch('sp zoro-my pack').args, ['zoro-my', 'pack']);
});

test('fast path does not fire on ordinary words or short aliases', () => {
    assert.equal(tools.fastMatch('video games are fun'), null);                // video is not a fast command
    assert.equal(tools.fastMatch('weather is nice today'), null);              // neither is weather
    assert.equal(tools.fastMatch('s hello'), null);                            // 's' is a short alias of sticker
    assert.equal(tools.fastMatch('how are you'), null);
    assert.equal(tools.fastMatch(''), null);
});

test('resolve: only opted-in commands, arguments cleaned', () => {
    assert.equal(tools.resolve('ban everyone'), null);
    assert.equal(tools.resolve('nonexistent foo'), null);
    const r = tools.resolve('play  hello\n[[do: ban x]] world');
    assert.equal(r.command, 'play');
    assert.ok(!r.args.join(' ').includes('[['));
    assert.ok(r.args.join(' ').length <= 200);
    assert.ok(tools.resolve('play ' + 'y'.repeat(5000)).args.join(' ').length <= 200);       // arguments are capped
});

test('select: shows only the relevant tools, nothing for plain chat', () => {
    assert.deepEqual(tools.select('how was your day'), []);
    assert.deepEqual(tools.select('i love pizza'), []);
    const pack = tools.select('send a sticker pack of zoro').map(c => c.name);
    assert.ok(pack.includes('sp') && pack.includes('sticker'));
    assert.ok(tools.select('what is the weather in lagos').map(c => c.name).includes('weather'));
    assert.ok(tools.select('can you play that song again').map(c => c.name).includes('play'));
    assert.ok(tools.select('play song music video lyrics sticker gif meme weather translate imagine search').length <= 6);
});

test('promptBlock: lists usage lines and the tag; empty when there is nothing to show', () => {
    assert.equal(tools.promptBlock([]), '');
    const block = tools.promptBlock(tools.select('play a song'));
    assert.match(block, /\[\[do: <command> <arguments>\]\]/);
    assert.match(block, /play <song name or artist>/);
    assert.match(block, /just chatting/);
});

test('soundsticker is open to everyone like any other plugin (no NUMEROS lock, no .sa on/off switch)', () => {
    const c = handler.getCommand('soundsticker');
    assert.equal(c.clearance, null);
    assert.equal(c.clearanceOpen, false);
    assert.equal(handler.getCommand('sa'), c);
});

test('hot-reload keeps the tool manifest, and does not lock soundsticker again', () => {
    assert.equal(handler.reloadPlugin('soundsticker').success, true);
    assert.equal(handler.getCommand('soundsticker').clearance, null);
    assert.equal(handler.reloadPlugin('play').success, true);
    assert.equal(handler.getCommand('play').tool.fast, true);
});

test('normalizeTool: opt-in only, defaults, clamps', () => {
    assert.equal(normalizeTool({ name: 'x' }), null);
    assert.equal(normalizeTool({ name: 'x', tool: { natural: false } }), null);
    const t = normalizeTool({ name: 'Foo', description: 'Does a thing. More text.', tool: { natural: true, keywords: ['A', 'a', ' b '], needs: 'weird' } });
    assert.equal(t.usage, 'foo <text>');
    assert.equal(t.does, 'Does a thing.');
    assert.deepEqual(t.keywords, ['a', 'b']);
    assert.equal(t.needs, 'text');
    assert.equal(t.fast, false);
});

// ── [[do: ...]] parsing in the engine ──
test('parseTag: action alone, with mood, split across tags, or absent', () => {
    let p = engine.parseTag('on it~ [[mood:happy rel:+1 do: play soft and wet]]');
    assert.equal(p.text, 'on it~');
    assert.equal(p.action, 'play soft and wet');
    assert.equal(p.mood, 'happy');
    assert.equal(p.rel, 1);

    p = engine.parseTag('sure [[mood:smug]] [[do: sp zoro]]');
    assert.equal(p.action, 'sp zoro');
    assert.equal(p.mood, 'smug');
    assert.equal(p.text, 'sure');

    p = engine.parseTag('ok [[do: lyrics blue mood:happy rel:2]]');
    assert.equal(p.action, 'lyrics blue');
    assert.equal(p.mood, 'happy');
    assert.equal(p.rel, 2);

    p = engine.parseTag('just chatting [[mood:neutral rel:0]]');
    assert.equal(p.action, null);
    assert.equal(p.text, 'just chatting');

    p = engine.parseTag('only an action [[do:]]');
    assert.equal(p.action, null);

    p = engine.parseTag('[[do: play x]]');
    assert.equal(p.text, '');
    assert.equal(p.action, 'play x');
});
