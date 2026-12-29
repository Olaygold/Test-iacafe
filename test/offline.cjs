'use strict';
const fs = require('node:fs'),
  http = require('node:http'),
  assert = require('node:assert/strict');
const { chromium } = require('playwright');
(async () => {
  const files = {
    '/service-worker.js': 'application/javascript',
    '/js/install.js': 'application/javascript',
    '/style.css': 'text/css',
    '/fonts/dm-sans.woff2': 'font/woff2',
    '/offline.html': 'text/html',
  };
  const server = http.createServer((req, res) => {
    if (files[req.url]) {
      res.setHeader('Content-Type', files[req.url] + '; charset=utf-8');
      return res.end(fs.readFileSync('public' + req.url));
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<script src="/js/install.js"></script><p>Online test fixture</p>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--no-sandbox', '--disable-gpu'],
    });
    const context = await browser.newContext(),
      page = await context.newPage();
    const origin = 'http://127.0.0.1:' + server.address().port;
    page.setDefaultTimeout(6000);
    await page.goto(origin);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    await page.goto(origin + '/transactions');
    assert.match(await page.locator('body').innerText(), /offline/i);
    const result = await page.evaluate(async () => {
      const urls = [];
      for (const key of await caches.keys())
        for (const request of await (await caches.open(key)).keys()) urls.push(new URL(request.url).pathname);
      const outcomes = await Promise.all(
        [
          ['/api/dashboard', 'GET'],
          ['/api/v2/airtime', 'POST'],
          ['/devapi/v1/wallet', 'GET'],
        ].map(([u, method]) =>
          fetch(u, { method }).then(
            () => true,
            () => false,
          ),
        ),
      );
      return { urls: urls.sort(), outcomes };
    });
    assert.deepEqual(result, {
      urls: ['/fonts/dm-sans.woff2', '/offline.html', '/style.css'],
      outcomes: [false, false, false],
    });
    await context.setOffline(false);
    await page.reload();
    assert.match(await page.locator('body').innerText(), /Online test fixture/);
    console.log('PASS: installed, offline fallback, no wallet/API responses offline, reconnected');
  } finally {
    await browser?.close();
    server.closeAllConnections();
    server.close();
  }
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
