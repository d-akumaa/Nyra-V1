const test = require('node:test');
const assert = require('node:assert');
const as = require('../utils/audioSticker');

const varint = n => { const o = []; while (n > 0x7f) { o.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); } o.push(n); return Buffer.from(o); };
const field = (num, p) => Buffer.concat([varint(num * 8 + 2), varint(p.length), p]);

// Fake WAProto: decoders just tag what bytes they were given.
function fakeProto() {
    return {
        Message: {
            decode: () => ({ decoded: true }),
            StickerMessage: { decode: b => ({ fileSha256: Buffer.from('sha-1'), raw: b.toString('latin1') }) },
            AudioMessage: { decode: b => ({ url: 'aud:' + b.toString('latin1') }) }
        }
    };
}

const sticker = Buffer.concat([field(1, Buffer.from('x')), field(26, Buffer.from('SOUND'))]);
const inner = field(26, sticker);                 // Message{ stickerMessage }
const wrapped = field(134, field(1, inner));      // Message{ audioStickerMessage{ message } }

test('fields walks length-delimited, varint and fixed fields', () => {
    const buf = Buffer.concat([Buffer.from([0x08, 0x96, 0x01]), Buffer.from([0x15, 1, 2, 3, 4]), field(2, Buffer.from('hi'))]);
    const f = as._internals.fields(buf);
    assert.strictEqual(f.length, 1);
    assert.strictEqual(f[0].fn, 2);
    assert.strictEqual(f[0].data.toString(), 'hi');
});

test('fields never throws on truncated input', () => {
    assert.deepStrictEqual(as._internals.fields(Buffer.from([0x12, 0x50, 1])), []);
});

test('install wraps decode: sticker exposed, sound remembered by sha', () => {
    const proto = fakeProto();
    assert.ok(as.install(proto));
    const m = proto.Message.decode(wrapped);
    assert.ok(m.stickerMessage, 'sticker is surfaced as a normal stickerMessage');
    const audio = as.audioFor({ fileSha256: Buffer.from('sha-1') });
    assert.strictEqual(audio.url, 'aud:SOUND');
});

test('audioFor accepts a base64 hash and returns null for unknown stickers', () => {
    assert.ok(as.audioFor({ fileSha256: Buffer.from('sha-1').toString('base64') }));
    assert.strictEqual(as.audioFor({ fileSha256: Buffer.from('nope') }), null);
    assert.strictEqual(as.audioFor(null), null);
});

test('plain messages and reader-style nested decodes are untouched', () => {
    const proto = fakeProto();
    as._internals.registry.clear();
    // second install on a fresh proto still works because install() is per-process idempotent: use parse directly
    const got = as._internals.parse(wrapped, proto);
    assert.strictEqual(got.audio.url, 'aud:SOUND');
    assert.strictEqual(as._internals.parse(field(1, Buffer.from('hello')), proto), null);
});
