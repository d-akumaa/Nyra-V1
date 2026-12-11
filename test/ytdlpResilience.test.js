'use strict';
// yt-dlp update race, dead-mirror skipping and the SoundCloud fallback: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
require('./helpers/stubMissing');
const ytdlp = require('../utils/ytdlp');
const { updateBinaryAtomically, pickSoundCloud, significantWords, parseSoundCloudList } = ytdlp._internals;
const mh = require('../utils/mirrorHealth');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-ytt-'));

// ---- classify -------------------------------------------------------------------

test('the PyInstaller crash from the log is classified as a damaged binary, not as "other"', () => {
    const logLine = 'File "pyimod01_archive.py", line 134, in extract | zlib.error: Error -3 while decompressing data: incorrect header check | [PYI-68:ERROR] Failed to execute script \'__main__\' due to unhandled exception!';
    assert.equal(ytdlp.classify(logLine), 'corrupt');
    assert.equal(ytdlp.classify('Text file busy'), 'corrupt');
    assert.equal(ytdlp.classify("ERROR: [youtube] x: Sign in to confirm you’re not a bot"), 'bot');
    assert.equal(ytdlp.classify('something else'), 'other');
});

// ---- atomic update -----------------------------------------------------------------

test('update: the real binary is never touched while the update runs, then swapped in whole', async () => {
    const dir = tmp();
    const bin = path.join(dir, 'yt-dlp');
    fs.writeFileSync(bin, 'OLD-BINARY');
    let sawDuringUpdate;
    const run = async (file) => {
        assert.notEqual(file, bin, 'the updater must work on a copy');
        fs.writeFileSync(file, 'NEW-BINARY');                           // what `-U` does to its own file
        sawDuringUpdate = fs.readFileSync(bin, 'utf8');                  // what a run started right now would read
        return 'Updated yt-dlp to stable@2026.12.06 from yt-dlp/yt-dlp';
    };
    const updated = await updateBinaryAtomically(bin, { run, check: async () => true });
    assert.equal(updated, true);
    assert.equal(sawDuringUpdate, 'OLD-BINARY');
    assert.equal(fs.readFileSync(bin, 'utf8'), 'NEW-BINARY');
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp'], 'no leftover .upd file');
});

test('update: already up to date leaves the binary alone and cleans up', async () => {
    const dir = tmp();
    const bin = path.join(dir, 'yt-dlp');
    fs.writeFileSync(bin, 'OLD-BINARY');
    const updated = await updateBinaryAtomically(bin, { run: async () => 'yt-dlp is up to date (stable@2026.11.23)', check: async () => true });
    assert.equal(updated, false);
    assert.equal(fs.readFileSync(bin, 'utf8'), 'OLD-BINARY');
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp']);
});

test('update: a new binary that fails its self-check is thrown away, the old one stays', async () => {
    const dir = tmp();
    const bin = path.join(dir, 'yt-dlp');
    fs.writeFileSync(bin, 'OLD-BINARY');
    await assert.rejects(updateBinaryAtomically(bin, {
        run: async (file) => { fs.writeFileSync(file, 'BROKEN'); return 'Updated yt-dlp to stable@x'; },
        check: async () => false
    }), /self-check/);
    assert.equal(fs.readFileSync(bin, 'utf8'), 'OLD-BINARY');
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp']);
});

test('update: if the updater itself fails, the old binary stays and the copy is removed', async () => {
    const dir = tmp();
    const bin = path.join(dir, 'yt-dlp');
    fs.writeFileSync(bin, 'OLD-BINARY');
    await assert.rejects(updateBinaryAtomically(bin, { run: async () => { throw new Error('github unreachable'); }, check: async () => true }), /github/);
    assert.equal(fs.readFileSync(bin, 'utf8'), 'OLD-BINARY');
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp']);
});

// ---- mirror health ---------------------------------------------------------------------

test('a failed mirror is skipped for 10 minutes, then tried again', () => {
    mh._reset();
    const t0 = 1_000_000;
    assert.equal(mh.isDown('a.example', t0), false);
    assert.equal(mh.fail('a.example', 'HTTP 404', t0), 10 * 60 * 1000);
    assert.equal(mh.isDown('a.example', t0 + 9 * 60 * 1000), true);
    assert.equal(mh.isDown('a.example', t0 + 10 * 60 * 1000 + 1), false);
});

test('repeated failures back off 10m, 30m, 90m, then stay at 4h; one success resets', () => {
    mh._reset();
    const seen = [1, 2, 3, 4, 5].map(() => mh.fail('b.example', 'x', 0) / 60000);
    assert.deepEqual(seen, [10, 30, 90, 240, 240]);
    mh.ok('b.example');
    assert.equal(mh.isDown('b.example', 1), false);
    assert.equal(mh.fail('b.example', 'x', 0) / 60000, 10);
});

test('mirrors are tracked per host, and keyOf copes with bad input', () => {
    mh._reset();
    mh.fail('a.example', 'x', 0);
    assert.equal(mh.isDown('c.example', 1), false);
    assert.equal(mh.keyOf('https://api.agatz.xyz/api/ytmp3?url=1'), 'api.agatz.xyz');
    assert.equal(typeof mh.keyOf('not a url'), 'string');
    assert.equal(mh.describeSkipped(['a', 'b', 'a']), 'a, b');
});

