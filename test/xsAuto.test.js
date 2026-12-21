const test = require('node:test');
const path = require('node:path');
const Module = require('node:module');
const origLoad = Module._load;
// axios / permissions (-> config -> dotenv) are not needed here: stub them
Module._load = function (request, ...rest) {
    if (request === 'axios') return { get: async () => ({}) };
    if (/utils[\\/]permissions$/.test(request) || request === '../utils/permissions') return { isOwner: () => false, isGroupAdmin: async () => false };
    return origLoad.call(this, request, ...rest);
};
const assert = require('node:assert');
const groupStore = require('../services/groupStore');
const { autoSwitch } = require('../plugins/xsticker')._internals;

const J = 'xsauto-test@g.us';
function harness(isGroup = true) {
    const out = [];
    const sock = { sendMessage: async (_j, c) => { out.push(c.text); } };
    const msg = { isGroup, from: J, fromMe: true, sender: '1@s.whatsapp.net' };
    return { out, run: choice => autoSwitch({ sock, msg, chatJid: J, args: choice ? ['auto', choice] : ['auto'], p: '.' }) };
}

test('x-s auto: on/off per group, status, and groups only', async () => {
    groupStore.setAutoDownload(J, false); groupStore.setXsAuto(J, false);
    const h = harness();
    await h.run();
    assert.match(h.out.at(-1), /x-s auto:\* OFF/);
    await h.run('on');
    assert.equal(groupStore.getXsAuto(J), true);
    await h.run('off');
    assert.equal(groupStore.getXsAuto(J), false);
    const dm = harness(false);
    await dm.run('on');
    assert.match(dm.out.at(-1), /groups only/);
});

test('x-s auto refuses to switch on while auto-download is on', async () => {
    groupStore.setAutoDownload(J, true);
    const h = harness();
    await h.run('on');
    assert.equal(groupStore.getXsAuto(J), false);
    assert.match(h.out.at(-1), /Turn it off first/);
    groupStore.setAutoDownload(J, false);
    await h.run('on');
    assert.equal(groupStore.getXsAuto(J), true);
    groupStore.setXsAuto(J, false);
});
