'use strict';
// Unit tests for the Groq key pool: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { KeyPool, parseKeys, parseDuration, classify } = require('../utils/chatbot/keypool');

const SEC = 1000, MIN = 60 * SEC;
let clock = 0;
const make = (keys = ['A', 'B', 'C'], models = ['m1', 'm2']) => {
    clock = 1_000_000;
    const p = new KeyPool({ models, now: () => clock });
    p.setKeys(keys);
    return p;
};
const order = p => p.attempts().map(a => `${a.key}/${a.model}`);

test('parseKeys: commas, spaces, newlines, duplicates and empties', () => {
    assert.deepEqual(parseKeys('a,b', 'b\nc', '', undefined, ' d ; e'), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(parseKeys(), []);
});

test('parseDuration: plain seconds and Groq-style durations', () => {
    assert.equal(parseDuration('30'), 30000);
    assert.equal(parseDuration('7.66s'), 7660);
    assert.equal(parseDuration('2m59.56s'), 179560);
    assert.equal(parseDuration('250ms'), 250);
    assert.equal(parseDuration('1h'), 3600000);
    assert.equal(parseDuration('soon'), 0);
    assert.equal(parseDuration(undefined), 0);
});

test('classify: rate limit, bad key, bad model, everything else', () => {
    assert.deepEqual(classify({ status: 429, headers: { 'retry-after': '12' } }), { type: 'rate', retryAfterMs: 12000 });
    assert.deepEqual(classify({ status: 429, headers: { 'x-ratelimit-reset-tokens': '2.5s' } }), { type: 'rate', retryAfterMs: 2500 });
    assert.deepEqual(classify({ status: 429 }), { type: 'rate', retryAfterMs: 0 });
    assert.equal(classify({ status: 401 }).type, 'badkey');
    assert.equal(classify({ status: 403 }).type, 'badkey');
    assert.equal(classify({ status: 404, detail: 'The model `x` does not exist' }).type, 'badmodel');
    assert.equal(classify({ status: 400, detail: 'model has been decommissioned' }).type, 'badmodel');
    assert.equal(classify({ status: 400, detail: 'bad json' }).type, 'error');
    assert.equal(classify({ status: 503 }).type, 'error');
    assert.equal(classify({ message: 'timeout of 15000ms exceeded' }).type, 'error');
});

test('rotation: each request starts on the next key, best model first', () => {
    const p = make();
    assert.deepEqual(order(p), ['A/m1', 'B/m1', 'C/m1', 'A/m2', 'B/m2', 'C/m2']);
    assert.deepEqual(order(p), ['B/m1', 'C/m1', 'A/m1', 'B/m2', 'C/m2', 'A/m2']);
    assert.deepEqual(order(p), ['C/m1', 'A/m1', 'B/m1', 'C/m2', 'A/m2', 'B/m2']);
    assert.deepEqual(order(p)[0], 'A/m1');
});

test('rotation with two keys alternates A, B, A, B', () => {
    const p = make(['A', 'B'], ['m1']);
    assert.deepEqual([1, 2, 3, 4].map(() => p.attempts()[0].key), ['A', 'B', 'A', 'B']);
});

test('a rate-limited pair rests for what the API asked, clamped, then comes back', () => {
    const p = make(['A', 'B'], ['m1']);
    const [a] = p.attempts();
    p.report(a, { type: 'rate', retryAfterMs: 30 * SEC });
    assert.equal(p.usable(a), false);
    assert.deepEqual(order(p), ['B/m1']);
    clock += 29 * SEC;
    assert.equal(p.usable(a), false);
    clock += 2 * SEC;
    assert.equal(p.usable(a), true);
    // clamps: too short -> 5s, too long -> 15 min, unknown -> 60s
    p.report(a, { type: 'rate', retryAfterMs: 1 });
    clock += 5 * SEC + 1;
    assert.equal(p.usable(a), true);
    p.report(a, { type: 'rate', retryAfterMs: 5 * 3600 * 1000 });
    clock += 15 * MIN - 1;
    assert.equal(p.usable(a), false);
    clock += 2;
    assert.equal(p.usable(a), true);
    p.report(a, { type: 'rate' });
    clock += 59 * SEC;
    assert.equal(p.usable(a), false);
    clock += 2 * SEC;
    assert.equal(p.usable(a), true);
});

test('rate limits are per key AND model: the same key still serves its other model', () => {
    const p = make(['A'], ['m1', 'm2']);
    const [a] = p.attempts();
    assert.equal(a.model, 'm1');
    p.report(a, { type: 'rate', retryAfterMs: MIN });
    assert.deepEqual(order(p), ['A/m2']);
});

test('a rejected key is skipped for an hour, all its models', () => {
    const p = make(['A', 'B'], ['m1', 'm2']);
    p.report({ key: 'A', model: 'm1' }, { type: 'badkey' });
    assert.ok(order(p).every(x => x.startsWith('B/')));
    clock += 59 * MIN;
    assert.ok(order(p).every(x => x.startsWith('B/')));
    clock += 2 * MIN;
    assert.ok(order(p).some(x => x.startsWith('A/')));
});

test('a model a key cannot use is dropped for that key for good', () => {
    const p = make(['A', 'B'], ['m1', 'm2']);
    p.report({ key: 'A', model: 'm1' }, { type: 'badmodel' });
    clock += 24 * 3600 * 1000;
    assert.ok(!order(p).includes('A/m1'));
    assert.ok(order(p).includes('B/m1'));
});

test('other failures (timeout, 5xx) rest the pair for 15 seconds', () => {
    const p = make(['A'], ['m1']);
    const [a] = p.attempts();
    p.report(a, { type: 'error' });
    assert.equal(p.usable(a), false);
    clock += 16 * SEC;
    assert.equal(p.usable(a), true);
});

test('a success clears a pair rest', () => {
    const p = make(['A'], ['m1']);
    const [a] = p.attempts();
    p.report(a, { type: 'rate', retryAfterMs: 10 * MIN });
    p.report(a, { type: 'ok' });
    assert.equal(p.usable(a), true);
});

test('all resting -> no attempts; status counts what is ready', () => {
    const p = make(['A', 'B'], ['m1']);
    for (const a of p.attempts()) p.report(a, { type: 'rate', retryAfterMs: MIN });
    assert.deepEqual(p.attempts(), []);
    assert.deepEqual(p.status(), { keys: 2, models: 1, ready: 0, total: 2 });
    clock += 61 * SEC;
    assert.equal(p.status().ready, 2);
});

test('setKeys: a removed key is forgotten, a new key joins the rotation', () => {
    const p = make(['A', 'B'], ['m1']);
    p.report({ key: 'A', model: 'm1' }, { type: 'badkey' });
    p.setKeys(['B', 'C']);
    assert.ok(order(p).includes('C/m1'));
    p.setKeys(['A', 'B']);                       // A comes back after being removed: no stale penalty
    assert.ok(order(p).includes('A/m1'));
});

test('no keys -> no attempts', () => {
    assert.deepEqual(make([]).attempts(), []);
});
