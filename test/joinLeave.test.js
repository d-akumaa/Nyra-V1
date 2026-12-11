'use strict';
// .join / .leave (staff only): node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/stubMissing');
const gi = require('../utils/groupInvite');
const join = require('../plugins/owner/join');
const leave = require('../plugins/owner/leave');

const CODE = 'AbCdEfGhIjKlMnOpQrSt12';

test('parseInviteCode finds the code in links, with or without https and extras', () => {
    assert.equal(gi.parseInviteCode(`https://chat.whatsapp.com/${CODE}`), CODE);
    assert.equal(gi.parseInviteCode(`chat.whatsapp.com/${CODE}?mode=r_t`), CODE);
    assert.equal(gi.parseInviteCode(`join this ${CODE.length ? 'https://chat.whatsapp.com/' + CODE : ''} please`), CODE);
    assert.equal(gi.parseInviteCode('https://example.com/abc'), null);
    assert.equal(gi.parseInviteCode('chat.whatsapp.com/short'), null);
    assert.equal(gi.parseInviteCode(''), null);
    assert.equal(gi.parseInviteCode(undefined), null);
});

test('describeJoinError maps WhatsApp\'s answers to readable reasons', () => {
    const k = (m, code) => gi.describeJoinError(Object.assign(new Error(m), code ? { output: { statusCode: code } } : {})).kind;
    assert.equal(k('conflict'), 'already');
    assert.equal(k('x', 409), 'already');
    assert.equal(k('gone'), 'revoked');
    assert.equal(k('x', 410), 'revoked');
    assert.equal(k('not-authorized'), 'removed');
    assert.equal(k('forbidden'), 'forbidden');
    assert.equal(k('bad-request'), 'invalid');
    assert.equal(k('Timed Out'), 'timeout');
    assert.equal(k("Cannot read properties of undefined (reading 'attrs')"), 'approval');
    assert.equal(k('something odd'), 'unknown');
    assert.match(gi.describeJoinError(new Error('something odd')).text, /something odd/);
});

test('goodbyes are in character, name the group, and never leak a placeholder', () => {
    assert.ok(gi.GOODBYES.length >= 3);
    for (let i = 0; i < gi.GOODBYES.length; i++) {
        const text = gi.pickGoodbye('Cool Group', () => i / gi.GOODBYES.length);
        assert.ok(!text.includes('{group}'));
        assert.match(text, /[(][^)]+[)]/, 'has the kaomoji voice');
    }
    assert.match(gi.pickGoodbye('Cool Group', () => 0), /Cool Group/);
    assert.match(gi.pickGoodbye('', () => 0), /this group/);
    assert.ok(gi.pickGoodbye('x', () => 0.9999999).length > 0);
});

test('both commands are staff only', () => {
    assert.equal(join.permission, 'MOD');
    assert.equal(leave.permission, 'MOD');
    assert.equal(join.name, 'join');
    assert.equal(leave.name, 'leave');
});

function fakeCtx({ args = [], from = '111@g.us', quoted, sockOver = {} } = {}) {
    const calls = [];
    const replies = [];
    const sock = {
        calls,
        groupGetInviteInfo: async () => ({ subject: 'Cool Group', size: 42 }),
        groupAcceptInvite: async () => '222@g.us',
        groupMetadata: async () => ({ subject: 'Cool Group' }),
        groupLeave: async (jid) => { calls.push(['groupLeave', jid]); },
        sendMessage: async (jid, content) => { calls.push(['sendMessage', jid, content]); },
        ...sockOver
    };
    const msg = {
        from, key: { id: 'K1', remoteJid: from },
        reply: async (t) => { replies.push(t); },
        message: quoted ? { extendedTextMessage: { contextInfo: { quotedMessage: { conversation: quoted } } } } : {}
    };
    return { ctx: { sock, msg, args, remoteJid: from }, calls, replies };
}

test('.join with no link asks for one and does not touch WhatsApp', async () => {
    const { ctx, calls, replies } = fakeCtx();
    await join.exec(ctx);
    assert.equal(replies.length, 1);
    assert.match(replies[0], /group link/i);
    assert.equal(calls.length, 0);
});

