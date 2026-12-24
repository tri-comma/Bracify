// A <meta name="bracify-access" content="admin"> in a composed document (name and content case-insensitive, any attribute order).
// Shared by the server (page protection, #106) and the static build, which never writes such a page out (#147).
const META_TAG_RE = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const attrOf = (tag, name) => {
    const m = tag.match(new RegExp('[\\s/]' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'i'));
    return m ? String(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3])).trim().toLowerCase() : null;
};
function hasAccessMeta(html) {
    if (typeof html !== 'string') return false;
    for (const tag of html.match(META_TAG_RE) || []) {
        if (attrOf(tag, 'name') === 'bracify-access' && attrOf(tag, 'content') === 'admin') return true;
    }
    return false;
}

module.exports = { hasAccessMeta };
