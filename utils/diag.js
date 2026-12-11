// utils/diag.js
//
// Phase 0 diagnostics: LOG ONLY, no behaviour change.
// Answers three questions about the "drops every ~50 minutes" problem:
//   1. Does the installed Baileys register a handler for a top-level <status>
//      stanza? (boot-time scan of the installed files)
//   2. What exactly does the server say when it kills the stream? (full
//      stream:error node + the Boom error's own fields)
//   3. Are messages actually arriving, and as which upsert type?

const fs = require('fs');
const path = require('path');
const tmpUtil = require('./tmp');

const MAX_DEPTH = 6;

// Turns a BinaryNode (or anything node-like) into plain JSON-safe data.
function describeNode(node, depth = 0) {
    if (node === null || node === undefined) return node;
    if (typeof node === 'string') return node.length > 200 ? node.slice(0, 200) + '…' : node;
    if (typeof node === 'bigint') return String(node);
    if (node instanceof Uint8Array) return `<${node.length} bytes>`;
    if (Array.isArray(node)) return depth > MAX_DEPTH ? '[…]' : node.map(n => describeNode(n, depth + 1));
    if (typeof node === 'object') {
        if (depth > MAX_DEPTH) return '{…}';
        if ('tag' in node) {
            const out = { tag: node.tag };
            if (node.attrs) out.attrs = node.attrs;
            if (node.content !== undefined) out.content = describeNode(node.content, depth + 1);
            return out;
        }
        const out = {};
        for (const k of Object.keys(node)) out[k] = describeNode(node[k], depth + 1);
        return out;
    }
    return node;
}

function safeJson(value) {
    try {
        return JSON.stringify(value);
    } catch (e) {
        return `<unserialisable: ${e.message}>`;
    }
}

// ---- 1. installed-Baileys handler scan -----------------------------------

