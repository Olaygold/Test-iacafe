// Fully intercepted: no provider, customer or staff credentials needed.
const { chromium } = require('playwright'),
  assert = require('node:assert/strict'),
  fs = require('node:fs');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const p = await browser.newPage({
      viewport: { width: 360, height: 800 },
      colorScheme: 'dark',
      serviceWorkers: 'block',
    });
    p.setDefaultTimeout(10000);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    let payments = 0;
    await p.route('**/*', async (r) => {
      const u = new URL(r.request().url()),
        path = u.pathname;
      if (u.origin !== 'https://local.test') return r.abort();
      const f =
        (path.startsWith('/admin/') ? path.slice(1) : 'public' + path) +
        (r.request().isNavigationRequest() ? '.html' : '');
      if (fs.existsSync(f) && fs.statSync(f).isFile()) return r.fulfill({ path: f });
      if (path === '/api/admin/ops/me')
        return r.fulfill({ json: { owner: false, permissions: ['customers'], email: 'staff@example.test' } });
      if (path === '/api/admin/plan-centre/overview')
        return r.fulfill({
          json: {
            success: true,
            groups: [],
            health: [],
            networks: { 1: 'MTN' },
            recent: [],
            alerts: [],
            checkout: false,
            service: true,
          },
        });
      if (path === '/demo') {
        payments++;
        await new Promise((done) => setTimeout(done, 100));
        return r.fulfill({ body: 'not a receipt', status: 200 });
      }
      return r.fulfill({
        json: require('./fixtures.cjs')[path] || { rows: [], data: [], success: true, user: { balance: 0 } },
      });
    });
    await p.goto('https://local.test/admin/operations#health');
    await p.click('#workOpen');
    await p.waitForSelector('#workNav nav a');
    assert.deepEqual(
      await p.locator('#workNav nav a').evaluateAll((links) => links.map((a) => a.getAttribute('href'))),
      ['/admin/operations#customers', '/admin/logout'],
    );
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('#workOpen').getAttribute('aria-expanded'), 'false');
    console.log('PASS limited staff: unauthorized hash, mobile menu filtering and close');
    const theme = () => p.evaluate(() => document.documentElement.dataset.theme);
    assert.equal(await theme(), 'dark');
    await p.click('#workTheme');
    assert.equal(await theme(), 'light');
    await p.click('#workTheme');
    for (const page of ['data', 'airtime', 'transactions', 'electricity', 'dashboard', 'admin/plan-centre']) {
      await p.goto('https://local.test/' + page);
      await p.waitForTimeout(260);
      assert.equal(await theme(), 'dark');
      assert.equal(
        await p.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--ia-paper').trim(),
        ),
        '#14272a',
      );
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, page);
      if (page === 'admin/plan-centre') await p.waitForSelector('#planPage .stat');
      if (process.env.IA_QA_SHOTS)
        await p.screenshot({ path: '/tmp/dark15-' + page.replace('/', '-') + '.jpg' });
      if (page === 'data') {
        await p.click('.baymenu');
        await p.waitForSelector('#baydrawer [data-ia-theme]');
        await p.keyboard.press('Escape');
        assert.equal(await p.locator('main h1').innerText(),'Budget Data');assert.equal(await p.locator('.ia-collections').count(),0);
      }
      console.log('PASS persisted theme and 360px width', page);
    }
    const results = await p.evaluate(async () => {
      const out = await Promise.all([Atlas.checkout('/demo', {}), Atlas.checkout('/demo', {})]);
      return Promise.all(out.map(async (x) => [x.status, (await x.json()).success]));
    });
    assert.deepEqual(results, [
      [202, false],
      [202, false],
    ]);
    assert.equal(payments, 1);
    assert.deepEqual(errors, []);
    console.log('PASS concurrent submit and non-JSON reply: single POST, neither shows success');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
