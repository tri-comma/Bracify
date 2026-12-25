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
let shown = false; // the window has shown the project list
let opening = null; // the start (or restart) in progress; settles when it ended or gave up
let asking = false; // a question of the start is on the screen
let onCrash = null; // told when the window stops working while it loads the project list
let openAgain = false; // Studio was started again while it was ending

const dataDir = keyPaths().dir;
const list = path.join(dataDir, 'data.db');

const logger = (message) => log.write(message);

function showLog() {
    if (log.file) shell.showItemInFolder(log.file);
}

const openInBrowser = (url) => shell.openExternal(url).catch((e) => logger(`Could not open ${url} in the browser: ${e.message}`));

// A message box on the window when there is one. options: { message, detail, buttons: [[label, answer], ...], ... }
async function ask({ buttons, ...options }) {
    const all = { type: 'warning', title: TEXT.APP, noLink: true, buttons: buttons.map(b => b[0]), ...options };
    const window = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null;
    const { response } = await (window ? dialog.showMessageBox(window, all) : dialog.showMessageBox(all));
    return buttons[response][1];
}

// A question of the start; asks again after "Show log". 'quit' without a dialog once Studio is ending.
async function askWithLog(options) {
    for (;;) {
        if (quitState) return 'quit';
        asking = true;
        const answer = await ask(options).finally(() => { asking = false; });
        if (quitState) return 'quit';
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
        if (where === 'browser') openInBrowser(url);
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.setWindowOpenHandler(({ url }) => {
        if (isWebUrl(url)) openInBrowser(url);
        return { action: 'deny' };
    });
    contents.session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    contents.session.setPermissionCheckHandler(() => false);
    contents.on('render-process-gone', (_event, details) => {
        if (ending() || details.reason === 'clean-exit') return;
        logger(`The window stopped working: ${details.reason}`);
        const again = Date.now() - lastCrash < CRASH_WINDOW_MS;
        lastCrash = Date.now();
        if (onCrash) return onCrash(again);
        if (opening) return; // a question of the start is shown, or the server is being stopped
        const { publishing, exporting } = systemServer ? systemServer.busy() : {};
        if (!again) contents.reload();
        // A publish or an export goes on without the window, and the question before quitting is answered first: only the
        // screen starts over
        else if (publishing || exporting || quitState === 'asking') setTimeout(() => { if (!ending() && !opening && !window.isDestroyed()) window.loadURL(new URL('/', studioUrl).href).catch(() => { }); }, 1000);
        else begin(() => restart(problem('The window stopped working twice')));
    });
    // Closing the window ends Studio on every system: a preview must not go on without a window that shows it
    window.on('close', (event) => {
        if (quitState === 'done') return;
        event.preventDefault();
        app.quit();
    });
    window.on('closed', () => { mainWindow = null; });
    return window;
}

const ending = () => quitState === 'stopping' || quitState === 'done';
const problem = (message) => Object.assign(new Error(message), { screen: true });

// Only one start or restart at a time, and quitting waits for it
function begin(job) {
    opening = job().catch((e) => logger(`Starting failed: ${e.stack || e}`)).finally(() => { opening = null; });
}

// Shows the project list in the window. A window that stops working meanwhile gets a second chance.
async function loadList() {
    for (;;) {
        const crash = new Promise((resolve) => { onCrash = (again) => resolve({ crashed: true, again }); });
        const load = mainWindow.loadURL(studioUrl).then(() => ({}), (error) => ({ error: loadFailed(error) ? error : null }));
        let end = await Promise.race([crash, load]);
        // The load can fail just before the window is reported as gone
        if (end.error) end = await Promise.race([crash, new Promise((resolve) => setTimeout(resolve, 500, end))]);
        onCrash = null;
        if (quitState) return;
        if (end.crashed && end.again) throw problem('The window stopped working twice');
        if (end.error) throw Object.assign(end.error, { screen: true });
        if (!end.crashed) return;
    }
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
            await loadList();
            if (quitState) return;
            shown = true;
            mainWindow.show();
            return;
        } catch (e) {
            if (quitState) return;
            if (systemServer) { await systemServer.stop().catch(() => { }); systemServer = null; }
            if (quitState) return;
            if (!(await reportProblem(e))) return app.quit();
        }
    }
}

async function restart(error) {
    const server = systemServer;
    systemServer = null;
    if (server) await server.stop().catch(() => { });
    if (quitState) return;
    if (await reportProblem(error)) await open();
    else app.quit();
}

// What must end before the app: the start in progress (SQLite aborts the process when it is torn down in the middle of a
// call), then the server with its previews. A question of the start is not waited for.
async function finish() {
    if (opening && !asking) await opening;
    if (systemServer) await systemServer.stop();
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
    let timer;
    const limit = new Promise((resolve) => { timer = setTimeout(resolve, QUIT_TIMEOUT_MS); });
    await Promise.race([finish().catch((e) => logger(`Stopping failed: ${e.message}`)), limit]);
    clearTimeout(timer);
    if (systemServer) systemServer.killPreviews();
    // app.quit() has no effect inside the before-quit that called this
    await new Promise((resolve) => setImmediate(resolve));
    quitState = 'done';
    if (openAgain) app.relaunch();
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
                { label: DOCUMENTATION, click: () => openInBrowser(TEXT.DOCUMENTATION_URL) },
                { label: SHOW_LOG, click: showLog }
            ]
        }
    ]));
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (ending()) { openAgain = true; return; }
        if (!mainWindow || !shown) return;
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
        if (quitState) return;
        log = openLog([dataDir, app.getPath('userData')]);
        setMenu();
        begin(open);
    });
}
