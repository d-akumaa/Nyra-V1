'use strict';
/**
 * Lets tests load real bot modules even though npm packages are not installed (offline CI/sandbox):
 * a bare `require('axios')` that cannot be resolved returns a harmless stub. Relative requires (the bot's
 * own code) always load for real.
 */
const Module = require('module');
const make = () => {
    const fn = function () { return proxy; };
    const proxy = new Proxy(fn, {
        get: (_, k) => (k === 'then' || k === Symbol.toPrimitive ? undefined : k === 'default' ? proxy : proxy),
        apply: () => proxy,
        construct: () => proxy,
        has: () => true
    });
    return proxy;
};
const original = Module._load;
const stubbed = new Set();
Module._load = function (request, parent, isMain) {
    try { return original.apply(this, arguments); }
    catch (e) {
        if (e && e.code === 'MODULE_NOT_FOUND' && !request.startsWith('.') && !request.startsWith('/') && String(e.message).includes(`'${request}'`)) {
            stubbed.add(request);
            return make();
        }
        throw e;
    }
};
// the bot's modules start long-lived intervals at load; unref them so a test process can still exit
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const t = realSetInterval(...a); if (t && t.unref) t.unref(); return t; };

module.exports = { stubbed, restore: () => { Module._load = original; global.setInterval = realSetInterval; } };
