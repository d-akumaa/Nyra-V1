const fs = require('fs');
const path = require('path');
const config = require('../config');

const MAX_LOG_SIZE_BYTES = 5 * 1024 * 1024; // 5MB per file, 10MB max between app+error+their .old copies

class Logger {
    constructor() {
        this.logsDir = config.paths.logs;
        this.appLogPath = path.join(this.logsDir, 'app.log');
        this.errorLogPath = path.join(this.logsDir, 'error.log');

        // Ensure logs directory exists
        if (!fs.existsSync(this.logsDir)) {
            fs.mkdirSync(this.logsDir, { recursive: true });
        }
    }

    _getTimestamp() {
        return new Date().toISOString().replace('T', ' ').substring(0, 19);
    }

    _format(level, message) {
        return `[${this._getTimestamp()}] [${level.toUpperCase()}] ${message}`;
    }

    // Previously unbounded — appendFileSync forever with no cap or rotation
    // was the most likely actual cause of the disk filling up, given how
    // verbose logging got tonight (heartbeats, every plugin load line on
    // every restart, every inbound message) across a lot of restarts today.
    // Once a file crosses MAX_LOG_SIZE_BYTES, it's rotated to .old
    // (overwriting any previous .old) and a fresh file starts — bounded at
    // roughly 2x MAX_LOG_SIZE_BYTES per log file, permanently, no matter
    // how long the process runs or how many restarts happen.
    _rotateIfNeeded(filePath) {
        try {
            if (!fs.existsSync(filePath)) return;
            const { size } = fs.statSync(filePath);
            if (size < MAX_LOG_SIZE_BYTES) return;
            const rotatedPath = `${filePath}.old`;
            fs.renameSync(filePath, rotatedPath);
        } catch (err) {
            console.error('Failed to rotate log file:', err);
        }
    }

    _writeToFile(filePath, content) {
        try {
            this._rotateIfNeeded(filePath);
            fs.appendFileSync(filePath, content + '\n', 'utf-8');
        } catch (err) {
            console.error('Failed to write to log file:', err);
        }
    }

    info(message) {
        const formatted = this._format('INFO', message);
        console.log(`\x1b[36m${formatted}\x1b[0m`); // Cyan text in terminal
        this._writeToFile(this.appLogPath, formatted);
    }

    warn(message) {
        const formatted = this._format('WARN', message);
        console.warn(`\x1b[33m${formatted}\x1b[0m`); // Yellow text in terminal
        this._writeToFile(this.appLogPath, formatted);
    }

    error(message, errorObj = null) {
        let fullMessage = message;
        if (errorObj && errorObj.stack) {
            fullMessage += `\nStack: ${errorObj.stack}`;
        } else if (errorObj) {
            fullMessage += ` | Details: ${JSON.stringify(errorObj)}`;
        }

        const formatted = this._format('ERROR', fullMessage);
        console.error(`\x1b[31m${formatted}\x1b[0m`); // Red text in terminal
        
        this._writeToFile(this.appLogPath, formatted);
        this._writeToFile(this.errorLogPath, formatted);
    }

    debug(message) {
        if (!config.isDev && config.logLevel !== 'debug') return;
        const formatted = this._format('DEBUG', message);
        console.log(`\x1b[90m${formatted}\x1b[0m`); // Gray text in terminal
        this._writeToFile(this.appLogPath, formatted);
    }
}

// Export a singleton instance so all modules share the exact same logger
module.exports = new Logger();
