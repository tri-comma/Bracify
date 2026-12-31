const fs = require('fs');
const path = require('path');
const i18n = require('./studio-i18n/index.cjs');

// The official templates of "New project" (#111, docs/ja/studio.md): sites of plain HTML and data, only read here.
// - <dir>/<id>/template.json: { title, description }, each { ja, en }
// - <dir>/<id>/<language>.json: the texts of the site, { key: text }
// - <dir>/<id>/site/: the files of the new project, with {t.key} where a text goes in the pages and in _sys/data/*.json

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escape = (text) => text.replace(/[&<>"]/g, c => ESCAPES[c]);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

class StudioTemplates {
    // dir: the folder of the templates; null: there are none
    constructor(dir, logger) {
        this.dir = dir;
        this.logger = logger;
    }

    texts(id) {
        return readJson(path.join(this.dir, id, `${i18n.current()}.json`));
    }

    // The templates that can be used, in the order of their ids: [{ id, title, description }] in the current language
    list() {
        let names = [];
        try { if (this.dir) names = fs.readdirSync(this.dir); } catch (e) { this.logger(`[Studio] The templates could not be read: ${e.message}`); }
        return names.filter(name => /^[a-z0-9-]+$/.test(name)).sort().flatMap((id) => {
            try {
                const { title, description } = readJson(path.join(this.dir, id, 'template.json')), language = i18n.current();
                if (!title[language] || !description[language] || !this.texts(id)) throw new Error(`no texts for "${language}"`);
                return [{ id, title: title[language], description: description[language] }];
            } catch (e) {
                this.logger(`[Studio] The template "${id}" is left out: ${e.message}`);
                return [];
            }
        });
    }

    // Everything a project made from the template starts with: [{ rel, content }]. id: one of list(). Throws when a file or
    // a text is missing, before anything is written.
    files(id) {
        const texts = this.texts(id);
        // Once, and as it is: a {t.key} or a $& in a text is not expanded
        const fill = (source, value) => source.replace(/\{t\.([\w.-]+)\}/g, (m, key) => {
            if (!Object.prototype.hasOwnProperty.call(texts, key)) throw new Error(`The template "${id}" has no text "${key}"`);
            return value(texts[key]);
        });
        const fillData = (value) => {
            if (typeof value === 'string') return fill(value, text => text);
            if (Array.isArray(value)) return value.map(fillData);
            if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillData(v)]));
            return value;
        };
        const site = path.join(this.dir, id, 'site');
        const read = (folder) => fs.readdirSync(path.join(site, folder), { withFileTypes: true }).flatMap((entry) => {
            const rel = folder + entry.name;
            if (entry.isDirectory()) return read(`${rel}/`);
            if (!entry.isFile()) throw new Error(`The template "${id}" has something that is not a file: ${rel}`);
            const content = fs.readFileSync(path.join(site, rel));
            if (rel.endsWith('.html')) return [{ rel, content: fill(content.toString('utf8'), escape) }];
            if (/^_sys\/data\/[^/]+\.json$/.test(rel)) return [{ rel, content: `${JSON.stringify(fillData(JSON.parse(content.toString('utf8'))), null, 2)}\n` }];
            return [{ rel, content }];
        });
        return read('');
    }
}

module.exports = StudioTemplates;
