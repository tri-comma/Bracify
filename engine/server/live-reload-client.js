// Updates the page when a file of the project changes (#132). Part of the development preview only: published sites never
// contain it. The server side is live-reload.cjs.
(function () {
    'use strict';
    if (window.__bracifyLive) return;

    var KEY = 'bracify_live';
    var DELAYS = [1, 2, 4, 8, 15]; // seconds between attempts to connect
    var LEAVE_MS = 10000;
    var TEXT = {
        ja: ['ファイルが変更されました。', '更新する', '更新すると、入力した内容は消えます。', '閉じる'],
        en: ['Files have changed.', 'Update', 'Updating clears what you have typed.', 'Close']
    };

    // --- What the visitor would lose ---

    // Only elements the visitor used are looked at: values set by scripts must not stop the updates
    var touched = new Set();
    function touch(e) { touched.add((e.composedPath && e.composedPath()[0]) || e.target); }
    window.addEventListener('input', touch, true);
    window.addEventListener('change', touch, true);

    function selectChanged(select) {
        var options = Array.from(select.options);
        if (select.multiple) return options.some(function (o) { return o.selected !== o.defaultSelected; });
        var initial = options.filter(function (o) { return o.defaultSelected; }).pop();
        if (!initial && select.size <= 1) {
            initial = options.find(function (o) { return !o.disabled && !(o.parentNode.localName === 'optgroup' && o.parentNode.disabled); });
        }
        return (options[select.selectedIndex] || null) !== (initial || null);
    }

    function isChanged(el) {
        if (!el.isConnected) return false;
        if (el.localName === 'textarea') return el.value !== el.defaultValue;
        if (el.localName === 'select') return selectChanged(el);
        if (el.localName === 'input') {
            if (el.type === 'file') return el.files.length > 0;
            // One without a name only opens a menu or the like
            if (el.type === 'checkbox' || el.type === 'radio') return !!el.name && el.checked !== el.defaultChecked;
            return el.value !== el.defaultValue;
        }
        return !!el.isContentEditable;
    }

    // The windows of the frames of this site
    function frames() {
        return Array.from(document.querySelectorAll('iframe, frame')).filter(function (f) {
            try { return !!f.contentDocument; } catch (e) { return false; }
        }).map(function (f) { return f.contentWindow; });
    }

    function tag() { return document.querySelector('script[data-bracify-live]'); }

    function held() {
        var own = tag();
        if (own && own.hasAttribute('data-bracify-keep')) return true;
        touched.forEach(function (el) { if (!el.isConnected) touched.delete(el); });
        return Array.from(touched).some(isChanged) || frames().some(function (w) {
            try { return !!w.__bracifyLive && w.__bracifyLive.held(); } catch (e) { return false; }
        });
    }

    Object.defineProperty(window, '__bracifyLive', { value: { held: held } });
    if (window.top !== window) return; // the page around the frame does the rest

    // --- Comparing the versions: "<random per start>.<page number>.<CSS number>" ---

    var server = null; // the server's version, null while not connected
    var styled = null; // the version whose style sheets were swapped in last
    var leaving = 0; // timer: the page is about to be left

    var PAGE = 1, CSS = 2;
    function isOlder(version, part) {
        var a = version.split('.'), b = server.split('.');
        return a[0] !== b[0] || Number(a[part]) < Number(b[part]);
    }

    function check() {
        var own = tag();
        if (!own || !server) return;
        var shown = own.getAttribute('data-bracify-live');
        var css = isOlder(shown, CSS) && (!styled || isOlder(styled, CSS));
        var swappable = css && !hasImport() && !frames().length;
        if (isOlder(shown, PAGE) || (css && !swappable)) {
            if (leaving) return; // looked at again if the page stays
            var loses = held();
            if (!loses && firstTime()) return location.reload();
            showBar(loses);
        } else {
            hideBar();
        }
        if (swappable) swapStyles();
    }

    // False when this page was already reloaded for this version: something (a service worker) keeps answering with the old page
    function firstTime() {
        var id = server + ' ' + location.href.split('#')[0];
        try {
            if (sessionStorage.getItem(KEY) === id) return false;
            sessionStorage.setItem(KEY, id);
            return sessionStorage.getItem(KEY) === id;
        } catch (e) { return false; }
    }

    // Reloading while a form is being sent would show the form again although it was saved. Downloads and mailto: links
    // look the same and stay on the page, so this ends by itself.
    function stopLeaving() { clearTimeout(leaving); leaving = 0; }
    window.addEventListener('beforeunload', function () {
        stopLeaving();
        leaving = setTimeout(function () { leaving = 0; check(); }, LEAVE_MS);
    });

    // --- Style sheets ---

    function isOwn(url, base) {
        try { return new URL(url, base).origin === location.origin; } catch (e) { return false; }
    }

    // A style sheet of this site read with @import: swapping the outer one does not surely read it again
    function hasImport() {
        return Array.from(document.styleSheets).some(function (sheet) {
            try {
                return Array.from(sheet.cssRules).some(function (rule) {
                    return rule.type === 3 && isOwn(rule.href, sheet.href || document.baseURI);
                });
            } catch (e) { return false; } // of another site
        });
    }

    var copies = [];
    function swapStyles() {
        if (server) styled = server;
        copies.forEach(function (copy) { copy.remove(); });
        copies = [];
        document.querySelectorAll('link[rel~="stylesheet"][href]').forEach(function (link) {
            if (link.disabled || !isOwn(link.href)) return;
            var url = new URL(link.href), copy = link.cloneNode();
            url.searchParams.set('_bracify', styled.split('.')[CSS]);
            copy.setAttribute('href', url.href);
            var done = function (old) {
                copies = copies.filter(function (c) { return c !== copy; });
                old.remove();
            };
            copy.addEventListener('load', function () { done(link); });
            copy.addEventListener('error', function () { done(copy); });
            copies.push(copy);
            link.after(copy);
        });
    }

    // SPA navigation replaces the tag in <head> by the new page's (its script does not run again) and puts back the
    // style sheets as they are written
    var lastTag = tag();
    new MutationObserver(function () {
        if (tag() === lastTag) return;
        lastTag = tag();
        hideBar();
        if (styled) swapStyles();
        check();
    }).observe(document.head, { childList: true });

    // --- The message ---

    var bar = null, barKind = '', dismissed = null;

    function hideBar() {
        if (bar) bar.remove();
        bar = null;
    }

    // Styled by properties only, in a shadow tree outside <body>: works under a CSP and leaves the page's own content alone
    function element(name, styles, text) {
        var el = document.createElement(name);
        Object.keys(styles).forEach(function (key) { el.style.setProperty(key, styles[key], 'important'); });
        if (text) el.textContent = text;
        return el;
    }

    function showBar(loses) {
        if (dismissed === server) return;
        var lang = /^ja/i.test((document.documentElement.getAttribute('lang') || '').trim()) ? 'ja' : 'en';
        var kind = lang + loses;
        if (bar && bar.isConnected && barKind === kind) return;
        hideBar();
        barKind = kind;
        bar = element('div', { all: 'initial', display: 'block', position: 'fixed', right: '16px', bottom: '16px', 'max-width': 'calc(100vw - 32px)', 'z-index': '2147483647' });
        var root = bar.attachShadow({ mode: 'closed' });
        var box = element('div', {
            display: 'flex', 'flex-wrap': 'wrap', 'align-items': 'center', gap: '8px 12px', padding: '10px 12px', 'border-radius': '8px',
            background: '#1f2937', color: '#fff', font: '14px/1.5 system-ui, sans-serif', 'box-shadow': '0 4px 16px rgba(0, 0, 0, .3)'
        });
        box.setAttribute('role', 'status');
        root.appendChild(box);
        document.documentElement.appendChild(bar);

        var button = { font: 'inherit', cursor: 'pointer', border: '0', 'border-radius': '6px', padding: '4px 12px' };
        var update = element('button', Object.assign({ background: '#fff', color: '#1f2937' }, button), TEXT[lang][1]);
        update.addEventListener('click', function () { location.reload(); });
        var close = element('button', Object.assign({ background: 'transparent', color: '#fff' }, button), '\u00d7');
        close.setAttribute('aria-label', TEXT[lang][3]);
        close.addEventListener('click', function () { dismissed = server; hideBar(); });
        update.type = close.type = 'button';
        box.appendChild(element('span', {}, TEXT[lang][0]));
        if (loses) box.appendChild(element('span', {}, TEXT[lang][2]));
        box.appendChild(update);
        box.appendChild(close);
    }

    // --- The connection: only while the page is visible, a browser has few per site ---

    var source = null, retry = 0, tries = 0;

    function disconnect() {
        clearTimeout(retry);
        if (source) source.close();
        source = null;
        server = null; // a page is never reloaded from a server that may be gone
    }

    function connect() {
        disconnect();
        if (document.visibilityState !== 'visible') return;
        source = new EventSource(location.origin + '/_sys/dev/events');
        source.onmessage = function (e) {
            tries = 0;
            server = e.data;
            check();
        };
        source.onerror = function () {
            // Refused (busy, not ready, a CSP) rather than not reachable: after a while, ask less often
            var refused = source.readyState === 2;
            disconnect();
            retry = setTimeout(connect, (tries < DELAYS.length ? DELAYS[tries] : refused ? 60 : 15) * 1000);
            tries++;
        };
    }

    function wake() { tries = 0; connect(); }
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pagehide', disconnect);
    window.addEventListener('pageshow', function (e) {
        stopLeaving();
        if (e.persisted) wake();
    });
    connect();
})();
