const fs = require('fs');
const path = require('path');
const { t } = require('@bracify/engine/server/studio-i18n/index.cjs');

// Starting the Studio server, without anything of Electron so that the tests start it in the same way.
// options: SystemServer, studioDir, templatesDir, dataDir, historyFile, logger, chooseFolder(options), showFolder(path), and
// askAboutEarlierList(files) -> 'retry' | 'skip' | 'quit', asked when an earlier project list could not be read.
// Resolves { systemServer, url }, or null for 'quit'. On an error everything is closed again before it is thrown.
async function startStudio({ SystemServer, studioDir, templatesDir, dataDir, historyFile, logger, chooseFolder, showFolder, askAboutEarlierList }) {
    if (!fs.existsSync(path.join(studioDir, 'index.html'))) throw new Error(`The Studio screens are missing: ${studioDir}`);
    const systemServer = new SystemServer(logger, dataDir, templatesDir);
    try {
        systemServer.setChooseFolderHandler(chooseFolder);
        systemServer.setShowFolderHandler(showFolder);
        await systemServer.openStudio(studioDir);
        let late = false;
        for (;;) {
            const result = await systemServer.importEarlierLists(studioDir, historyFile);
            late = late || result.late;
            if (!result.failed.length) break;
            const answer = await askAboutEarlierList(result.failed);
            if (answer === 'quit') { await systemServer.stop(); return null; }
            if (answer === 'skip') { await systemServer.skipSources(result.failed); break; }
        }
        let port;
        try { port = await systemServer.start(); } catch (e) { throw Object.assign(e, { screen: true }); }
        return { systemServer, url: `http://127.0.0.1:${port}/${late ? '?notice=imported' : ''}` };
    } catch (e) {
        await systemServer.stop().catch(() => { });
        throw e;
    }
}

// Why Studio could not start: { reason, newList } (newList: only a damaged list can be replaced; one that is in use or cannot
// be written is not damaged). reason: see gui.reason.* of studio-i18n.
function startProblem(error) {
    const code = String((error && error.code) || '');
    if (/^SQLITE_(CORRUPT|NOTADB)/.test(code)) return { reason: 'list', newList: true };
    if (/^SQLITE_(BUSY|LOCKED)/.test(code)) return { reason: 'list', newList: false };
    if (code === 'ENOSPC' || code.startsWith('SQLITE_FULL')) return { reason: 'disk', newList: false };
    if (error && error.screen) return { reason: 'screen', newList: false };
    if (['EACCES', 'EPERM', 'EROFS'].includes(code) || /^SQLITE_(CANTOPEN|READONLY|PERM)/.test(code)) return { reason: 'write', newList: false };
    return { reason: 'other', newList: false };
}

// What the dialog says about it. paths: { dataDir, list }
function startDetail({ reason, newList }, paths) {
    const help = newList ? t('gui.newListHelp') : reason === 'list' ? t('gui.listHelp') : '';
    return t(`gui.reason.${reason}`, paths) + (help ? `\n\n${help}` : '');
}

module.exports = { startStudio, startProblem, startDetail };
