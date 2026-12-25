const fs = require('fs');
const EngineServer = require('@bracify/engine/server/index.cjs');
const db = require('@bracify/engine/server/db/index.cjs');
const migrate = require('@bracify/engine/server/studio-migrate.cjs');
const sqlite3 = require('sqlite3'); // Use Electron-compatible sqlite3

// The Studio server of the desktop app. Studio's own data is in dataDir, never in the app's folder.
class SystemServer {
    constructor(logger, dataDir) {
        this.logger = logger;
        this.dataDir = dataDir;
        // Port 0: any free port. It is never shown, and 3000 stays free for the previews.
        this.engine = new EngineServer(0, logger, { sqlite3, manageProjects: true, dataDir });
    }

    setChooseFolderHandler(handler) {
        this.engine.setChooseFolderHandler(handler);
    }

    setShowFolderHandler(handler) {
        this.engine.setShowFolderHandler(handler);
    }

    // Opens Studio's screens and its project list; throws when the list is damaged
    async openStudio(studioDir) {
        fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
        await this.engine.setCurrentProjectPath(studioDir);
        await db.quickCheck();
    }

    // -> { added, late, failed }, see studio-migrate.cjs
    importEarlierLists(studioDir, historyFile) {
        return migrate.importEarlierLists({ sqlite3, studioDir, dataDir: this.dataDir, historyFile, logger: this.logger });
    }

    skipSources(sources) {
        return migrate.skipSources(sources);
    }

    // Resolves the port
    start() {
        return this.engine.start();
    }

    // { publishing, exporting }
    busy() {
        return this.engine.studioData.projects.busy();
    }

    async stop() {
        try { await this.engine.stop(); } finally { await db.close(); } // the list is open before the server listens
    }

    killPreviews() {
        this.engine.processManager.killAllSync();
    }

    // The damaged project list is kept under another name (returned); call it with the server stopped
    static setAsideDatabase(dataDir) {
        return migrate.setAsideDatabase(dataDir);
    }
}

module.exports = SystemServer;
