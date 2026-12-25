// A value from outside (a visitor, a file name) as part of one line of the log: control characters, which could start a line of
// their own, are written as an escape.
const logText = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// A URL of Studio's Data screens and of its import, export and backups (#131) for the log: what is searched for and the mark of a
// waiting file stay out, only the names of the query are kept. Other URLs are logged as they are.
const QUERY_NAMES = new Set(['project', 'entity', 'id', 'q', 'sort', 'order', 'page', 'import', 'backup', 'done', 'error', 'scaffolded', 'inbox']);
const logUrl = (url) => {
    const [address, ...query] = String(url).split('?');
    let plain = address;
    try { plain = decodeURIComponent(address); } catch (e) { /* as it is */ }
    if (!query.length || !/^[\\/.]*(?:data[\\/]|_sys[\\/.]+studio[\\/.]+(?:transfer|backups|browse|import|restore))/i.test(plain)) return String(url);
    const names = query.join('?').split('&').map(part => part.split('=')[0]).map(n => (QUERY_NAMES.has(n) ? n : '...'));
    return `${address}?${names.join('&')}`;
};

module.exports = { logText, logUrl };
