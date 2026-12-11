'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.BOT_OWNERS = '';
// dotenv may not be installed where the tests run; config only needs it to read a .env file
try { require.resolve('dotenv'); } catch { require.cache['dotenv'] = undefined; const Module = require('module'); const orig = Module._resolveFilename; Module._resolveFilename = function (r, ...a) { return r === 'dotenv' ? 'dotenv-stub' : orig.call(this, r, ...a); }; require.cache['dotenv-stub'] = { id: 'dotenv-stub', filename: 'dotenv-stub', loaded: true, exports: { config() {} } }; }
const perms = require('../utils/permissions');

test('the bot\'s own number (phone or lid) is the owner, everyone else is a user', () => {
    perms.noteSelf({ user: { id: '2348000000001:12@s.whatsapp.net', lid: '99887766@lid' } });
    assert.equal(perms.isOwner('2348000000001@s.whatsapp.net'), true);
    assert.equal(perms.isOwner('2348000000001:5@s.whatsapp.net'), true);
    assert.equal(perms.isOwner('99887766@lid'), true);
    assert.equal(perms.isOwner('2348111111111@s.whatsapp.net'), false);
    assert.equal(perms.getUserRole('2348000000001@s.whatsapp.net'), 'OWNER');
    assert.equal(perms.getUserRole('2348111111111@s.whatsapp.net'), 'USER');
    assert.equal(perms.getUserRole(''), 'USER');
});

test('anything above USER (OWNER, and the old MOD / SUPER_MOD) needs the owner', () => {
    const me = '2348000000001@s.whatsapp.net', them = '2348111111111@s.whatsapp.net';
    for (const role of ['OWNER', 'SUPER_MOD', 'MOD']) {
        assert.equal(perms.hasPermission(me, role), true, role);
        assert.equal(perms.hasPermission(them, role), false, role);
    }
    assert.equal(perms.hasPermission(them, 'USER'), true);
});

test('no personal phone numbers ship in the config', () => {
    delete process.env.BOT_PHONE_NUMBER;
    delete require.cache[require.resolve('../config')];
    const cfg = require('../config');
    assert.deepEqual(cfg.owners, []);
    assert.equal(cfg.phoneNumber, '');
});
