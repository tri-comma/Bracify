const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const path = require('path');
const { keyPaths } = require('@bracify/engine/server/publish/studio-key.cjs');
const SystemServer = require('./server');
const { startStudio, startProblem } = require('./start-studio');
const { whereToOpen, isWebUrl, loadFailed } = require('./navigation');
const { openLog } = require('./log');
const TEXT = require('./text');

const STUDIO_DIR = path.join(__dirname, '..', 'studio');
const QUIT_TIMEOUT_MS = 10000;
const CRASH_WINDOW_MS = 60000;

let mainWindow = null;
let systemServer = null;
let studioUrl = '';
let log = null;
let quitState = ''; // '' | 'asking' | 'stopping' | 'done'
let lastCrash = 0;

const dataDir = keyPaths().dir;
const list = path.join(dataDir, 'data.db');

const logger = (message) => log.write(message);

function showLog() {
    if (log.file) shell.showItemInFolder(log.file);
}

// A message box on the window when there is one. options: { message, detail, buttons: [[label, answer], ...], ... }
async function ask({ buttons, ...options }) {
    const all = { type: 'warning', title: TEXT.APP, noLink: true, buttons: buttons.map(b => b[0]), ...options };
    const window = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null;
    const { response } = await (window ? dialog.showMessageBox(window, all) : dialog.showMessageBox(all));
    return buttons[response][1];
}

// Asks again after "Show log"
async function askWithLog(options) {
    for (;;) {
        const answer = await ask(options);
        if (answer !== 'log') return answer;
        showLog();
    }
}

async function chooseFolder({ title, buttonLabel } = {}) {
    const result = await dialog.showOpenDialog(mainWindow, {
        title, message: title, buttonLabel, properties: ['openDirectory', 'createDirectory']
    });
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
}

const askAboutEarlierList = (files) => askWithLog({
    message: TEXT.EARLIER_LIST,
    detail: TEXT.EARLIER_LIST_DETAIL(files),
    buttons: [[TEXT.TRY_AGAIN, 'retry'], [TEXT.SKIP, 'skip'], [TEXT.SHOW_LOG, 'log'], [TEXT.QUIT, 'quit']],
    cancelId: 3
});

// Resolves true to try again
async function reportProblem(error) {
    for (;;) {
        logger(`Studio could not start: ${(error && error.stack) || error}`);
        const { reason, newList } = startProblem(error);
        const buttons = [[TEXT.TRY_AGAIN, 'retry'], ...(newList ? [[TEXT.NEW_LIST, 'new']] : []), [TEXT.SHOW_LOG, 'log'], [TEXT.QUIT, 'quit']];
        const detail = TEXT.START_REASONS[reason]({ dataDir, list }) + (newList ? `\n\n${TEXT.NEW_LIST_HELP}` : '');
        const answer = await askWithLog({ type: 'error', message: TEXT.START_FAILED, detail, buttons, cancelId: buttons.length - 1 });
        if (answer !== 'new') return answer === 'retry';
        try {
            logger(`The damaged project list is kept as ${SystemServer.setAsideDatabase(dataDir)}`);
            return true;
        } catch (e) { error = e; }
    }
}

