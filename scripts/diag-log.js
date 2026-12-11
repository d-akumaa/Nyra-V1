#!/usr/bin/env node
// scripts/diag-log.js
//
// Reads the bot's app.log and answers: how long does each connection last, how
// many drops land at ~50 minutes, and when was the last inbound message?
//
//   node scripts/diag-log.js                      (logs/app.log.old + logs/app.log)
//   node scripts/diag-log.js path/a.log path/b.log
//
// Log timestamps are written with toISOString(), so they are UTC.

const fs = require('fs');
const path = require('path');

const LINE = /^\[?(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]? \[(\w+)\] (.*)$/;

function parseTime(s) {
    return new Date(s.replace(' ', 'T') + 'Z').getTime();
}

function analyse(text) {
    const opens = [];
    const closes = [];
    const inbound = [];

    for (const line of text.split(/\r?\n/)) {
        const m = LINE.exec(line);
        if (!m) continue;
        const t = parseTime(m[1]);
        const msg = m[3];
        if (msg.includes('WhatsApp bot connected successfully')) opens.push(t);
        else if (msg.startsWith('Connection lost.')) {
            const code = (/Code:\s*(\S+)/.exec(msg) || [])[1] || 'n/a';
            const reason = (/Reason:\s*(.*)$/.exec(msg) || [])[1] || '';
            closes.push({ t, code, reason });
        } else if (msg.includes('Inbound payload received')) inbound.push(t);
    }

    const drops = [];
    let oi = -1;
    const events = [
        ...opens.map(t => ({ t, k: 'open' })),
        ...closes.map(c => ({ t: c.t, k: 'close', c }))
    ].sort((a, b) => a.t - b.t || (a.k === 'open' ? -1 : 1));

    let lastOpen = null;
    for (const e of events) {
        if (e.k === 'open') { lastOpen = e.t; continue; }
        if (lastOpen !== null) {
            drops.push({
                at: e.t,
                code: e.c.code,
                reason: e.c.reason,
                minutes: (e.t - lastOpen) / 60000
            });
            lastOpen = null;
        }
    }

    const nearFifty = drops.filter(d => Math.abs(d.minutes - 50) <= 0.5);
    const byKey = {};
    for (const d of drops) {
        const key = `${d.code} ${d.reason}`.trim();
        byKey[key] = (byKey[key] || 0) + 1;
    }

    let longestGapMin = 0;
    for (let i = 1; i < inbound.length; i++) {
        longestGapMin = Math.max(longestGapMin, (inbound[i] - inbound[i - 1]) / 60000);
    }

    return {
        opens: opens.length,
        drops,
        nearFifty,
        byKey,
        inboundCount: inbound.length,
        lastInbound: inbound.length ? new Date(inbound[inbound.length - 1]).toISOString() : null,
        longestGapMin
    };
}

function iso(t) {
    return new Date(t).toISOString().replace('T', ' ').slice(0, 19);
}

function report(r) {
    const out = [];
    out.push(`Connections opened: ${r.opens}`);
    out.push(`Drops with a matching open: ${r.drops.length}`);
    out.push(`Drops at 50.0 min (±0.5): ${r.nearFifty.length} of ${r.drops.length}`);
    out.push('');
    out.push('Each drop (UTC):');
    for (const d of r.drops) {
        out.push(`  ${iso(d.at)}  after ${d.minutes.toFixed(2)} min  code=${d.code}  ${d.reason}`);
    }
    out.push('');
    out.push('By code and reason:');
    for (const [k, v] of Object.entries(r.byKey)) out.push(`  ${v} x ${k}`);
    out.push('');
    out.push(`"Inbound payload received" lines: ${r.inboundCount}`);
    out.push(`Last inbound line: ${r.lastInbound || 'none in these files'}`);
    if (r.inboundCount > 1) out.push(`Longest gap between inbound lines: ${r.longestGapMin.toFixed(1)} min`);
    if (r.inboundCount === 0) {
        out.push('No inbound lines at all: either nobody messaged the bot, or messages never arrived as a "notify" upsert.');
    }
    return out.join('\n');
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const logsDir = path.resolve(__dirname, '..', 'logs');
    const files = args.length ? args : [path.join(logsDir, 'app.log.old'), path.join(logsDir, 'app.log')];

    let text = '';
    for (const f of files) {
        try {
            text += fs.readFileSync(f, 'utf8') + '\n';
        } catch (e) {
            console.error(`(skipping ${f}: ${e.message})`);
        }
    }
    if (!text.trim()) {
        console.error('No log text read. Pass the log path as an argument.');
        process.exit(1);
    }
    console.log(report(analyse(text)));
}

module.exports = { analyse, report };
