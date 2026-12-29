const fs = require('node:fs'),
  assert = require('node:assert/strict'),
  { chromium } = require('playwright'),
  map = require('./templates.json'),
  fixtures = require('./fixtures.cjs');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
  try {
    const p = await b.newPage({ viewport: { width: 320, height: 680 }, serviceWorkers: 'block' });
    p.setDefaultTimeout(4000);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    let state = 0;
    await p.addInitScript(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (s) => (window.copied = s) },
      }),
    );
    await p.route('**/*', (r) => {
      let path = new URL(r.request().url()).pathname;
      let file = r.request().isNavigationRequest()
        ? Object.keys(map).find((k) => map[k].replace(':token', 'fixture') === path)
        : 'public' + path;
      if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return r.fulfill({ path: file });
      if (path === '/api/maintenance/status')
        return r.fulfill({
          json: [
            { success: true, maintenance: { message: 'Test hold' } },
            { success: false },
            { success: true, maintenance: null },
          ][state],
        });
      return r.fulfill({ json: fixtures[path] || { success: true, data: [] } });
    });
    for (const [file, route] of Object.entries(map)) {
      if (
        !file.startsWith('public/') ||
        file.includes('components/') ||
        !(
          route.startsWith('/docs/') ||
          [
            '/',
            '/404.html',
            '/about',
            '/terms',
            '/developer',
            '/receipt',
            '/josseyfey-data',
            '/maintenance',
            '/more',
            '/login',
            '/register',
            '/forgot',
            '/reset/:token',
          ].includes(route)
        )
      )
        continue;
      try {
        await p.goto('https://local.test' + route.replace(':token', 'fixture') + '?error=Sample');
        let n = 0;
        if (await p.locator('#sidebarContainer').count()) {
          await p.click('body>.ia-bar .ia-open');
          await p.waitForSelector('.ia-sheet[open]');
          assert.equal(await p.locator('#sidebar .nav-link.active').getAttribute('href'), route);
          await p.keyboard.press('Escape');
          await p.waitForSelector('.ia-sheet', { state: 'detached' });
          await p.waitForSelector('#footerContainer a', { state: 'attached' });
          for (const tab of await p.locator('.tab[data-tab]').all()) {
            await tab.click();
            assert(await p.locator('#' + (await tab.getAttribute('data-tab'))).isVisible());
          }
          for (const copy of await p.locator('.code-copy').all()) {
            await copy.evaluate((el) => el.closest('.code-block').querySelector('pre'));
            await p.evaluate(() => (window.copied = null));
            await copy.evaluate((el) => el.click());
            assert(await p.evaluate(() => !!window.copied));
            n++;
          }
        }
        for (const e of await p.locator('details:visible > summary').all()) {
          await e.click();
          assert(await e.evaluate((el) => el.parentNode.open));
          await e.click();
          assert(!(await e.evaluate((el) => el.parentNode.open)));
        }
        if (await p.locator('#accountForm').count()) {
          assert.equal(await p.innerText('#feedback'), 'Sample');
          assert(!(await p.evaluate(() => document.getElementById('accountForm').checkValidity())));
          if (await p.locator('#reveal').count()) {
            for (const type of ['text', 'password']) {
              await p.click('#reveal');
              assert.equal(await p.locator('input[name=password]').getAttribute('type'), type);
            }
          }
        }
        if (route === '/maintenance') {
          await p.getByText('Test hold').waitFor();
          state++;
          await p.click('#recheck');
          await p.getByText(/couldn’t check/).waitFor();
          state++;
          await p.click('#recheck');
          await p.waitForSelector('#currentInfo a');
        }
        if (route === '/more') {
          await p.fill('#featureSearch', 'xyznotmatched');
          await p.waitForSelector('#noServices');
          await p.fill('#featureSearch', 'airtime');
          await p.waitForSelector('main a[href="/airtime"]');
        }
        const missing = await p.evaluate(() =>
          [...document.links]
            .filter(
              (a) => a.hash && a.pathname === location.pathname && !document.getElementById(a.hash.slice(1)),
            )
            .map((a) => a.hash),
        );
        assert.deepEqual(missing, []);
        assert.deepEqual(errors.splice(0), []);
        console.log('PASS', route, n);
      } catch (e) {
        console.log('FAIL', route, e.message.slice(0, 140));
        process.exitCode = 1;
        errors.length = 0;
      }
    }
  } finally {
    await b.close();
  }
})();
