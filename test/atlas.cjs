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
        result.navigation = [];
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
          if (!file.includes('/components/') && !file.includes('/partials/')) {
            const check = await p.evaluate(async (width) => {
              const visible = (s) =>
                [...document.querySelectorAll(s)].filter(
                  (el) =>
                    el.offsetWidth && el.offsetHeight && el.checkVisibility({ visibilityProperty: true }),
                );
              const problems = [],
                docks = visible('.dock,.ia-dock'),
                triggers = visible(
                  '.baymenu,#workOpen,body>.ia-bar .ia-open,.frontbar .ia-open,.public-offline summary',
                );
              const dock = docks[0],
                btn = triggers[0];
              if (docks.length !== 1 || getComputedStyle(dock).position !== 'fixed')
                problems.push('dock count ' + docks.length);
              if (triggers.length !== 1) problems.push('menu count ' + triggers.length);
              const measure = () => {
                if (dock) {
                  const r = dock.getBoundingClientRect();
                  if (r.bottom > innerHeight + 1 || r.bottom < innerHeight - 23) problems.push('bottom gap');
                  for (const a of dock.children) {
                    const b = a.getBoundingClientRect();
                    if (
                      b.width < 40 ||
                      b.height < 39 ||
                      !a.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
                    )
                      problems.push('obstructed ' + a.textContent.trim().slice(0, 10));
                  }
                }
                if (btn) {
                  const r = btn.getBoundingClientRect();
                  if (
                    r.y < 0 ||
                    r.y > 90 ||
                    !btn.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
                  )
                    problems.push('menu position ' + Math.round(r.y));
                }
              };
              measure();
              scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
              await new Promise(requestAnimationFrame);
              measure();
              scrollTo({ top: 0, behavior: 'instant' });
              return { width, problems: [...new Set(problems)] };
            }, width);
            if ([320, 1280].includes(width)) {
              const open = p
                .locator(
                  '.baymenu:visible,#workOpen:visible,body>.ia-bar .ia-open:visible,.frontbar .ia-open:visible,.public-offline summary:visible',
                )
                .first();
              try {
                await open.click({ timeout: 1600 });
                const menu = p
                  .locator(
                    '#baydrawer[open],.ia-sheet[open],#adminMenu.expanded #workNav,.public-offline details[open] nav',
                  )
                  .first();
                await menu.waitFor({ state: 'visible', timeout: 1000 });
                const total = await menu.locator('a,button').count();
                if (total < 2) check.problems.push('empty drawer');
                if (width === 320)
                  await p.screenshot({
                    path: `${dir}/${slug}-menu.jpg`,
                    type: 'jpeg',
                    quality: 66,
                    animations: 'disabled',
                  });
                if (file === 'public/offline.html') await open.click({ timeout: 1200 });
                else await p.keyboard.press('Escape');
                await menu.waitFor({ state: 'hidden', timeout: 1000 });
                check.drawer = 'opened and closed';
              } catch (e) {
                check.problems.push('drawer ' + e.message.split('\n')[0]);
                await p.keyboard.press('Escape');
              }
            }
            result.navigation.push(check);
          }
        }
      } catch (e) {
        result.errors.push(e.message.slice(0, 115));
      }
      let badNav = result.navigation?.filter((x) => x.problems.length);
      if (badNav?.length) console.log('NAV', file, JSON.stringify(badNav[0]), JSON.stringify(badNav.at(-1)));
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
