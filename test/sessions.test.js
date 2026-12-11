const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// config.js loads dotenv; if dependencies aren't installed (bare checkout) use a no-op stand-in.
const realLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'dotenv') {
        try { return realLoad.call(this, request, ...rest); } catch (e) { return { config() {} }; }
    }
    return realLoad.call(this, request, ...rest);
};
const sessionManager = require('../handlers/sessions');
Module._load = realLoad;

function freshDir() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nyra-sess-'));
    const dir = path.join(root, 'sessions');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'creds.json'), '{"registered":true}');
    fs.writeFileSync(path.join(dir, 'session-1.json'), '{}');
    sessionManager.sessionDir = dir;
    return { root, dir };
}

const backups = root => fs.readdirSync(root).filter(n => n.startsWith('sessions.bak-')).sort();

test('clearSession backs up creds.json before wiping', () => {
    const { root, dir } = freshDir();
    sessionManager.clearSession();

    assert.deepStrictEqual(fs.readdirSync(dir), [], 'live session folder is emptied');
    const b = backups(root);
    assert.strictEqual(b.length, 1);
    assert.strictEqual(fs.readFileSync(path.join(root, b[0], 'creds.json'), 'utf8'), '{"registered":true}');
});

test('only the newest 3 backups are kept', () => {
    const { root, dir } = freshDir();
    for (let i = 0; i < 5; i++) {
        fs.writeFileSync(path.join(dir, 'creds.json'), `{"n":${i}}`);
        sessionManager.clearSession();
    }
    const b = backups(root);
    assert.strictEqual(b.length, 3);
    assert.strictEqual(fs.readFileSync(path.join(root, b[2], 'creds.json'), 'utf8'), '{"n":4}');
});

test('an empty session folder is not backed up', () => {
    const { root, dir } = freshDir();
    fs.rmSync(dir, { recursive: true });
    fs.mkdirSync(dir);
    assert.strictEqual(sessionManager.backupSession(), null);
    assert.strictEqual(backups(root).length, 0);
});

test('if the backup fails, the session is left untouched', () => {
    const { dir } = freshDir();
    const original = sessionManager.backupSession;
    sessionManager.backupSession = () => { throw new Error('disk full'); };
    try {
        sessionManager.clearSession();
    } finally {
        sessionManager.backupSession = original;
    }
    assert.ok(fs.existsSync(path.join(dir, 'creds.json')));
});
