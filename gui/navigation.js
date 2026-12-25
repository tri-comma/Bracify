const webUrl = (url) => {
    let u;
    try { u = new URL(url); } catch (e) { return null; }
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
};

// Where a page the window wants to go to is opened: 'stay' (a Studio screen), 'browser', or 'nowhere' (file: and so on)
const whereToOpen = (url, studioOrigin) => {
    const u = webUrl(url);
    if (!u) return 'nowhere';
    return u.origin === studioOrigin ? 'stay' : 'browser';
};

// Whether loadURL failed: moving on to another page before the first one has finished is no failure
const loadFailed = (error) => !(error && (error.code === 'ERR_ABORTED' || error.errno === -3));

module.exports = { whereToOpen, loadFailed, isWebUrl: (url) => !!webUrl(url) };