// ---- SoundCloud matching ---------------------------------------------------------------------

test('significantWords drops brackets, filler and short bits, keeps non-latin words', () => {
    assert.deepEqual(significantWords("Lil Nas X - STAR WALKIN' (League of Legends Worlds Anthem) [Official Video]"), ['lil', 'nas', 'star', 'walkin']);
    assert.deepEqual(significantWords('Kroi - SPIN'), ['kroi', 'spin']);
    assert.deepEqual(significantWords('米津玄師 Lemon'), ['米津玄師', 'lemon']);
    assert.deepEqual(significantWords(''), []);
});

const sc = (title, duration, uploader = 'someone', url = `https://soundcloud.com/x/${encodeURIComponent(title)}`) => ({ url, title, duration, uploader });

test('pickSoundCloud accepts the same song and rejects covers, mixes and wrong lengths', () => {
    const cands = [
        sc('Star Walkin (slowed + reverb) 1 hour', 3600, 'mixer'),            // right words, wrong length
        sc('Completely different track', 190, 'nobody'),                       // right length, wrong words
        sc("Lil Nas X - STAR WALKIN'", 192, 'Lil Nas X'),                      // the one
        sc("Lil Nas X - STAR WALKIN' (other upload)", 192, 'fan')
    ];
    const hit = pickSoundCloud(cands, { title: "Lil Nas X - STAR WALKIN' (League of Legends Worlds Anthem)", expectedSeconds: 190 });
    assert.equal(hit.title, "Lil Nas X - STAR WALKIN'");
});

test('pickSoundCloud length rule: within max(20s, 15%); unknown length is rejected when a length is expected', () => {
    const t = { title: 'Song Name Here', expectedSeconds: 200 };
    assert.ok(pickSoundCloud([sc('Song Name Here', 225)], t));       // +25s, inside 15% (30s)
    assert.equal(pickSoundCloud([sc('Song Name Here', 240)], t), null);
    assert.equal(pickSoundCloud([sc('Song Name Here', 0)], t), null);
    assert.ok(pickSoundCloud([sc('Song Name Here', 90)], { title: 'Song Name Here', expectedSeconds: 100 }));   // short songs: 20s floor
});

test('pickSoundCloud name rule: at least half of the significant words must appear', () => {
    const t = { title: 'Alpha Beta Gamma Delta', expectedSeconds: 0 };
    assert.ok(pickSoundCloud([sc('alpha beta nothing', 10)], t));
    assert.equal(pickSoundCloud([sc('alpha zzz yyy', 10)], t), null);
    assert.ok(pickSoundCloud([sc('whatever', 10, 'alpha beta gamma uploader')], t), 'uploader name counts too');
    assert.equal(pickSoundCloud([], t), null);
    assert.equal(pickSoundCloud(null, t), null);
});

test('parseSoundCloudList reads yt-dlp\'s tab separated lines and ignores junk', () => {
    const out = 'https://soundcloud.com/a/b\t192.5\tTitle One\tUploader\nnot a url\t1\tx\ty\nhttps://soundcloud.com/c/d\tNA\tTitle Two\tNA\n';
    assert.deepEqual(parseSoundCloudList(out), [
        { url: 'https://soundcloud.com/a/b', duration: 192.5, title: 'Title One', uploader: 'Uploader' },
        { url: 'https://soundcloud.com/c/d', duration: 0, title: 'Title Two', uploader: '' }
    ]);
    assert.deepEqual(parseSoundCloudList(''), []);
});

test('downloadFromSoundCloud is exported and refuses an empty query without running anything', async () => {
    assert.equal(typeof ytdlp.downloadFromSoundCloud, 'function');
    await assert.rejects(ytdlp.downloadFromSoundCloud('   '), /nothing to search/);
});

// ---- "YouTube is blocking this server" memory ------------------------------------------------

test('"Sign in to confirm your age" is about that video, not a server block', () => {
    assert.equal(ytdlp.classify("ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users."), 'unavailable');
    assert.equal(ytdlp.classify("ERROR: [youtube] x: Sign in to confirm you’re not a bot."), 'bot');
});

test('while blocked, YouTube jobs fail at once with kind "bot" and never start yt-dlp', async () => {
    const { markBlocked, clearBlocked, isBlocked, BLOCK_MS } = ytdlp._internals;
    clearBlocked();
    assert.equal(isBlocked(), false);
    markBlocked();
    assert.equal(isBlocked(), true);
    assert.equal(ytdlp.isBlocked(), true);
    assert.equal(isBlocked(Date.now() + BLOCK_MS + 1000), false, 'the block expires');

    const started = Date.now();
    await assert.rejects(ytdlp.search('anything'), (e) => e.kind === 'bot' && e.blockedFast === true && /not retrying/.test(e.message));
    await assert.rejects(ytdlp.downloadAudio('https://youtu.be/xxxxxxxxxxx'), (e) => e.kind === 'bot');
    await assert.rejects(ytdlp.downloadVideo('https://youtu.be/xxxxxxxxxxx'), (e) => e.kind === 'bot');
    assert.ok(Date.now() - started < 500, 'fails immediately');
    // and the fast-fail message is itself classified as a block, so callers treat it the same way
    assert.equal(ytdlp.classify('ERROR: [youtube] Sign in to confirm you\'re not a bot. YouTube blocked this server a moment ago'), 'bot');
    clearBlocked();
    assert.equal(isBlocked(), false);
});

