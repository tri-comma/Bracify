const { JSDOM } = require('jsdom');
const Bracify = require('../lib/engine.cjs');
const { Engine } = Bracify;

/**
 * Server-side wrapper to process HTML string using JSDOM.
 * @param {string} html - Raw HTML string
 * @param {Object} data - Data object
 * @param {Function} includeResolver - Async function to resolve includes
 * @returns {Promise<string>} Processed HTML string
 */
async function processHTML(html, data, includeResolver, dataFetcher, logger, options = {}) {
    const dom = new JSDOM(html);
    const document = dom.window.document;

    // notice: takes what the author should know about a relation that finds nothing (#57)
    const { beforeSerialize, notice, ...engineOptions } = options;
    const engine = new Engine({ includeResolver, dataFetcher, logger, notice });

    // Process the entire document
    await engine.processElement(document.documentElement, data, { stripAttributes: true, ...engineOptions });

    // Optimization: Remove CSR fallback scripts during SSR
    // Since we inject window.__BRACIFY_DATA__, the static scripts like _sys/data/xxx.js are not needed.
    const sources = new Set();
    document.querySelectorAll('link[data-t-source]').forEach(link => {
        const href = link.getAttribute('href');
        if (href) {
            const entity = href.split('?')[0].split('/').pop().replace('.json', '');
            sources.add(entity);
        }
    });

    document.querySelectorAll('script').forEach(script => {
        const src = script.getAttribute('src');
        if (src && src.includes('_sys/data/')) {
            const scriptEntity = src.split('?')[0].split('/').pop().replace('.js', '');
            if (sources.has(scriptEntity)) {
                script.remove();
            }
        }
    });

    // Last chance to change the finished document (the server's spam protection fields, #124)
    if (typeof beforeSerialize === 'function') beforeSerialize(document);

    return '<!DOCTYPE html>' + document.documentElement.outerHTML;
}

module.exports = { processHTML };
