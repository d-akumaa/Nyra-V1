const logger = require('./logger');
const db = require('./database');

const scheduledTasks = [];

/**
 * Initializes automated background jobs.
 */
function initScheduler() {
    logger.info('⏰ Initializing background task scheduler...');

    // Task 1: Automated Database Backup every 2 hours
    const backupInterval = setInterval(() => {
        try {
            db.createBackup('scheduled');
            logger.info('📦 Scheduled background database backup executed successfully.');
        } catch (err) {
            logger.error('❌ Failed scheduled database backup:', err);
        }
    }, 2 * 60 * 60 * 1000);

    scheduledTasks.push(backupInterval);

    logger.info(`⏰ Scheduler active: ${scheduledTasks.length} background task(s) registered.`);
}

/**
 * Clears all active intervals on shutdown.
 */
function stopScheduler() {
    for (const task of scheduledTasks) {
        clearInterval(task);
    }
    scheduledTasks.length = 0;
    logger.info('⏰ Background task scheduler stopped.');
}

module.exports = {
    initScheduler,
    stopScheduler
};
