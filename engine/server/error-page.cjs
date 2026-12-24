// What 404.html and 500.html need on top of a normal page (docs/ja/project-structure.md "エラーページ", #127): shared by the
// server and the static build.
const { JSDOM } = require('jsdom');

const ERROR_PAGES = ['404.html', '500.html'];

// Error pages stay out of search results, unless the page has a robots meta of its own
function addNoindex(document) {
    if (Array.from(document.querySelectorAll('meta[name]')).some(m => m.getAttribute('name').trim().toLowerCase() === 'robots')) return;
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'robots');
    meta.setAttribute('content', 'noindex');
    document.head.appendChild(meta);
}

// 500.html is rendered without any data: its sources are taken out, so the browser does not read them either
function removeSources(document) {
    for (const el of Array.from(document.querySelectorAll('[data-t-source]'))) el.remove();
}

// Every source of 500.html (composed: with its layouts and parts) as an empty list, known before the page is rendered from top
// to bottom: {site.name} is empty also above its source
function emptySources(composed) {
    const { document } = new JSDOM(composed).window;
    return Object.fromEntries(Array.from(document.querySelectorAll('[data-t-source]'), el => [el.getAttribute('data-t-source'), []]));
}

// A data-t-redirect / data-t-confirm value as a path from the top of the site. Empty, root-relative, "#..." / "?..." and
// absolute values stay; the server checks the target when the form is sent (safeRedirectTarget).
function fromTop(value) {
    const v = value.trim();
    if (!v || /^[\/\\#?]/.test(v) || /^[a-z][a-z0-9+.-]*:/i.test(v)) return value;
    return '/' + v.replace(/^(?:\.{0,2}\/)+/, '');
}

// The page is shown at the URL that was opened (`url`: its path + query), but its links are written from the top of the
// project. In a subfolder a <base> makes them work; "#..." links and the targets of forms, which a <base> breaks or does not
// reach, are rewritten. Nothing is done at the top of the site, or when the page has a <base href> of its own.
function addBase(document, url) {
    const [pathname] = url.split('?');
    if (pathname.lastIndexOf('/') <= 0 || document.querySelector('base[href]')) return;
    const base = document.createElement('base');
    base.setAttribute('href', '/');
    base.setAttribute('data-t-base', '');
    document.head.insertBefore(base, document.head.firstChild);

    // The opened URL, always one of this site. What the client engine would read as a placeholder is encoded.
    const here = url.replace(/^[\/\\\s\x00-\x1f]+/, '/').replace(/[{}\\]/g, encodeURIComponent);
    const origin = 'http://bracify-internal.local';
    let sameSite = false;
    try { sameSite = new URL(here, origin).origin === origin; } catch (e) { /* not a URL */ }
    if (sameSite) {
        for (const a of document.querySelectorAll('a[href^="#"]')) a.setAttribute('href', here + a.getAttribute('href'));
    }

    for (const name of ['data-t-redirect', 'data-t-confirm']) {
        for (const form of document.querySelectorAll(`form[${name}]`)) form.setAttribute(name, fromTop(form.getAttribute(name)));
        for (const input of document.querySelectorAll(`input[name="${name}"]`)) {
            if (input.hasAttribute('value')) input.setAttribute('value', fromTop(input.getAttribute('value')));
        }
    }
}

// The same for the exported 404.html. The build does not know whether the site is at the top of a domain or in a subfolder,
// so the browser looks for the folder of bracify.js (always at the top of the output), from the opened URL upwards.
// Every URL stays on this site's own origin.
function findTop() {
    if (location.protocol === 'file:' || document.querySelector('base[href]')) return;
    var origin = location.origin, path = location.pathname.replace(/^[\/\\]+/, '/');
    var folder = path.replace(/[^\/]*$/, ''), top = folder;
    for (;;) {
        var found = false;
        try {
            var r = new XMLHttpRequest();
            r.open('HEAD', origin + top + 'bracify.js', false);
            r.send();
            found = r.status === 200 && /javascript/i.test(r.getResponseHeader('Content-Type') || '') && new URL(r.responseURL).origin === origin;
        } catch (e) { }
        if (found) break;
        if (top === '/') return;
        top = top.replace(/[^\/]*\/$/, '');
    }
    if (top === folder && path === location.pathname) return;
    var base = document.createElement('base');
    base.href = origin + top;
    base.setAttribute('data-t-base', '');
    document.head.insertBefore(base, document.head.firstChild);
    var here = (origin + path + location.search).replace(/[{}\\]/g, encodeURIComponent);
    document.addEventListener('DOMContentLoaded', function () {
        document.querySelectorAll('a[href^="#"]').forEach(function (a) { a.setAttribute('href', here + a.getAttribute('href')); });
    });
}

function addBaseScript(document) {
    if (document.querySelector('base[href]')) return;
    const script = document.createElement('script');
    script.textContent = `(${findTop})();`;
    // Before anything that loads a file, but after the charset, which browsers look for only at the start of the file
    const charset = document.querySelector('meta[charset], meta[http-equiv="content-type" i]');
    document.head.prepend(...(charset ? [charset, script] : [script]));
}

module.exports = { ERROR_PAGES, addNoindex, removeSources, emptySources, addBase, addBaseScript };
