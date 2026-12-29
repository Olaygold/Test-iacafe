// Keep the site on one stylesheet, including dynamically rendered markup.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const styles = [];
let pages = 0;
function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = `${dir}/${name}`;
    if (fs.statSync(file).isDirectory()) walk(file);
    else if (name.endsWith('.css')) styles.push(file);
    else if (/\.(html|js)$/.test(name) && !file.includes('/vendor/')) {
      const body = fs.readFileSync(file, 'utf8');
      assert(!/<style\b|\sstyle\s*=\s*["']|\.cssText\s*=|createElement\(['"]style['"]\)/i.test(body), file);
      if (name.endsWith('.html') && /<html\b/i.test(body)) {
        pages++;
        const links = body.match(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi) || [];
        assert(links.length === 1 && links[0].includes('/style.css'), file);
      }
    }
  }
}
walk('public');
walk('admin');
assert.deepEqual(styles, ['public/style.css']);
console.log(`PASS: ${pages} HTML documents, one stylesheet`);
