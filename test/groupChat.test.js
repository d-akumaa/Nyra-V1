'use strict';
// Short-term group chat memory: normalised names, rolling window, TTL, off switch.
const test = require('node:test');
const assert = require('node:assert/strict');
const gc = require('../utils/chatbot/groupChat');
const G = 'g1@g.us';
const fresh = () => { gc._test.reset(); gc._test.setClock(null); delete process.env.CHATBOT_GROUP_LISTEN; };

test('cleanName: fancy fonts, decorations and invisible marks become a plain name', () => {
    assert.equal(gc.cleanName('𝔉𝔯𝔞𝔫𝔠𝔬𝔦𝔰'), 'Francois');
    assert.equal(gc.cleanName('𝑨𝒌𝒖𝒎𝒂❀'), 'Akuma');
    assert.equal(gc.cleanName('⁨Ada⁩ ✨'), 'Ada');
    assert.equal(gc.cleanName('F𝖗𝖺nçóis愛'), 'Françóis愛');
    assert.equal(gc.cleanName('✨✨'), '✨✨', 'a name made only of symbols is kept rather than lost');
    assert.equal(gc.cleanName('User'), '');
    assert.equal(gc.cleanName(''), '');
    assert.equal(Array.from(gc.cleanName('x'.repeat(100))).length, 24);
});

test('observe / recent: oldest first, last n, the answered message can be skipped, lines are cleaned and capped', () => {
    fresh();
    const a = gc.observe(G, 'Ada', 'first');
    gc.observe(G, '𝔉𝔯𝔞𝔫𝔠𝔬𝔦𝔰', '@⁨Ada⁩  second\nline');
    const c = gc.observe(G, '', 'third');
    assert.ok(a > 0 && c > a);
    assert.deepEqual(gc.recent(G), ['Ada: first', 'Francois: @Ada second line', 'someone: third']);
    assert.deepEqual(gc.recent(G, 2), ['Francois: @Ada second line', 'someone: third']);
    assert.deepEqual(gc.recent(G, 10, { skipSeq: c }), ['Ada: first', 'Francois: @Ada second line']);
    assert.deepEqual(gc.recent('other@g.us'), []);
    assert.equal(gc.observe(G, 'Ada', '   '), 0);
    assert.equal(Array.from(gc.recent(G, 1)[0]).length <= 'someone: '.length + 220, true);
    gc.observe(G, 'Ada', 'y'.repeat(500));
    assert.equal(Array.from(gc.recent(G, 1)[0].replace('Ada: ', '')).length, 220);
});

test('window: at most 120 lines per group, nothing older than 12 hours, clear and the off switch', () => {
    fresh();
    let t = 1_000_000; gc._test.setClock(() => t);
    for (let i = 0; i < 160; i++) gc.observe(G, 'Ada', `m${i}`);
    assert.equal(gc.count(G), 120);
    assert.equal(gc.recent(G, 200)[0], 'Ada: m40');
    t += 13 * 3600 * 1000;
    assert.deepEqual(gc.recent(G), [], 'stale lines are not shown');
    gc.observe(G, 'Ada', 'fresh');
    assert.deepEqual(gc.recent(G), ['Ada: fresh']);
    assert.equal(gc.clear(G) > 0, true);
    assert.equal(gc.count(G), 0);
    process.env.CHATBOT_GROUP_LISTEN = '0';
    assert.equal(gc.observe(G, 'Ada', 'hello'), 0);
    assert.deepEqual(gc.recent(G), []);
    fresh();
});
