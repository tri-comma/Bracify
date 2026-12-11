'use strict';
// Shared helpers for the spam-protection tests (#124). Not a test file.
//
// SSR puts a signed time stamp into every public form: <input type="hidden" name="data-t-ts" value="v1.<ms>.<sig>">.
// Tests that post anonymously to a public form (data-t-access="public") must send it back as `data-t-ts`.
// A token is valid for 24 hours and can be reused, so one fetch per server is enough. It is "too fast" below
// `publicMinMs` (default 2000 ms; in-process servers in tests pass publicMinMs: 0, child processes cannot, see waitForMinMs).

const TS_NAME = 'data-t-ts';
const HP_NAME = 'data-t-hp';

const attr = (tag, name) => {
    const m = tag.match(new RegExp(String.raw`\s${name}\s*=\s*("([^"]*)"|'([^']*)')`, 'i'));
    return m ? (m[2] !== undefined ? m[2] : m[3]) : null;
};

// The value of the index-th data-t-ts input of an HTML string (null when there is none)
const tsFromHtml = (html, index = 0) => {
    const tags = (String(html).match(/<input\b[^>]*>/gi) || []).filter(t => attr(t, 'name') === TS_NAME);
    return tags[index] ? attr(tags[index], 'value') : null;
};

// Fetches a page of the server and returns its data-t-ts token (throws when the page has none)
const fetchToken = async (base, pagePath, { headers = {}, index = 0 } = {}) => {
    const res = await fetch(base.replace(/\/$/, '') + '/' + String(pagePath).replace(/^\//, ''), { headers: { Connection: 'close', ...headers } });
    const html = await res.text();
    const token = tsFromHtml(html, index);
    if (!token) throw new Error(`no ${TS_NAME} input in ${pagePath} (status ${res.status})`);
    return token;
};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// For servers started as child processes (start.cjs cannot take publicMinMs): the default minimum is 2000 ms.
const MIN_WAIT_MS = 2200;
const waitForMinMs = (extra = 0) => sleep(MIN_WAIT_MS + extra);

// fetchToken, then wait until the token is old enough for a child-process server
const fetchAgedToken = async (base, pagePath, opts) => {
    const token = await fetchToken(base, pagePath, opts);
    await waitForMinMs();
    return token;
};

module.exports = { TS_NAME, HP_NAME, tsFromHtml, fetchToken, fetchAgedToken, waitForMinMs, MIN_WAIT_MS, sleep };
