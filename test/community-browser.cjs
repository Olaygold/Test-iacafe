const { chromium } = require('playwright'),
  assert = require('node:assert/strict'),
  express = require('express'),
  fixtures = require('./fixtures.cjs'),
  { PNG } = require('pngjs');
module.exports = async (app, pool) => {
  app.use(express.static('public', { redirect: false, extensions: ['html'] }));
  app.get('/api/dashboard', (_, res) => res.json(fixtures['/api/dashboard']));
  app.get('/api/*', (req, res) => res.json(fixtures[req.path] || {}));
  const server = app.listen(0, '127.0.0.1');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
  const p = await browser.newPage({ viewport: { width: 360, height: 780 }, serviceWorkers: 'block' }),
    errors = [];
  const base = 'http://127.0.0.1:' + server.address().port;
  p.on('pageerror', (e) => errors.push(e.message));
  await p.route('**/*', (r) =>
    r
      .request()
      .url()
      .startsWith(base + '/')
      ? r.continue()
      : r.abort(),
  );
  p.setDefaultTimeout(3500);
  const go = (path) => p.goto(base + path),
    click = (s) => p.click(s),
    fill = (s, t) => p.fill(s, t),
    wait = (s) => p.waitForSelector(s),
    confirm = () => p.getByRole('button', { name: 'Confirm', exact: true }).click();
  const shot = async (n) => {
    if (process.env.COMMUNITY_SHOTS)
      await p.screenshot({ path: process.env.COMMUNITY_SHOTS + '/' + n + '.jpg', fullPage: true });
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  try {
    await p.setExtraHTTPHeaders({ uid: 'host' });
    await go('/giveaways?tab=host');
    await wait('#setup');
    await shot('host');
    await fill('#pin', '1234');
    await click('#setup button');
    await confirm();
    await wait('#historyList code');
    const code = await p.textContent('#historyList code');
    await shot('mine');
    await p.setExtraHTTPHeaders({});
    await go('/giveaways?code=' + code);
    await wait('#claim');
    await fill('#mobile', '08033333333');
    await click('#claim button');
    await confirm();
    await wait('#outcome');
    await p.reload();
    await wait('#outcome');
    assert.match(await p.textContent('#outcome'), /won/);
    await shot('guest');
    console.log('PASS mobile host, wallet confirmation, public guest receipt and reload');
    const decode = async () => {
      await wait('#save');
      const data = await p.getAttribute('#save', 'href');
      const img = PNG.sync.read(Buffer.from(data.split(',')[1], 'base64'));
      return require('jsqr')(img.data, img.width, img.height).data;
    };
    await go('/qr#https%3A%2F%2Fexample.org%2F');
    assert.equal(await decode(), 'https://example.org/');
    await shot('qr');
    await click('[data-format=text]');
    await fill('#words', 'IA Café · ₦500');
    await click('#generate');
    assert.equal(await decode(), 'IA Café · ₦500');
    await p.setExtraHTTPHeaders({ uid: 'host' });
    await click('[data-format=picture]');
    await p.setInputFiles('#picture', {
      name: 'demo.png',
      mimeType: 'image/png',
      buffer: await p.screenshot(),
    });
    await click('#consent');
    await click('#generate');
    const url = await decode();
    assert(url.startsWith(base + '/api/community/photo/'));
    await p.setExtraHTTPHeaders({});
    assert.equal((await p.request.get(url)).headers()['content-type'], 'image/jpeg');
    await pool.query("update cafe_ops.qr_images set expires=now()-interval '1 second'");
    assert.equal((await p.request.get(url)).status(), 404);
    await require('../lib/gifts').tick(pool);
    assert.equal((await pool.query('select id from cafe_ops.qr_images')).rowCount, 0);
    console.log('PASS PNG decode: URL, Unicode text, uploaded picture and guest retrieval');
    await go('/pricing');
    await wait('#rates td');
    await fill('#rates input', '500');
    assert.match(await p.textContent('#rates'), /490/);
    await shot('pricing');
    await click('#tabs button:nth-child(2)');
    await wait('#rates input[type=search]');
    await fill('#rates input', '2 GB');
    await wait('#rates tbody tr');
    await shot('data');
    for (const i of [3, 4, 5]) {
      await click('#tabs button:nth-child(' + i + ')');
      await wait('#rates td');
      assert(!/undefined|NaN/.test(await p.textContent('#rates')));
    }
    console.log('PASS five pricing tabs, amount preview, plan search');
    await p.setExtraHTTPHeaders({ uid: 'host' });
    await go('/refer');
    await wait('#rfList .rf-item');
    await shot('refer');
    await go('/tickets/manage');
    await wait('button[data-eid]');
    await click('button[data-eid]');
    await wait('#typesList div');
    await shot('manage');
    await p.setExtraHTTPHeaders({ uid: 'friend' });
    await go('/tickets/event?id=1');
    await wait('#buyBtn');
    await fill('#ticketPin', '1234');
    await click('#buyBtn');
    await confirm();
    await wait('#buyMsg a');
    console.log('PASS real referral list, organiser inventory and buyer issuance');
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error(
      'FAILED at',
      new URL(p.url()).pathname,
      errors,
      (await p.locator('body').innerText()).slice(-470),
    );
    throw e;
  } finally {
    await browser.close();
    server.close();
  }
};
