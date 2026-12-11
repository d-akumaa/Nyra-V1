const fs = require('fs');
const path = require('path');

const TEMP_FILE_PATTERN = /^(temp_|ps_out_|ps_in_|pin_|tg_).*\.(gif|mp4|webp|webm|jpg|jpeg|png|mp3|ogg)$/i;

const SCAN_DIRS = [
    process.cwd(),
    path.join(process.cwd(), 'temp')
];

function formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

function sweepTempFiles({ maxAgeMs = 30 * 60 * 1000 } = {}) {
    const now = Date.now();
    let deletedCount = 0;
    let freedBytes = 0;
    const errors = [];

    for (const dir of SCAN_DIRS) {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (e) {
            continue;
        }

        for (const entry of entries) {
            if (!entry.isFile()) continue;
            if (!TEMP_FILE_PATTERN.test(entry.name)) continue;

            const fullPath = path.join(dir, entry.name);
            try {
                const stats = fs.statSync(fullPath);
                if (now - stats.mtimeMs < maxAgeMs) continue;

                freedBytes += stats.size;
                fs.unlinkSync(fullPath);
                deletedCount++;
            } catch (e) {
                errors.push(`${entry.name}: ${e.message}`);
            }
        }
    }

    return { deletedCount, freedBytes, freedFormatted: formatBytes(freedBytes), errors };
}

module.exports = { sweepTempFiles, formatBytes };