// Pure: pulls every 'CB:...' event name out of compiled Baileys source and says
// whether a top-level status handler / status ack is present.
function parseHandlers(sourceText) {
    const names = new Set();
    const re = /['"`](CB:[^'"`\s]+)['"`]/g;
    let m;
    while ((m = re.exec(sourceText)) !== null) names.add(m[1]);
    return {
        handlers: [...names].sort(),
        hasStatusHandler: /['"`]CB:status['"`]/.test(sourceText),
        mentionsStatusAck: /class\s*[:=]\s*['"]status['"]/.test(sourceText)
    };
}

function findPackageRoot(startDir) {
    let dir = startDir;
    for (let i = 0; i < 6; i++) {
        const pj = path.join(dir, 'package.json');
        if (fs.existsSync(pj)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(pj, 'utf8'));
                if (parsed && parsed.name) return { dir, version: parsed.version, name: parsed.name };
            } catch (e) { /* keep walking */ }
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
}

function scanInstalledBaileys(entryPath) {
    const entry = entryPath || require.resolve('@whiskeysockets/baileys');
    const pkg = findPackageRoot(path.dirname(entry));
    const root = pkg ? pkg.dir : path.dirname(entry);
    const result = { version: pkg ? pkg.version : 'unknown', files: {} };

    for (const rel of [['lib', 'Socket', 'messages-recv.js'], ['lib', 'Socket', 'socket.js']]) {
        const file = path.join(root, ...rel);
        try {
            result.files[rel.join('/')] = parseHandlers(fs.readFileSync(file, 'utf8'));
        } catch (e) {
            result.files[rel.join('/')] = { error: e.message };
        }
    }
    return result;
}

function logInstalledBaileys(logger) {
    try {
        const r = scanInstalledBaileys();
        const recv = r.files['lib/Socket/messages-recv.js'] || {};
        const sock = r.files['lib/Socket/socket.js'] || {};
        logger.info(`[DIAG] Baileys installed: ${r.version}`);
        if (recv.error) {
            logger.warn(`[DIAG] could not read messages-recv.js (${recv.error}) — check the file by hand with: grep -n "CB:" node_modules/@whiskeysockets/baileys/lib/Socket/messages-recv.js`);
        } else {
            logger.info(`[DIAG] messages-recv.js CB handlers: ${recv.handlers.join(', ') || 'none found'}`);
            logger.info(`[DIAG] top-level <status> handler registered: ${recv.hasStatusHandler ? 'YES' : 'NO'}` +
                (recv.hasStatusHandler ? '' : ' (this is the gap behind the 50-minute stream error, if the close log shows ack class="status")'));
        }
        if (!sock.error) logger.info(`[DIAG] socket.js CB handlers: ${sock.handlers.join(', ') || 'none found'}`);
    } catch (e) {
        logger.warn(`[DIAG] Baileys handler scan failed: ${e.message}`);
    }
}

// ---- 2. close / stream-error logging --------------------------------------

let openedAt = 0;

function markOpen() {
    openedAt = Date.now();
}

function minutesSinceOpen() {
    return openedAt ? (Date.now() - openedAt) / 60000 : null;
}

// One line describing a 'close' event: code, time since open, and every place the
// server's stream-error node might live on the error object.
function describeClose(lastDisconnect) {
    const err = lastDisconnect && lastDisconnect.error;
    const mins = minutesSinceOpen();
    const parts = [
        `[DIAG] close: code=${err && err.output ? err.output.statusCode : 'n/a'}`,
        `afterOpen=${mins === null ? 'n/a' : mins.toFixed(2) + 'm'}`,
        `message=${err && err.message ? err.message : 'n/a'}`
    ];
    if (err && typeof err === 'object') {
        parts.push(`errKeys=${safeJson(Object.keys(err))}`);
        if (err.data !== undefined) parts.push(`data=${safeJson(describeNode(err.data))}`);
        if (err.output && err.output.payload) parts.push(`payload=${safeJson(err.output.payload)}`);
    }
    return parts.join(' ');
}

// Passive taps on the raw websocket. They only read; nothing is acked or changed.
function attachSocketTaps(sock, logger) {
    const ws = sock && sock.ws;
    if (!ws || typeof ws.on !== 'function') {
        logger.warn('[DIAG] sock.ws.on is not available — raw stanza taps skipped (close logging still works).');
        return;
    }

    let statusSeen = 0;
    ws.on('CB:status', (node) => {
        statusSeen++;
        if (statusSeen <= 5 || statusSeen % 50 === 0) {
            logger.warn(`[DIAG] top-level <status> stanza #${statusSeen}: ${safeJson(describeNode(node))}`);
        }
    });

    ws.on('CB:stream:error', (node) => {
        logger.error(`[DIAG] stream:error node: ${safeJson(describeNode(node))}`);
    });
}

// ---- 3. inbound tracking ---------------------------------------------------

const upserts = { counts: {}, lastAt: 0, lastType: null };

function recordUpsert(type, count) {
    const key = type || 'unknown';
    upserts.counts[key] = (upserts.counts[key] || 0) + (count || 0);
    upserts.lastAt = Date.now();
    upserts.lastType = key;
}

function heartbeatSuffix() {
    const types = Object.entries(upserts.counts).map(([k, v]) => `${k}:${v}`).join('/') || 'none';
    const ago = upserts.lastAt ? `${Math.round((Date.now() - upserts.lastAt) / 60000)}m` : 'never';
    const free = tmpUtil.freeSpace(tmpUtil.currentTempDir());
    const tmpFree = free ? ` tmpFree=${Math.round(free.freeBytes / 1048576)}MB` : '';
    return ` upserts=${types} lastUpsert=${ago}${upserts.lastType ? `(${upserts.lastType})` : ''}${tmpFree}`;
}

module.exports = {
    describeNode,
    parseHandlers,
    scanInstalledBaileys,
    logInstalledBaileys,
    markOpen,
    describeClose,
    attachSocketTaps,
    recordUpsert,
    heartbeatSuffix
};