test('the dead mirrors are gone from .play and .ytdl', () => {
    const play = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'play.js'), 'utf8');
    const dl = fs.readFileSync(path.join(__dirname, '..', 'utils', 'ytDownload.js'), 'utf8');
    for (const dead of ['xenoytdl-2.vercel.app/api', 'eliteprotech-apis.zone.id/ytdown?', 'api.agatz.xyz/api']) {
        assert.ok(!play.includes('`https://' + dead), `play.js still lists ${dead}`);
        assert.ok(!dl.includes('`https://' + dead), `ytDownload.js still lists ${dead}`);
    }
});

// ---- SoundCloud: DRM tracks and several matches ----------------------------------------------------

const scLine = (n, dur = 190, title = 'Star Walkin', up = 'Lil Nas X') => `https://soundcloud.com/u/${n}\t${dur}\t${title}\t${up}`;

test('matchSoundCloud returns every matching upload in order, up to the limit', () => {
    const { matchSoundCloud } = ytdlp._internals;
    const list = [sc('Star Walkin', 190, 'a', 'https://x/1'), sc('nope', 10, 'a', 'https://x/2'), sc('Star Walkin live', 192, 'b', 'https://x/3'), sc('Star Walkin again', 188, 'c', 'https://x/4')];
    const all = matchSoundCloud(list, { title: 'Star Walkin', expectedSeconds: 190 });
    assert.deepEqual(all.map(c => c.url), ['https://x/1', 'https://x/3', 'https://x/4']);
    assert.equal(matchSoundCloud(list, { title: 'Star Walkin', expectedSeconds: 190 }, 2).length, 2);
});

test('a DRM-protected first result is skipped and the next matching upload is used (the case from the log)', async () => {
    const tried = [];
    const fetch = async (url) => {
        tried.push(url);
        if (!url.endsWith('/c')) throw new Error('ERROR: [soundcloud] 1587843539: This video is DRM protected');
        return { buffer: Buffer.from('audio'), title: 'Star Walkin' };
    };
    const run = async () => [scLine('a'), scLine('b'), scLine('c', 191, 'Star Walkin (clean)', 'Someone')].join('\n');
    const r = await ytdlp.downloadFromSoundCloud('Star Walkin', { expectedSeconds: 190, run, fetch });
    assert.deepEqual(tried, ['https://soundcloud.com/u/a', 'https://soundcloud.com/u/b', 'https://soundcloud.com/u/c']);
    assert.equal(r.source, 'SoundCloud');
    assert.match(r.matched, /Someone - Star Walkin \(clean\)/);
});

test('when every matching SoundCloud result fails, the last error is thrown', async () => {
    const fetch = async () => { throw new Error('This video is DRM protected'); };
    const run = async () => [scLine('a'), scLine('b')].join('\n');
    await assert.rejects(ytdlp.downloadFromSoundCloud('Star Walkin', { expectedSeconds: 190, run, fetch }), /DRM protected/);
});

test('no matching result at all is reported without trying to download', async () => {
    let fetched = false;
    const run = async () => scLine('a', 900, 'Something else entirely', 'x');
    await assert.rejects(ytdlp.downloadFromSoundCloud('Star Walkin', { expectedSeconds: 190, run, fetch: async () => { fetched = true; } }), /no SoundCloud result matched/);
    assert.equal(fetched, false);
});

test('warningsOf pulls the first WARNING lines out of yt-dlp stderr', () => {
    const { warningsOf } = ytdlp._internals;
    const stderr = 'WARNING: [youtube] n challenge solving failed: Some formats may be missing\nINFO x\nWARNING: [youtube] Some web client https formats have been skipped as they are missing a url\nERROR: boom\nWARNING: a\nWARNING: b\nWARNING: c';
    assert.equal(warningsOf(stderr), 'WARNING: [youtube] n challenge solving failed: Some formats may be missing | WARNING: [youtube] Some web client https formats have been skipped as they are missing a url | WARNING: a');
    assert.equal(warningsOf(''), '');
    assert.equal(warningsOf(undefined), '');
});

test('SoundCloud downloads ask for the plain path, so a YouTube block cannot stop them', async () => {
    const seen = [];
    const run = async () => 'https://soundcloud.com/a/b\t200\tSome Song\tArtist\n';
    const fetch = async (url, opts) => { seen.push(opts); return { buffer: Buffer.alloc(20000), title: 'Some Song' }; };
    const r = await require('../utils/ytdlp').downloadFromSoundCloud('Some Song', { expectedSeconds: 200, run, fetch });
    assert.strictEqual(r.source, 'SoundCloud');
    assert.strictEqual(seen[0].plain, true);
});
