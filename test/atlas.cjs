// Run in project root with Playwright installed. Only local files and fixtures are served.
const fs = require('node:fs'),
  { chromium } = require('playwright'),
  fixtures = require('./fixtures.cjs'),
  map = require('./templates.json');
const widths = [320, 360, 375, 390, 430, 768, 1280, 1440],
  dir = process.env.REPORT_DIR || '/tmp/atlas';
fs.mkdirSync(dir, { recursive: true });
const fallback = {
  success: true,
  rows: [],
  data: [],
  total: 0,
  plans: [],
  transactions: [],
  orders: [],
  items: [],
  users: [],
  notifications: [],
  products: [],
  pages: [],
  events: [],
  stats: {},
  balances: {},
  settings: {},
};
(async () => {
  let b = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const report = {},
    queue = Object.keys(map).filter((f) => !process.env.ONLY || new RegExp(process.env.ONLY).test(f));
  async function job() {
    const p = await b.newPage({
      timezoneId: 'Africa/Lagos',
      viewport: { width: 390, height: 844 },
      serviceWorkers: 'block',
    });
    p.setDefaultTimeout(20000);
    let file, result;
    p.on('pageerror', (err) => result.errors.push(err.message.slice(0, 140)));
    p.on('console', (msg) => {
      if (msg.type() === 'error') result.errors.push(msg.text().slice(0, 100));
    });
    await p.route('**/*', async (r) => {
      const u = new URL(r.request().url());
      const path = u.pathname;
      const f = path.startsWith('/admin/') ? path.slice(1) : 'public' + path;
      if (
        r.request().isNavigationRequest() &&
        u.origin === 'https://local.test' &&
        path === (map[file] === 'template' ? '/shell' : map[file].replace(':token', 'fixture'))
      ) {
        let html = fs.readFileSync(file, 'utf8');
        if (!/<html/i.test(html))
          html = `<!doctype html><html class="atlas ${file.startsWith('admin') ? 'workspace staff' : file.includes('/docs/') ? 'ui-docs' : 'bay bs ui-kit'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body>${html}</body></html>`;
        return r.fulfill({ body: html, contentType: 'text/html' });
      }
      if (u.origin !== 'https://local.test')
        return r.fulfill({ body: '', contentType: 'application/javascript' });
      if (fs.existsSync(f) && fs.statSync(f).isFile()) return r.fulfill({ path: f });
      if (path.endsWith('stream')) return r.fulfill({ contentType: 'text/event-stream', body: ': ping\n\n' });
      if (!fixtures[path]) result.stub.push(path);
      return r.fulfill({ json: fixtures[path] || fallback });
    });
    let budget = 12;
    while (budget-- && (file = queue.shift())) {
      result = report[file] = { overflow: [], errors: [], stub: [], links: [], widths: [], missing: 0 };
      const slug = file.replaceAll('/', '-').slice(0, -5);
      try {
        await p.setViewportSize({ width: 390, height: 844 });
        await p.goto(
          'https://local.test' +
            (map[file] === 'template' ? '/shell' : map[file].replace(':token', 'fixture')) +
            (file === 'public/tickets/event.html' ? '?id=1' : ''),
        );
        await p.evaluate(() => document.fonts.ready);
        await p.waitForTimeout(230);
        result.links = await p.evaluate(() => [
          ...new Set([...document.links].filter((a) => a.origin === location.origin).map((a) => a.pathname)),
        ]);
        for (const width of widths) {
          await p.setViewportSize({ width, height: width < 375 ? 660 : width < 768 ? 844 : 900 });
          await p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
          const info = await p.evaluate(() => {
            const bad = [];
            let missing = 0;
            for (const x of document.querySelectorAll(
              'input,textarea,button,select,a,main,table,.card,.topbar',
            )) {
              const rect = x.getBoundingClientRect();
              if (
                rect.width === 0 ||
                !rect.height ||
                !x.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
                x.closest('.toast-notification:not(.show)')
              )
                continue;
              if (
                !x.textContent.trim() &&
                x.matches('input,select,textarea,button') &&
                !x.labels?.length &&
                !x.placeholder &&
                !x.title &&
                !x.getAttribute('aria-label') &&
                !x.getAttribute('aria-labelledby')
              )
                missing++;
              if (
                rect.right > innerWidth + 3 &&
                !x.closest(
                  'dialog,.modal,.offcanvas,.worknav,.sidebar,.drawer,.rail,.a-scroll,.table-wrap,.table-responsive,.tabs,.filter-chips,.filter-chips-wrapper',
                )
              ) {
                let a = x.parentElement;
                while (
                  a &&
                  a !== document.body &&
                  !['auto', 'scroll'].includes(getComputedStyle(a).overflowX)
                )
                  a = a.parentElement;
                if (!a || a === document.body)
                  bad.push([x.id || x.className || x.tagName, Math.round(rect.right)]);
              }
            }
            return {
              excess: document.documentElement.scrollWidth - innerWidth,
              bad: bad.slice(0, 4),
              missing,
            };
          });
          if (info.excess > 1 || info.bad.length) result.overflow.push([width, info.excess, info.bad]);
          result.missing = Math.max(result.missing, info.missing);
          result.widths.push(width);
          if ([390, 1280].includes(width))
            await p.screenshot({
              path: `${dir}/${slug}-${width}.jpg`,
              type: 'jpeg',
              quality: 70,
              animations: 'disabled',
            });
        }
      } catch (e) {
        result.errors.push(e.message.slice(0, 115));
      }
      result.errors = [...new Set(result.errors)];
      result.stub = [...new Set(result.stub)];
      if (result.overflow.length || result.errors.length)
        console.log(file, JSON.stringify(result.overflow[0]), result.errors.slice(0, 2));
      fs.writeFileSync(`${dir}/${slug}.json`, JSON.stringify(result));
    }
    await p.close();
  }
  try {
    while (queue.length) await job();
    console.log(
      'Templates',
      Object.keys(report).length,
      'widths',
      Object.values(report).reduce((n, r) => n + r.widths.length, 0),
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
