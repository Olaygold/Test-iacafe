const { chromium } = require('playwright'),
  fs = require('node:fs'),
  assert = require('node:assert/strict'),
  fixture = require('./fixtures.cjs');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 600 }, serviceWorkers: 'block' });
    const errors = [];
    let mode = 'pending',
      posts = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(18000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (s) => {
            window.copied = s;
          },
        },
      });
    });
    await page.route('**/*', async (r) => {
      const u = new URL(r.request().url()),
        path = u.pathname;
      let file = path.startsWith('/admin/') ? path.slice(1) : 'public' + path;
      if (r.request().isNavigationRequest()) file += '.html';
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return r.fulfill({ path: file });
      if (r.request().method() === 'POST') {
        const data = r.request().postDataJSON();
        if (path === '/api/epins/unlock')
          return r.fulfill({
            json:
              data.pin === '1234'
                ? {
                    success: true,
                    cards: [
                      { pin: '001DEMO', serial: '11' },
                      { pin: '002DEMO', serial: '12' },
                    ],
                  }
                : { success: false, msg: 'Incorrect wallet PIN' },
          });
        posts.push({ path, price: data.quoted_price });
        await new Promise((ok) => setTimeout(ok, 200));
        return r.fulfill(
          mode === 'pending'
            ? { status: 202, json: { success: true, status: 'pending' } }
            : mode === 'failure'
              ? { status: 400, json: { success: false, msg: 'Incorrect wallet PIN' } }
              : {
                  json: {
                    success: true,
                    request_id: 'DEMO',
                    status: path === '/api/247/purchase' ? 'SUCCESS' : 'success',
                    trx: { request_id: 'DEMO', status: 'success' },
                  },
                },
        );
      }
      return r.fulfill({ json: fixture[path] || { success: true, data: [], transactions: [] } });
    });
    const go = (x) => page.goto('https://local.test/' + x),
      click = (x) => page.locator(x).first().click(),
      wait = (x) => page.locator(x).first().waitFor(),
      dialog = 'dialog.a-dialog[open]',
      pay = dialog + ' .a-actions button:last-child';
    for (const type of ['data2', 'data3', 'data4', 'datack'])
      for (mode of ['pending', 'failure', 'success']) {
        await go(type);
        if (type === 'data2') {
          await click('[for=net_mtn]');
          await click('#typeChips .chip');
        }
        await click(
          type === 'data3' ? '.plan-buy-btn' : type === 'data4' ? '[data-act=buy]' : '[data-action=buy]',
        );
        await page.fill(type === 'datack' ? '#buyPhoneCK' : '#buyPhone', '08000000000');
        await click('#proceedPinBtn');
        await wait('.modal-card .a-summary');
        assert.match(await page.locator('.modal-card .a-summary').innerText(), /08000000000/);
        await page.fill(type === 'datack' ? '#pinInput' : '#buyPin', '1234');
        posts = [];
        await click('#confirmBuyBtn');
        const custom = type === 'data3' && mode === 'success';
        await wait(custom ? '#successModal' : dialog);
        assert.equal(posts.length, 1);
        assert.equal(posts[0].price, 350);
        if (!custom)
          assert.match(
            await page.locator(dialog).innerText(),
            mode === 'pending'
              ? /not been confirmed/
              : mode === 'failure'
                ? /not completed/
                : /Purchase confirmed/,
          );
        console.log(type, mode, 'recipient, quote and single submit passed');
      }
    for (const type of ['exam', 'epins'])
      for (mode of ['pending', 'failure', 'success']) {
        await go(type);
        if (type === 'exam') await click('#productList .pin-choice');
        await page.fill('#quantity', '2');
        await click('#review');
        await wait(dialog);
        await page.fill(dialog + ' input', '1234');
        posts = [];
        await page.locator(pay).evaluate((b) => {
          b.click();
          b.click();
        });
        await page.keyboard.press('Escape');
        await page
          .getByRole('heading', {
            name:
              mode === 'pending'
                ? 'Check order status'
                : mode === 'failure'
                  ? 'Purchase not completed'
                  : 'Purchase confirmed',
          })
          .waitFor();
        assert.equal(posts.length, 1);
        console.log(type, mode, 'passed');
      }
    await go('exam#library');
    await click('#orders button');
    await page.fill(dialog + ' input', '0000');
    await click(pay);
    await page.getByText('Incorrect wallet PIN').waitFor();
    await page.fill(dialog + ' input', '1234');
    await click(pay);
    await wait('.pin-slip');
    assert.equal(await page.locator('.pin-slip').count(), 2);
    await click('.pin-slip button');
    assert.equal(await page.evaluate(() => window.copied), '001DEMO');
    await page.getByText('Copy all PINs & serials').click();
    assert.match(await page.evaluate(() => window.copied), /002DEMO/);
    await page.keyboard.press('Escape');
    await page.locator('.pin-slip').first().waitFor({ state: 'detached' });
    assert(
      !(await page.evaluate(() =>
        [location.href, document.body.innerText, JSON.stringify(sessionStorage), JSON.stringify(localStorage)]
          .join('')
          .includes('001DEMO'),
      )),
    );
    console.log('PIN reveal, copy and close passed');
    await go('profile');
    await click('[data-key=developer]');
    await wait('#profileTabs [aria-pressed=true]');
    await click('.baytop .bayavatar');
    await wait(dialog);
    await page.keyboard.press('Escape');
    await go('admin/vouchers');
    await click('#workOpen');
    await page.fill('#workFind', 'PIN deliveries');
    await wait('#workNav a[href="/admin/vouchers"]');
    await page.keyboard.press('Escape');
    await click('#syncCatalogue');
    await wait(dialog);
    await page.keyboard.press('Escape');
    console.log('Account and admin navigation, cancel sync passed');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message.slice(0, 450));
  process.exitCode = 1;
});
