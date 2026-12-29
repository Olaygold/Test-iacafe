// Verify the reusable pieces as templates, not independent pages.
const fs = require('node:fs'),
  assert = require('node:assert/strict'),
  { chromium } = require('playwright'),
  map = require('./templates.json');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
  try {
    const p = await b.newPage({ viewport: { width: 375, height: 720 } });
    p.setDefaultTimeout(3000);
    await p.route('**/*', (r) => {
      const path = new URL(r.request().url()).pathname;
      const file = path.startsWith('/admin/') ? path.slice(1) : 'public' + path;
      return fs.existsSync(file) && fs.statSync(file).isFile()
        ? r.fulfill({ path: file })
        : r.fulfill({ body: '', contentType: 'text/html' });
    });
    await p.goto('https://local.test/fixture');
    for (const file of Object.keys(map).filter((f) => /components\/|partials\//.test(f))) {
      const html = fs.readFileSync(file, 'utf8');
      const name = file.split('/').at(-1).split('.')[0];
      await p.setContent(
        `<html class="atlas ${file.startsWith('admin/') ? 'workspace staff' : file.includes('/docs/') ? 'ui-docs' : 'bay bs ui-kit'}"><head><link rel="stylesheet" href="/style.css"></head><body>${html}</body></html>`,
      );
      const links = await p.evaluate(() =>
        [...document.links].filter((a) => a.origin === location.origin).map((a) => a.pathname),
      );
      for (const path of links) assert([...Object.values(map), '/admin/logout', '/logout'].includes(path));
      if (name === 'processing') {
        await p.evaluate(() => document.querySelector('#processingModal').classList.add('open'));
        await p.locator('#processingTitle').waitFor();
        assert.match(await p.innerText('#processingNote'), /confirmation/);
      }
      if (name === 'fab') assert.deepEqual(links, ['/support']);
      if (name === 'header')
        assert.equal(await p.locator('a').last().getAttribute('href'), '/dashboard#notifications');
      if (name === 'footer') assert.match(await p.locator('a').getAttribute('href'), /^mailto:/);
      if (['navbar', 'offcanvas'].includes(name)) {
        assert.deepEqual(await p.locator('.dock a').evaluateAll((els) => els.map((e) => e.pathname)), [
          '/dashboard',
          '/transactions',
          '/more',
          '/support',
          '/profile',
        ]);
        if (name === 'offcanvas') {
          await p.evaluate(() => document.querySelector('#baydrawer').showModal());
          await p.keyboard.press('Escape');
          await p.locator('#baydrawer').waitFor({ state: 'hidden' });
        }
      }
      if (name === 'sidebar') assert(links.includes('/docs/epins'));
      if (name === 'menu') assert(links.includes('/admin/vouchers') && links.includes('/admin/logout'));
      console.log('PASS', file);
    }
  } finally {
    await b.close();
  }
})();