test('.join joins from the link and reports the group name and size', async () => {
    let accepted;
    const { ctx, replies } = fakeCtx({ args: [`https://chat.whatsapp.com/${CODE}`], sockOver: { groupAcceptInvite: async (c) => { accepted = c; return '222@g.us'; } } });
    await join.exec(ctx);
    assert.equal(accepted, CODE);
    assert.match(replies[0], /Cool Group/);
    assert.match(replies[0], /42/);
    assert.match(replies[0], /222@g\.us/);
});

test('.join also works on a replied-to link', async () => {
    let accepted;
    const { ctx } = fakeCtx({ quoted: `look https://chat.whatsapp.com/${CODE}`, sockOver: { groupAcceptInvite: async (c) => { accepted = c; return 'x@g.us'; } } });
    await join.exec(ctx);
    assert.equal(accepted, CODE);
});

test('.join: a revoked link is reported without trying to join', async () => {
    let tried = false;
    const { ctx, replies } = fakeCtx({
        args: [`chat.whatsapp.com/${CODE}`],
        sockOver: { groupGetInviteInfo: async () => { throw new Error('gone'); }, groupAcceptInvite: async () => { tried = true; } }
    });
    await join.exec(ctx);
    assert.equal(tried, false);
    assert.match(replies[0], /revoked|expired/);
});

test('.join: "already in it" and "needs approval" get their own answers', async () => {
    let r = fakeCtx({ args: [`chat.whatsapp.com/${CODE}`], sockOver: { groupAcceptInvite: async () => { throw new Error('conflict'); } } });
    await join.exec(r.ctx);
    assert.match(r.replies[0], /already in that group/);

    r = fakeCtx({ args: [`chat.whatsapp.com/${CODE}`], sockOver: { groupAcceptInvite: async () => { throw new TypeError("Cannot read properties of undefined (reading 'attrs')"); } } });
    await join.exec(r.ctx);
    assert.match(r.replies[0], /approve/);
});

test('.join: if the lookup fails for an unclear reason it still tries to join', async () => {
    let tried = false;
    const { ctx, replies } = fakeCtx({
        args: [`chat.whatsapp.com/${CODE}`],
        sockOver: { groupGetInviteInfo: async () => { throw new Error('timed out'); }, groupAcceptInvite: async () => { tried = true; return 'z@g.us'; } }
    });
    await join.exec(ctx);
    assert.equal(tried, true);
    assert.match(replies[0], /I'm in/);      // the card title is small caps, so match the body
    assert.match(replies[0], /z@g\.us/);
});

test('.leave in a group: the goodbye goes out BEFORE the bot leaves, then it leaves that group', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ctx, calls } = fakeCtx({ from: '111@g.us' });
    const done = leave.exec(ctx);
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(2000);
    await done;

    const order = calls.filter((c) => c[0] === 'sendMessage' || c[0] === 'groupLeave').map((c) => c[0]);
    assert.deepEqual(order, ['sendMessage', 'groupLeave']);
    const sent = calls.find((c) => c[0] === 'sendMessage');
    assert.equal(sent[1], '111@g.us');
    assert.match(sent[2].text, /Cool Group/);
    assert.deepEqual(calls.find((c) => c[0] === 'groupLeave'), ['groupLeave', '111@g.us']);
});

test('.leave still leaves when the goodbye cannot be sent', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ctx, calls } = fakeCtx({ sockOver: { sendMessage: async () => { throw new Error('offline'); } } });
    const done = leave.exec(ctx);
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(2000);
    await done;
    assert.deepEqual(calls.filter((c) => c[0] === 'groupLeave'), [['groupLeave', '111@g.us']]);
});

test('.leave in a DM refuses in character and leaves nothing', async () => {
    const { ctx, calls, replies } = fakeCtx({ from: '2349@s.whatsapp.net' });
    await leave.exec(ctx);
    assert.equal(calls.length, 0);
    assert.match(replies[0], /group/i);
});

test('.leave reports it when WhatsApp refuses to let it go', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ctx, calls } = fakeCtx({ sockOver: { groupLeave: async () => { throw new Error('forbidden'); } } });
    const done = leave.exec(ctx);
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(2000);
    await done;
    const texts = calls.filter((c) => c[0] === 'sendMessage').map((c) => c[2].text);
    assert.ok(texts.some((x) => /couldn't leave/.test(x)));
});
