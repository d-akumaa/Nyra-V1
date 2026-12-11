'use strict';
// .take on a whole sticker pack: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const zlib = require('zlib');
require('./helpers/stubMissing');
const { encryptMedia, makeZip } = require('../plugins/sp')._internals;
const sp = require('../utils/stickerPack');

// A zip whose entries are DEFLATED (method 8), like most real-world zips
function deflateZip(files) {
    const parts = []; const central = []; let offset = 0;
    for (const f of files) {
        const name = Buffer.from(f.name);
        const comp = zlib.deflateRawSync(f.data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
        local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(f.data.length, 22); local.writeUInt16LE(name.length, 26);
        parts.push(local, name, comp);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(f.data.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
        central.push(cd, name);
        offset += 30 + name.length + comp.length;
    }
    const cdBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, cdBuf, eocd]);
}

const files = [
    { name: '00_aaa.webp', data: Buffer.from('first sticker '.repeat(50)) },
    { name: '01_bbb.webp', data: Buffer.from('second sticker') },
    { name: 'tray.webp', data: Buffer.from('tray icon') }
];

test('decryptPack undoes what sp.js\'s encryptMedia produces (the pack format)', () => {
    const mediaKey = crypto.randomBytes(32);
    const zip = makeZip(files);
    const { file } = encryptMedia(zip, sp.PACK_INFO, mediaKey);
    assert.deepEqual(sp.decryptPack(file, mediaKey), zip);
});

test('readZip reads stored and deflated zips', () => {
    for (const zip of [makeZip(files), deflateZip(files)]) {
        const out = sp.readZip(zip);
        assert.deepEqual(out.map((f) => f.name), files.map((f) => f.name));
        out.forEach((f, i) => assert.deepEqual(f.data, files[i].data));
    }
});

test('the whole chain: encrypt -> decrypt -> unzip gives the original files back', () => {
    const mediaKey = crypto.randomBytes(32);
    const { file } = encryptMedia(deflateZip(files), sp.PACK_INFO, mediaKey);
    const out = sp.readZip(sp.decryptPack(file, mediaKey));
    assert.deepEqual(out.map((f) => f.data), files.map((f) => f.data));
});

test('a tampered, truncated or wrong-key download is rejected, never half-read', () => {
    const mediaKey = crypto.randomBytes(32);
    const { file } = encryptMedia(makeZip(files), sp.PACK_INFO, mediaKey);

    const flipped = Buffer.from(file); flipped[5] ^= 0xff;
    assert.throws(() => sp.decryptPack(flipped, mediaKey), /MAC mismatch/);
    assert.throws(() => sp.decryptPack(file.subarray(0, file.length - 3), mediaKey), /MAC mismatch|corrupt/);
    assert.throws(() => sp.decryptPack(file, crypto.randomBytes(32)), /MAC mismatch/);
    assert.throws(() => sp.decryptPack(file, Buffer.alloc(5)), /media key/);
    assert.throws(() => sp.decryptPack(Buffer.alloc(0), mediaKey), /empty/);
});

test('readZip refuses non-zips, damaged directories and zip bombs', () => {
    assert.throws(() => sp.readZip(Buffer.from('definitely not a zip file at all')), /not a zip/);
    const zip = makeZip(files);
    const broken = Buffer.from(zip);
    broken.writeUInt32LE(0xdeadbeef, broken.readUInt32LE(broken.length - 6)); // wreck the first directory record
    assert.throws(() => sp.readZip(broken), /damaged/);

    const bomb = deflateZip([{ name: 'big.bin', data: Buffer.alloc(130 * 1024 * 1024) }]);
    assert.throws(() => sp.readZip(bomb), /too large/);
});

test('extractStickers uses the pack\'s own list: order, emoji and animated flag, tray kept apart', () => {
    const pack = {
        trayIconFileName: 'tray.webp',
        stickers: [
            { fileName: '01_bbb.webp', isAnimated: true, emojis: ['🔥'] },
            { fileName: '00_aaa.webp', isAnimated: false, emojis: [] },
            { fileName: 'missing.webp', isAnimated: false, emojis: ['x'] }
        ]
    };
    const { stickers, tray } = sp.extractStickers(files, pack);
    assert.equal(stickers.length, 2);
    assert.deepEqual(stickers[0], { webp: files[1].data, animated: true, emoji: '🔥' });
    assert.deepEqual(stickers[1], { webp: files[0].data, animated: false, emoji: '✨' });
    assert.deepEqual(tray, files[2].data);
});

