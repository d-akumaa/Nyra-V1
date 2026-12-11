'use strict';
// .sp search relevance: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/stubMissing');
const { rankPins, queryWords, bigPin, weave, lightShuffle } = require('../plugins/sp')._internals;

const pin = (id, text, size = '236x') => ({ image: `https://i.pinimg.com/${size}/aa/bb/${id}.jpg`, title: text });

test('queryWords drops filler words and short bits', () => {
    assert.deepEqual(queryWords('the Naruto sticker pack'), ['naruto']);
    assert.deepEqual(queryWords('Spider-Man memes'), ['spider', 'man']);
    assert.deepEqual(queryWords(''), []);
});

test('pins whose own text is about something else are thrown away', () => {
    const { match, unknown } = rankPins([
        pin('1', 'Naruto Uzumaki sticker'), pin('2', 'Beach sunset wallpaper'), pin('3', 'cute dog'), pin('4', 'naruto shippuden art')
    ], 'naruto');
    assert.equal(match.length, 2);
    assert.equal(unknown.length, 0);
});

test('pins with no text are kept only as filler, after the matching ones', () => {
    const { match, unknown } = rankPins([{ image: 'https://i.pinimg.com/736x/a/b/9.jpg' }, pin('1', 'naruto')], 'naruto');
    assert.equal(match.length, 1);
    assert.equal(unknown.length, 1);
});

test('more matching words rank higher', () => {
    const { match } = rankPins([pin('1', 'spider'), pin('2', 'spider man homecoming')], 'spider man');
    assert.match(match[0].url, /2\.jpg/);
});

test('tiny thumbnails are dropped, small ones upgraded, duplicates removed', () => {
    const { match } = rankPins([pin('1', 'naruto', '75x75'), pin('2', 'naruto', '236x'), pin('2', 'naruto', '474x')], 'naruto');
    assert.equal(match.length, 1);
    assert.match(match[0].url, /\/736x\/.*2\.jpg/);
    assert.equal(bigPin('https://example.com/a.png'), 'https://example.com/a.png');
});

test('weave puts the better source first, two to one', () => {
    assert.deepEqual(weave(['m1', 'm2', 'm3', 'm4'], ['p1', 'p2'], 2), ['m1', 'm2', 'p1', 'm3', 'm4', 'p2']);
    assert.deepEqual(weave([], ['p1']), ['p1']);
});

test('lightShuffle keeps the relevance order between groups', () => {
    const arr = Array.from({ length: 24 }, (_, i) => i);
    const out = lightShuffle(arr, 8);
    assert.equal(out.length, 24);
    for (let g = 0; g < 3; g++) assert.deepEqual([...out.slice(g * 8, g * 8 + 8)].sort((a, b) => a - b), arr.slice(g * 8, g * 8 + 8));
});
