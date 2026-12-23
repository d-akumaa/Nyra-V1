const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Guards against hooks that use helpers this checkout doesn't define (a ReferenceError that only shows at runtime).
test('handlers/message.js only uses banned-user helpers it defines', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'message.js'), 'utf8');
    for (const id of ['bannedEntry', 'notifyBanned']) {
        if (new RegExp('\\b' + id + '\\b').test(src)) {
            assert.match(src, new RegExp('(const|let|function)\\s+' + id + '\\b|\\b' + id + '\\s*='), id + ' is used but never defined');
        }
    }
});
