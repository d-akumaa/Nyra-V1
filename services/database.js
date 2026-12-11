const fs = require('fs');
const path = require('path');
const logger = require('./logger');

class DatabaseManager {
    constructor(dbFileName = 'database.json') {
        this.dbDir = path.resolve(__dirname, '..', 'data');
        this.backupDir = path.resolve(this.dbDir, 'backups');
        this.dbPath = path.join(this.dbDir, dbFileName);
        
        // In-memory cache for ultra-fast lookups
        this.cache = new Map();
        this.isLoaded = false;
        this.currentVersion = 1; // Schema migration version
    }

    /**
     * Initializes database directories, loads data into cache, and runs migrations.
     */
    init() {
        try {
            if (!fs.existsSync(this.dbDir)) {
                fs.mkdirSync(this.dbDir, { recursive: true });
            }
            if (!fs.existsSync(this.backupDir)) {
                fs.mkdirSync(this.backupDir, { recursive: true });
            }

            if (fs.existsSync(this.dbPath)) {
                const rawData = fs.readFileSync(this.dbPath, 'utf8');
                const parsed = JSON.parse(rawData);

                // Check schema migration
                const dbVersion = parsed._version || 1;
                const dataPool = parsed.data || parsed; // Backward compatibility

                if (dbVersion < this.currentVersion) {
                    logger.info(`🔄 Migrating database from v${dbVersion} to v${this.currentVersion}...`);
                    this.migrate(dbVersion, dataPool);
                }

                // Populate cache
                for (const [key, value] of Object.entries(dataPool)) {
                    if (key !== '_version') {
                        this.cache.set(key, value);
                    }
                }
            } else {
                this.saveSync({ _version: this.currentVersion, data: {} });
            }

            this.isLoaded = true;
            logger.info(`💾 Database Engine initialized: Loaded ${this.cache.size} record(s) into memory cache.`);
        } catch (err) {
            logger.error('❌ Fatal error initializing database:', err);
            // Create fallback backup snapshot if corruption occurred
            this.createBackup('corrupted_fallback');
        }
    }

    /**
     * Retrieves a record by key (reads from cache for high performance).
     */
    get(key) {
        if (!this.isLoaded) this.init();
        return this.cache.get(key) || null;
    }

    /**
     * Sets or updates a record in cache.
     */
    set(key, value) {
        if (!this.isLoaded) this.init();
        this.cache.set(key, value);
    }

    /**
     * Deletes a record from cache.
     */
    delete(key) {
        if (!this.isLoaded) this.init();
        return this.cache.delete(key);
    }

    /**
     * Checks if a key exists.
     */
    has(key) {
        if (!this.isLoaded) this.init();
        return this.cache.has(key);
    }

    /**
     * Returns all records as a plain object.
     */
    all() {
        if (!this.isLoaded) this.init();
        const obj = {};
        for (const [k, v] of this.cache.entries()) {
            obj[k] = v;
        }
        return obj;
    }

    /**
     * Atomically saves cache to disk (prevents file corruption via temp write).
     */
    save() {
        try {
            const dataObj = {};
            for (const [k, v] of this.cache.entries()) {
                dataObj[k] = v;
            }

            const payload = {
                _version: this.currentVersion,
                updatedAt: new Date().toISOString(),
                data: dataObj
            };

            const tempPath = `${this.dbPath}.tmp`;
            fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8');
            fs.renameSync(tempPath, this.dbPath); // Atomic swap
            return true;
        } catch (err) {
            logger.error('❌ Failed to save database to disk:', err);
            return false;
        }
    }

    /**
     * Synchronous save helper for initialization.
     */
    saveSync(payload) {
        fs.writeFileSync(this.dbPath, JSON.stringify(payload, null, 2), 'utf8');
    }

    /**
     * Creates a timestamped snapshot backup of the database, then prunes
     * old backups so this directory can never grow unbounded. Every backup
     * before today just accumulated forever with no cleanup — this keeps
     * only the most recent MAX_BACKUPS files.
     */
    createBackup(label = 'manual') {
        const MAX_BACKUPS = 10;
        try {
            if (!fs.existsSync(this.dbPath)) return false;
            const timestamp = new Date().toISOString().replace(/[:/]/g, '-');
            const backupFileName = `backup_${label}_${timestamp}.json`;
            const backupFilePath = path.join(this.backupDir, backupFileName);
            
            fs.copyFileSync(this.dbPath, backupFilePath);
            logger.info(`📦 Database backup created successfully: ${backupFileName}`);

            const allBackups = fs.readdirSync(this.backupDir)
                .filter(f => f.startsWith('backup_') && f.endsWith('.json'))
                .map(f => ({ name: f, path: path.join(this.backupDir, f), mtime: fs.statSync(path.join(this.backupDir, f)).mtimeMs }))
                .sort((a, b) => b.mtime - a.mtime);

            const toDelete = allBackups.slice(MAX_BACKUPS);
            for (const old of toDelete) {
                try { fs.unlinkSync(old.path); } catch (e) {}
            }
            if (toDelete.length > 0) {
                logger.info(`🧹 Pruned ${toDelete.length} old backup(s), keeping the ${MAX_BACKUPS} most recent.`);
            }

            return true;
        } catch (err) {
            logger.error('❌ Failed to create database backup:', err);
            return false;
        }
    }

    /**
     * Handles schema migrations when structural changes occur in future versions.
     */
    migrate(oldVersion, data) {
        // Example migration pipeline:
        // if (oldVersion === 1) { 
        //     for (const key of Object.keys(data)) {
        //         if (!data[key].rpgStats) data[key].rpgStats = {};
        //     }
        // }
        logger.info('✅ Database migration completed successfully.');
    }
}

// Export singleton instance
const db = new DatabaseManager();
module.exports = db;
