// A <meta name="bracify-access" content="admin"> or content="user" in a composed document (name and content case-insensitive, any
// attribute order). Shared by the server (page protection, #106, #112) and the static build, which never writes such a page out (#147).
const META_TAG_RE = /<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const attrOf = (tag, name) => {
    const m = tag.match(new RegExp('[\\s/]' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'i'));
    return m ? String(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3])).trim().toLowerCase() : null;
};
const LEVELS = ['', 'user', 'admin']; // who can see a page: everyone, members and the administrator, the administrator
const strongest = (levels) => LEVELS[Math.max(0, ...levels.map(l => LEVELS.indexOf(l)))];

// The level a content means: "user, admin" is admin, and a value with neither word is ''
const levelOf = (content) => strongest(String(content || '').toLowerCase().split(/[\s,]+/));
const contentsOf = (html) => (typeof html === 'string' ? html.match(META_TAG_RE) || [] : [])
    .filter(tag => attrOf(tag, 'name') === 'bracify-access').map(tag => attrOf(tag, 'content') || '');

// The level of a page: that of its strongest <meta>
const accessLevel = (html) => strongest(contentsOf(html).map(levelOf));
// The values in it that protect nothing
const unknownAccess = (html) => contentsOf(html).filter(content => !levelOf(content));

module.exports = { accessLevel, levelOf, strongest, unknownAccess };
