// Loaded into the main process of the real desktop app (electron -r): replaces what would open on the desktop, records it,
// and runs the script of the test. BRACIFY_TEST_RUN: a module exporting async ({ app, window, page, sleep, say, calls, state });
// BRACIFY_TEST_OUT: the file `say` writes JSON lines to.
const fs = require('fs');
const { app, dialog, shell } = require('electron');

const say = (o) => fs.appendFileSync(process.env.BRACIFY_TEST_OUT, JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const state = { pick: null, answers: [] };
const calls = [];
const call = (o) => { calls.push(o); say(o); };
dialog.showOpenDialog = async () => ({ canceled: !state.pick, filePaths: state.pick ? [state.pick] : [] });
dialog.showMessageBox = async (...args) => {
    const o = args[args.length - 1];
    const answer = state.answers.length ? state.answers.shift() : 'Quit';
    call({ box: o.message, detail: o.detail, buttons: o.buttons, answer });
    return { response: o.buttons.indexOf(answer) };
};
shell.openExternal = async (url) => call({ external: url });
shell.showItemInFolder = (p) => call({ shown: p });
// The language of the computer, which differs between the machines that run the tests
app.getPreferredSystemLanguages = () => [process.env.BRACIFY_TEST_LANG || 'en-US'];

const run = require(process.env.BRACIFY_TEST_RUN);
if (run.before) run.before({ app, state, say });
app.once('browser-window-created', (_event, window) => {
    const js = (code) => window.webContents.executeJavaScript(code);
    // Runs code that goes to another page and waits for that page
    const go = async (code) => {
        // bracify.js changes pages in place for a link; a form loads a new one
        const moved = new Promise(r => { for (const e of ['did-navigate', 'did-navigate-in-page']) window.webContents.once(e, r); });
        js(`setTimeout(() => { ${code} }, 50); 1`).catch(() => { }); // its answer can be lost with the page
        await moved;
        do await sleep(300); while (window.webContents.isLoading());
    };
    const press = (label) => go(`[...document.querySelectorAll('button, a')].find(e => e.textContent.trim() === ${JSON.stringify(label)}).click()`);
    if (run.created) run.created({ window, say });
    window.once('show', async () => {
        try { await run.shown({ app, window, js, go, press, sleep, say, calls, state }); } catch (e) { say({ failed: e.stack }); }
    });
});