function createWindow() {
    const window = new BrowserWindow({
        width: 1100,
        height: 800,
        minWidth: 480,
        minHeight: 400,
        title: TEXT.APP,
        backgroundColor: '#0a0a0c',
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    const contents = window.webContents;
    // Only Studio's screens are shown in the window; other pages open in the usual browser
    const guard = (event, url) => {
        const where = whereToOpen(url, new URL(studioUrl).origin);
        if (where === 'stay') return;
        event.preventDefault();
        if (where === 'browser') shell.openExternal(url);
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.setWindowOpenHandler(({ url }) => {
        if (isWebUrl(url)) shell.openExternal(url);
        return { action: 'deny' };
    });
    contents.session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    contents.session.setPermissionCheckHandler(() => false);
    contents.on('render-process-gone', (_event, details) => {
        if (quitState || details.reason === 'clean-exit') return;
        logger(`The window stopped working: ${details.reason}`);
        const again = Date.now() - lastCrash < CRASH_WINDOW_MS;
        lastCrash = Date.now();
        if (again) restart(Object.assign(new Error('The window stopped working twice'), { screen: true }));
        else contents.reload();
    });
    // Closing the window ends Studio on every system: a preview must not go on without a window that shows it
    window.on('close', (event) => {
        if (quitState === 'done') return;
        event.preventDefault();
        app.quit();
    });
    return window;
}

// Starts the server and shows the project list; asks what to do when that fails
async function open() {
    for (;;) {
        try {
            const started = await startStudio({
                SystemServer, studioDir: STUDIO_DIR, dataDir, logger, chooseFolder, askAboutEarlierList,
                historyFile: path.join(app.getPath('userData'), 'history.json'),
                showFolder: (target) => shell.showItemInFolder(target)
            });
            if (!started) return app.quit();
            systemServer = started.systemServer;
            studioUrl = started.url;
            if (quitState) return;
            if (!mainWindow) mainWindow = createWindow();
            try { await mainWindow.loadURL(studioUrl); } catch (e) { if (loadFailed(e)) throw Object.assign(e, { screen: true }); }
            if (quitState) return;
            mainWindow.show();
            return;
        } catch (e) {
            if (quitState) return;
            if (systemServer) { await systemServer.stop().catch(() => { }); systemServer = null; }
            if (!(await reportProblem(e))) return app.quit();
        }
    }
}

async function restart(error) {
    const server = systemServer;
    systemServer = null;
    if (server) await server.stop().catch(() => { });
    if (await reportProblem(error)) await open();
    else app.quit();
}

// Stops the previews before the app ends
async function quit() {
    const { publishing, exporting } = systemServer ? systemServer.busy() : {};
    if (publishing || exporting) {
        quitState = 'asking';
        const answer = await ask({
            message: publishing ? TEXT.QUIT_PUBLISHING : TEXT.QUIT_EXPORTING,
            buttons: [[TEXT.KEEP_RUNNING, 'keep'], [TEXT.QUIT, 'quit']],
            defaultId: 0,
            cancelId: 0
        });
        if (answer === 'keep') { quitState = ''; return; }
    }
    quitState = 'stopping';
    if (mainWindow) mainWindow.hide();
    if (systemServer) {
        let timer;
        const limit = new Promise((resolve) => { timer = setTimeout(resolve, QUIT_TIMEOUT_MS); });
        await Promise.race([systemServer.stop().catch((e) => logger(`Stopping failed: ${e.message}`)), limit]);
        clearTimeout(timer);
        systemServer.killPreviews();
    }
    quitState = 'done';
    app.quit();
}

function setMenu() {
    const { VIEW, BACK, HELP, DOCUMENTATION, SHOW_LOG } = TEXT.MENU;
    Menu.setApplicationMenu(Menu.buildFromTemplate([
        ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
        { role: 'editMenu' },
        {
            label: VIEW,
            submenu: [
                { label: BACK, accelerator: process.platform === 'darwin' ? 'Cmd+[' : 'Alt+Left', click: () => { if (mainWindow && mainWindow.webContents.canGoBack()) mainWindow.webContents.goBack(); } },
                { role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }
            ]
        },
        { role: 'windowMenu' },
        {
            label: HELP,
            role: 'help',
            submenu: [
                { label: DOCUMENTATION, click: () => shell.openExternal(TEXT.DOCUMENTATION_URL) },
                { label: SHOW_LOG, click: showLog }
            ]
        }
    ]));
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (!mainWindow) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    });
    // The window decides (its 'close'); a dialog shown before there is a window must not end the app when it closes
    app.on('window-all-closed', () => { });
    app.on('before-quit', (event) => {
        if (quitState === 'done') return;
        event.preventDefault();
        if (!quitState) quit();
    });
    app.whenReady().then(() => {
        log = openLog([dataDir, app.getPath('userData')]);
        setMenu();
        return open();
    });
}