test('extractStickers falls back to every .webp except the tray when the message has no list', () => {
    const { stickers, tray } = sp.extractStickers([files[1], files[0], files[2]], { trayIconFileName: 'tray.webp' });
    assert.deepEqual(stickers.map((s) => s.webp), [files[0].data, files[1].data]);   // sorted by name
    assert.deepEqual(tray, files[2].data);
    assert.deepEqual(sp.extractStickers(files, {}).tray, null);
});

test('isAnimatedWebp reads the VP8X animation flag', () => {
    const webp = (flags) => {
        const b = Buffer.alloc(30);
        b.write('RIFF', 0, 'ascii'); b.write('WEBP', 8, 'ascii'); b.write('VP8X', 12, 'ascii'); b[20] = flags;
        return b;
    };
    assert.equal(sp.isAnimatedWebp(webp(0x12)), true);
    assert.equal(sp.isAnimatedWebp(webp(0x10)), false);
    assert.equal(sp.isAnimatedWebp(Buffer.from('nope')), false);
    assert.equal(sp.isAnimatedWebp(null), false);
});

test('parseTakeArgs: "pack | author", either side optional', () => {
    assert.deepEqual(sp.parseTakeArgs('My Pack | My Name'), { packname: 'My Pack', author: 'My Name' });
    assert.deepEqual(sp.parseTakeArgs('My Pack'), { packname: 'My Pack', author: '' });
    assert.deepEqual(sp.parseTakeArgs('| Only Author'), { packname: '', author: 'Only Author' });
    assert.deepEqual(sp.parseTakeArgs(''), { packname: '', author: '' });
    assert.deepEqual(sp.parseTakeArgs('  a  |  b | c  '), { packname: 'a', author: 'b | c' });
    assert.deepEqual(sp.parseTakeArgs(undefined), { packname: '', author: '' });
});

test('parseTakeArgs cleans control characters and caps lengths by character', () => {
    assert.equal(sp.parseTakeArgs('A\nB\tC').packname, 'A B C');
    assert.equal(Array.from(sp.parseTakeArgs('x'.repeat(200)).packname).length, 60);
    assert.equal(Array.from(sp.parseTakeArgs('p|' + '😀'.repeat(80)).author).length, 50);
});

test('buildStickerExif writes the JSON length into the header and carries name, author, emoji and id', () => {
    const exif = sp.buildStickerExif({ packname: 'Pack', author: 'Me', emoji: '🔥', packId: 'abc' });
    const len = exif.readUIntLE(14, 4);
    const json = JSON.parse(exif.subarray(22).toString('utf8'));
    assert.equal(exif.length - 22, len);
    assert.deepEqual(json, { 'sticker-pack-id': 'abc', 'sticker-pack-name': 'Pack', 'sticker-pack-publisher': 'Me', emojis: ['🔥'] });
    assert.match(sp.buildStickerExif({ packname: 'a', author: 'b' }).subarray(22).toString(), /"sticker-pack-id":"[0-9a-f]{64}"/);
});

test('downloadPackZip: builds the URL, decrypts, and gives clear errors', async () => {
    const mediaKey = crypto.randomBytes(32);
    const zip = makeZip(files);
    const { file } = encryptMedia(zip, sp.PACK_INFO, mediaKey);
    const seen = [];
    const http = { get: async (url, opts) => { seen.push({ url, opts }); return { status: 200, data: file }; } };

    const out = await sp.downloadPackZip({ directPath: '/v/t62/x.enc?ccb=1', mediaKey, fileLength: { toNumber: () => file.length } }, http);
    assert.deepEqual(out, zip);
    assert.equal(seen[0].url, 'https://mmg.whatsapp.net/v/t62/x.enc?ccb=1');
    assert.equal(seen[0].opts.responseType, 'arraybuffer');

    await assert.rejects(sp.downloadPackZip({ mediaKey }, http), /no download path/);
    await assert.rejects(sp.downloadPackZip({ directPath: '/x', mediaKey, fileLength: 999 * 1024 * 1024 }, http), /too big/);
    await assert.rejects(sp.downloadPackZip({ directPath: '/x', mediaKey }, { get: async () => ({ status: 404, data: Buffer.alloc(0) }) }), /HTTP 404/);
});

test('toNumber handles Long objects, numbers and junk', () => {
    assert.equal(sp.toNumber({ toNumber: () => 42 }), 42);
    assert.equal(sp.toNumber('7'), 7);
    assert.equal(sp.toNumber(undefined), 0);
    assert.equal(sp.toNumber({}), 0);
});
