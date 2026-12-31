const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const path = require('path');
const { keyPaths } = require('@bracify/engine/server/publish/studio-key.cjs');
const SystemServer = require('./server');
const { startStudio, startProblem, startDetail } = require('./start-studio');
const { whereToOpen, isWebUrl, loadFailed } = require('./navigation');
const { openLog } = require('./log');
const { t, setPcLanguage, setOnChange } = require('@bracify/engine/server/studio-i18n/index.cjs');

const STUDIO_DIR = path.join(__dirname, '..', 'studio');
const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');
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
    const all = { type: 'warning', title: t('gui.app'), noLink: true, buttons: buttons.map(b => b[0]), ...options };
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
    message: t('gui.earlierList'),
    detail: t('gui.earlierListDetail', { files: files.join('\n') }),
    buttons: [[t('gui.tryAgain'), 'retry'], [t('gui.skip'), 'skip'], [t('gui.showLog'), 'log'], [t('gui.quit'), 'quit']],
    cancelId: 3
});

// Resolves true to try again
async function reportProblem(error) {
    for (;;) {
        logger(`Studio could not start: ${(error && error.stack) || error}`);
        const problem = startProblem(error), { newList } = problem;
        const buttons = [[t('gui.tryAgain'), 'retry'], ...(newList ? [[t('gui.newList'), 'new']] : []), [t('gui.showLog'), 'log'], [t('gui.quit'), 'quit']];
        const detail = startDetail(problem, { dataDir, list });
        const answer = await askWithLog({ type: 'error', message: t('gui.startFailed'), detail, buttons, cancelId: buttons.length - 1 });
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
        title: t('gui.app'),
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
                SystemServer, studioDir: STUDIO_DIR, templatesDir: TEMPLATES_DIR, dataDir, logger, chooseFolder, askAboutEarlierList,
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
            message: t(publishing ? 'gui.quitPublishing' : 'gui.quitExporting'),
            buttons: [[t('gui.keepRunning'), 'keep'], [t('gui.quit'), 'quit']],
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

// Written out item by item: the names Electron gives to its roles are always English
function setMenu() {
    const mac = process.platform === 'darwin', line = { type: 'separator' };
    const roles = (...names) => names.map(role => ({ role, label: t(`menu.${role}`) }));
    const goBack = () => { if (mainWindow && mainWindow.webContents.canGoBack()) mainWindow.webContents.goBack(); };
    // The rest of the Edit menu of a Mac, as in the default one of Electron
    const macEdit = [
        ...roles('pasteAndMatchStyle', 'delete', 'selectAll'), line,
        { label: t('menu.substitutions'), submenu: [...roles('showSubstitutions'), line, ...roles('toggleSmartQuotes', 'toggleSmartDashes', 'toggleTextReplacement')] },
        { label: t('menu.speech'), submenu: roles('startSpeaking', 'stopSpeaking') }
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate([
        ...(mac ? [{ role: 'appMenu', label: t('gui.app'), submenu: [...roles('about'), line, ...roles('services'), line, ...roles('hide', 'hideOthers', 'unhide'), line, ...roles('quit')] }] : []),
        { role: 'editMenu', label: t('menu.edit'), submenu: [...roles('undo', 'redo'), line, ...roles('cut', 'copy', 'paste'), ...(mac ? macEdit : [...roles('delete'), line, ...roles('selectAll')])] },
        {
            label: t('menu.view'),
            submenu: [{ label: t('menu.back'), accelerator: mac ? 'Cmd+[' : 'Alt+Left', click: goBack }, ...roles('reload'), line, ...roles('resetZoom', 'zoomIn', 'zoomOut')]
        },
        { role: 'windowMenu', label: t('menu.window'), submenu: [...roles('minimize', 'zoom'), ...(mac ? [line, ...roles('front')] : roles('close'))] },
        {
            role: 'help',
            label: t('menu.help'),
            submenu: [
                { label: t('common.documentation'), click: () => openInBrowser(t('common.documentationUrl')) },
                { label: t('gui.showLog'), click: showLog }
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
        // The first language of the system; the language chosen in Studio is read when its data is open, and changes the menu
        setPcLanguage(app.getPreferredSystemLanguages()[0] || app.getLocale());
        setOnChange(setMenu);
        setMenu();
        begin(open);
    });
}
