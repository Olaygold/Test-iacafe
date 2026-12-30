'use strict';
module.exports = async (app, code) => {
  const express = require('express'),
    front = express();
  front.get('/admin/operations', (_, res) => res.sendFile(require('path').resolve('admin/operations.html')));
  front.use('/admin/assets', express.static('admin/assets'));
  front.use(express.static('public'));
  front.use(app);
  const srv = front.listen(0, '127.0.0.1');
  const chrome = await require('playwright').chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const p = await chrome.newPage({ viewport: { width: 1280, height: 900 } });
    const url = 'http://127.0.0.1:' + srv.address().port;
    p.setDefaultTimeout(5500);
    p.on('pageerror', (e) => console.log(e.message));
    await p.route('**/*', (r) =>
      r
        .request()
        .url()
        .startsWith(url + '/')
        ? r.continue()
        : r.abort(),
    );
    await p.request.post(url + '/admin/login', {
      data: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASS },
      maxRedirects: 0,
    });
    await p.goto(url + '/admin/operations#business');
    await p.waitForSelector('.owner-tools');
    if (process.env.OWNER_SHOTS) await p.screenshot({ path: process.env.OWNER_SHOTS + '/owner.jpg' });
    await p.fill('.owner-form [name=hours]', 'Mon to Fri');
    await p.fill('.owner-form [name=reason]', 'Publish support hours');
    await p.click('.owner-form button');
    await p.getByText('Published.', { exact: false }).waitFor();
    await p.setViewportSize({ width: 360, height: 820 });
    if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1))
      throw Error('Owner page overflow');
    await p.goto(url + '/admin/operations#review');
    await p.fill('.filters input[name=q]', code);
    await p.press('.filters input[name=q]', 'Enter');
    await p.locator('tr').filter({ hasText: code }).getByText('View').first().click();
    const f = p.locator('#details form.owner-form');
    await f.locator('select').selectOption('refund');
    for (const [k, v] of Object.entries({
      reference: code,
      evidence: 'browser-case',
      reason: 'Confirmed with provider',
    }))
      await f.locator('[name=' + k + ']').fill(v);
    await f.locator('input[type=checkbox]').check();
    await f.getByText('Review decision').click();
    await f.getByText('Go back').click();
    await f.getByText('Review decision').click();
    if (process.env.OWNER_SHOTS) await p.screenshot({ path: process.env.OWNER_SHOTS + '/confirm.jpg' });
    await f.getByText('Confirm return').click();
    await p.getByText('Decision recorded').waitFor();
    console.log('PASS real owner settings and mobile refund preview, back, confirm');
  } finally {
    await chrome.close();
    srv.close();
  }
};
