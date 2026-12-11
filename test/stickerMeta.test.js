'use strict';
// One pack name / author for every sticker plugin: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
require('./helpers/stubMissing');

const meta = require('../utils/stickerMeta');

const PLUGINS = path.join(__dirname, '..', 'plugins');
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const sources = walk(PLUGINS).filter(f => f.endsWith('.js')).map(f => ({ file: path.relative(PLUGINS, f), src: fs.readFileSync(f, 'utf8') }));

test('the default pack name is Nyra and the no-username author is 𝚴𝚾𝚸𝚨:零', () => {
    assert.equal(meta.PACKNAME, 'Nyra');
    assert.equal(meta.AUTHOR, '𝚴𝚾𝚸𝚨:零');
});

test('authorFor: the sender\'s WhatsApp name, or 𝚴𝚾𝚸𝚨:零 when there is none', () => {
    assert.equal(meta.authorFor({ pushName: 'Akuma' }), 'Akuma');
    assert.equal(meta.authorFor({ pushName: '  𝑨𝒌𝒖𝒎𝒂❀  ' }), '𝑨𝒌𝒖𝒎𝒂❀');
    // serialize.js uses 'User' when WhatsApp sent no name
    for (const none of [{ pushName: 'User' }, { pushName: 'user' }, { pushName: '' }, { pushName: '   ' }, { pushName: undefined }, {}, null, undefined, { pushName: 42 }]) {
        assert.equal(meta.authorFor(none), meta.AUTHOR, JSON.stringify(none));
    }
});

test('authorFor cleans control characters and caps the length (by characters, not bytes)', () => {
    assert.equal(meta.authorFor({ pushName: 'A\nB\tC\u0000D' }), 'A B C D');
    const long = meta.authorFor({ pushName: 'x'.repeat(200) });
    assert.equal(Array.from(long).length, 50);
    const emoji = meta.authorFor({ pushName: '😀'.repeat(80) });
    assert.equal(Array.from(emoji).length, 50);
    assert.ok(!emoji.includes('\uFFFD'), 'never cuts an emoji in half');
});

test('every sticker plugin takes them from utils/stickerMeta', () => {
    const writers = sources.filter(s => s.src.includes('sticker-pack-name'));
    assert.ok(writers.length >= 9, 'found the sticker plugins');
    for (const { file, src } of writers) {
        // the plugins that only wrap a helper (sp/spm build packs, take names its own) are checked below
        if (/^(sp|spm)\.js$/.test(file) && !src.includes('sticker-pack-name')) continue;
        assert.match(src, /utils\/stickerMeta/, `${file} must use the shared pack name / author`);
    }
});

test('no sticker plugin stamps the fixed AUTHOR as the author any more (it is the sender\'s name, via authorFor)', () => {
    const stampers = ['sticker', 'soundsticker', 'tenor', 'klipy', 'pinterest', 'react', 'nsfwreacts', 'take', 'sp', 'spm', 'tg', 'tm'];
    for (const name of stampers) {
        const { src } = sources.find(s => s.file === `${name}.js`);
        assert.match(src, /authorFor/, `${name}.js must use authorFor(msg)`);
        assert.doesNotMatch(src, /AUTHOR: author\b/, `${name}.js still destructures the fixed AUTHOR as the author`);
    }
});

test('.packname saves only the pack name, so the author keeps following the sender\'s current name', () => {
    const { src } = sources.find(s => s.file === 'packname.js');
    assert.doesNotMatch(src, /author\s*:/);
});

test('no plugin hardcodes the old arrangement (𝚴𝚾𝚸𝚨:零 as the pack name, ᴀᴋᴜᴍᴀ零 as the author)', () => {
    for (const { file, src } of sources) {
        assert.doesNotMatch(src, /(packname|PACKNAME)\s*=\s*['"]𝚴𝚾𝚸𝚨:零['"]/, `${file} hardcodes the old pack name`);
        assert.doesNotMatch(src, /(author|AUTHOR|publisher|PUBLISHER)\s*=\s*['"]ᴀᴋᴜᴍᴀ零['"]/, `${file} hardcodes the old author`);
    }
});

test('soundsticker keeps its own special pack name and takes only the author from the shared rule', () => {
    const src = sources.find(s => s.file === 'soundsticker.js').src;
    assert.match(src, /DEFAULT_PACKNAME = '❀𝑬𝒍 𝒔𝒐𝒏𝒊𝒅𝒐 𝒅𝒆 𝑨𝒌𝒖𝒎𝒂❀'/);
    assert.match(src, /authorFor/);
});

test('.sp stamps the sender\'s name on every sticker inside the pack, not only on the pack card', () => {
    const { src } = sources.find(s => s.file === 'sp.js');
    assert.doesNotMatch(src, /'sticker-pack-publisher':\s*PUBLISHER/, 'per-sticker exif must use the publisher argument');
    assert.match(src, /collectStickers\(\{[^}]*publisher: authorFor\(msg\)/);
    assert.match(src, /publisher: authorFor\(msg\)\s*\n\s*\}\);\s*\n\s*scheduleDelete/);
});
