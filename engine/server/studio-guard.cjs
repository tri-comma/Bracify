// The first check of every request to the Studio server (Issue #129): Studio's screens open on this computer only, and
// its operations are accepted from its own screens only. Registered before the body parsers.

const HEADERS = {
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin'
};
const NAMES = ['127.0.0.1', 'localhost'];

module.exports = (server) => (req, res, next) => {
    res.set(HEADERS);
    const refuse = (why) => {
        server.logger(`[Security] Refused a request to Studio: ${why}`);
        res.status(403).send('Forbidden');
    };
    const host = String(req.headers.host || '').toLowerCase();
    // A browser leaves the port out when it is 80
    const allowed = NAMES.some(n => host === `${n}:${server.port}` || (Number(server.port) === 80 && host === n));
    if (!allowed) return refuse('Host');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        const { origin } = req.headers;
        if (origin !== undefined && origin !== `http://${host}`) return refuse('Origin');
        // Not sent by programs other than browsers; those already run with the user's own rights
        const site = req.headers['sec-fetch-site'];
        if (site !== undefined && site !== 'same-origin') return refuse('Sec-Fetch-Site');
    }
    next();
};
