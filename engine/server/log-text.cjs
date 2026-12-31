// A value from outside (a visitor, a file name) as part of one line of the log: control characters, which could start a line of
// their own, are written as an escape.
const logText = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// A URL of Studio's Data and Members screens and of its import, export and backups (#131, #112) for the log: what is searched for and the mark of a
// waiting file stay out, only the names of the query are kept. Other URLs are logged as they are.
const QUERY_NAMES = new Set(['project', 'entity', 'id', 'q', 'sort', 'order', 'page', 'import', 'backup', 'done', 'error', 'scaffolded', 'inbox', 'notice', 'problem', 'do']);
const logUrl = (url) => {
    const [address, ...query] = String(url).split('?');
    let plain = address;
    try { plain = decodeURIComponent(address); } catch (e) { /* as it is */ }
    if (!query.length || !/^[\\/.]*(?:data[\\/]|members\.html|_sys[\\/.]+studio[\\/.]+(?:transfer|backups|browse|import|restore|members))/i.test(plain)) return String(url);
    const names = query.join('?').split('&').map(part => part.split('=')[0]).map(n => (QUERY_NAMES.has(n) ? n : '...'));
    return `${address}?${names.join('&')}`;
};

// A URL of a site for the log (#112): the values of the password fields, and what is searched for on /_sys/members, are written as ***.
// A next=... is a URL too. The query is left out when one of its names cannot be read.
const HIDDEN = new Set(['password', 'current_password', 'password_confirm']);
const decode = (text) => decodeURIComponent(text.replace(/\+/g, ' '));
const maskUrl = (url) => {
    const [address, ...rest] = String(url).split('?');
    if (!rest.length) return address;
    try {
        const isMembers = /^[\\/.]*_sys[\\/.]+members/i.test(decode(address));
        return `${address}?${rest.join('?').split('&').map(part => {
            const at = part.indexOf('=');
            if (at < 0) return part;
            const name = decode(part.slice(0, at)).trim().toLowerCase().split('[')[0];
            if (HIDDEN.has(name) || (isMembers && name === 'q')) return part.slice(0, at) + '=***';
            if (name !== 'next') return part;
            const next = decode(part.slice(at + 1)), masked = maskUrl(next);
            return masked === next ? part : `${part.slice(0, at)}=${encodeURIComponent(masked)}`;
        }).join('&')}`;
    } catch (e) { return `${address}?***`; }
};

module.exports = { logText, logUrl, maskUrl };
