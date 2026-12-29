/* Local-only UI state checks. All upstream calls intercepted, including writes. */
const { chromium } = require('playwright'),
  fs = require('node:fs'),
  assert = require('node:assert/strict'),
  fixtures = require('./fixtures.cjs'),
  map = require('./templates.json');
const evidence = {};
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
  try {
    const p = await browser.newPage({ viewport: { width: 360, height: 710 }, serviceWorkers: 'block' });
    p.setDefaultTimeout(2800);
    let mode = '',
      posts = [],
      errors = [];
    const event = fixtures['/api/tickets/events/1'].event;
    const extra = {
      '/api/admin/analysis': {
        success: true,
        totalUserBalance: 4250,
        josseyBalance: 100,
        todayDeposits: { count: 1 },
        transactions: { SUCCESS: 4, PENDING: 1 },
        topUsers: [{ full_name: 'Sample Customer', balance: 20 }],
      },
      '/api/airtime-cash/meta': {
        success: true,
        active: ['MTN'],
        recipients: { MTN: '08000000000' },
        discounts: { MTN: 0.15 },
      },
      '/api/a2c/start': {
        success: true,
        session_id: 'sample',
        expires_at: new Date(Date.now() + 600000).toISOString(),
      },
      '/api/a2c/verify-otp': { success: true },
      '/api/tickets/events': { success: true, events: [{ ...event, id: 1 }] },
      '/api/tickets/mine': {
        success: true,
        tickets: [
          {
            id: 1,
            event_name: 'Demo',
            ticket_name: 'Standard',
            status: 'issued',
            issued_at: new Date().toISOString(),
          },
        ],
      },
      '/api/tickets/staff/accept': { success: true, event_id: 1, role: 'scanner' },
      '/api/tickets/purchase': { success: true, tickets: [{ id: 1 }] },
    };
    p.on('pageerror', (e) => errors.push(e.message));
    await p.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (s) => (window.copied = s) },
      });
    });
    await p.route('**/*', async (r) => {
      const req = r.request(),
        u = new URL(req.url()),
        path = u.pathname;
      const file = req.isNavigationRequest()
        ? Object.keys(map).find((k) => map[k] === path)
        : path.startsWith('/admin/')
          ? path.slice(1)
          : 'public' + path;
      if (path === '/api/admin/ops/me' && p.url().includes('limited=1'))
        return r.fulfill({ json: { owner: false, email: 'staff@example.test', permissions: ['customers'] } });
      if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return r.fulfill({ path: file });
      if (path.endsWith('qr.png'))
        return r.fulfill({
          body: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            'base64',
          ),
          contentType: 'image/png',
        });
      if (req.method() !== 'GET') {
        posts.push(path);
        if (path === '/api/v2/airtime')
          return r.fulfill(
            mode === 'success'
              ? { json: { code: 'success', reference: 'IA-QA' } }
              : mode === 'failure'
                ? { status: 400, json: { code: 'error', message: 'Sample rejection' } }
                : { status: 202, json: { code: 'pending' } },
          );
        if (path === '/api/tickets/events')
          return r.fulfill({ status: 400, json: { success: false, msg: 'Missing event details' } });
        if (path === '/api/transfer/send' || path === '/api/a2c/transfer')
          return r.fulfill({ status: 202, json: { status: 'pending' } });
        if (!extra[path]) return r.fulfill({ status: 400, json: { success: false, msg: 'Local test only' } });
      }
      return r.fulfill({
        json: extra[path] ||
          fixtures[path] || {
            success: true,
            rows: [],
            data: [],
            items: [],
            total: 0,
            events: [],
            orders: [],
            transactions: [],
            banks: [],
            users: [],
            notifications: [],
            plans: [],
            pages: [],
            stats: {},
            settings: {},
            balances: {},
          },
      });
    });
    const el = (s) => p.locator(s).first(),
      click = (s) => el(s).click(),
      fill = (s, v) => el(s).fill(v),
      wait = (s) => el(s).waitFor(),
      hidden = (s) => el(s).waitFor({ state: 'hidden' }),
      esc = () => p.keyboard.press('Escape'),
      confirm = () => click('dialog[open] .a-actions button:last-child'),
      phone = '08030000000';
    const digits = async (s, v) => {
      for (const [n, c] of [...v].entries()) await p.locator(s).nth(n).fill(c);
    };
    async function check(path, desc, fn) {
      if (process.env.MATCH && !new RegExp(process.env.MATCH).test(path)) return;
      errors = [];
      posts = [];
      try {
        await p.goto('https://local.test' + path, { timeout: 10000 });
        await p.waitForTimeout(220);
        await fn();
        assert.deepEqual(errors, []);
        assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        console.log('PASS', path, desc);
        (evidence[path.split('?')[0]] ??= []).push(desc);
      } catch (e) {
        console.log('FAIL', path, desc, e.message.slice(0, 172), errors.slice(0, 1));
        await p.screenshot({
          path: '/tmp/check-' + path.split('?')[0].slice(1).replaceAll('/', '-') + '.jpg',
        });
        process.exitCode = 1;
      }
    }
    for (mode of ['pending', 'failure', 'success'])
      await check('/airtime', 'Airtime ' + mode, async () => {
        await click('[data-network=mtn]');
        await fill('#phone', phone);
        await fill('#amount', '100');
        await click('#buyBtn');
        await fill('#airtimePin', '1234');
        await click('#confirmPayBtn');
        if (mode === 'success') await wait('#closeSuccessBtn');
        else if (mode === 'failure') await wait('#confirmError.show');
        else await p.getByText('Checking payment', { exact: true }).waitFor();
        assert.equal(posts.filter((x) => x === '/api/v2/airtime').length, 1);
      });
    await check('/airtime-cash', 'Sale quote, payout and cancel', async () => {
      await fill('#senderPhone', phone);
      await fill('#amount', '1000');
      assert.match(await el('#payoutLine').innerText(), /850/);
      await click('#createBtn');
      await wait('dialog[open]');
      await esc();
      await hidden('dialog[open]');
      assert.equal(posts.length, 0);
    });
    await check('/airtime-to-cash', 'OTP, conversion quote and pending state', async () => {
      await click('[data-network=mtn]');
      await fill('#phoneInput', phone);
      await click('#btnStart');
      await digits('.otp-input', '123456');
      await click('#btnVerifyOtp');
      await fill('#amountInput', '1000');
      await fill('#pinInput', '1234');
      await click('#btnTransfer');
      await confirm();
      await p.getByText('Check your payment', { exact: true }).waitFor();
    });
    await check('/fund', 'Manual and virtual funding panels', async () => {
      await click('[data-tab=manual]');
      await fill('#mfAmount', '1000');
      await click('[data-tab=virtual]');
      await wait('#panel-virtual.active');
      await hidden('#mfAmount');
    });
    await check('/transfer', 'Saved recipient, amount, PIN and pending transfer', async () => {
      await click('.saved-item');
      await click('#iBtn1Next');
      await fill('#amountInput', '500');
      await click('#iBtn2Next');
      await digits('#pinRow input', '1234');
      await click('#iBtn3Send');
      await p.getByText('Check your payment', { exact: true }).waitFor();
      assert.equal(posts.filter((x) => x === '/api/transfer/send').length, 1);
    });
    await check('/withdraw', 'PIN visibility and add-bank dialog cancellation', async () => {
      await click('#pinToggle');
      assert.equal(await el('#pin').getAttribute('type'), 'text');
      await click('#pinToggle');
      await click('#openBankModal');
      await wait('#bankModal');
      await click('#closeBankModalBtn');
      await hidden('#bankModal');
    });
    await check('/task', 'No matches and invite search', async () => {
      await fill('#searchInput', 'zzzzzz');
      await hidden('#cards a');
      await fill('#searchInput', 'invite');
      await wait('#cards a[href="/refer"]');
    });
    await check('/refer', 'Copy referral link', async () => {
      await click('#copyLinkBtn');
      assert(await p.evaluate(() => Boolean(window.copied)));
    });
    await check('/support', 'Copy WhatsApp, Telegram and email contacts', async () => {
      for (const key of ['WA', 'TG', 'Mail']) {
        await p.evaluate(() => (window.copied = ''));
        await click('#btnCopy' + key);
        assert(await p.evaluate(() => Boolean(window.copied)));
      }
    });
    await check('/pricing', 'Select all five rate categories', async () => {
      for (const a of await p.locator('#tabs button').all()) {
        await a.click();
        await wait('#rates table');
        assert.equal(await a.getAttribute('aria-pressed'), 'true');
      }
    });
    await check('/tickets', 'Event filtering and empty state', async () => {
      await fill('#searchBox', 'zzz');
      await p.getByText('No events found').waitFor();
      await fill('#searchBox', 'Community');
      await p.getByText('Community night').first().waitFor();
    });
    await check('/tickets/event?id=1', 'Ticket review, cancellation and issuance', async () => {
      await click('#buyBtn');
      await wait('dialog[open]');
      await esc();
      await hidden('dialog[open]');
      await p.fill('#ticketPin','1234');
      await click('#buyBtn');
      await confirm();
      await wait('#buyMsg a');
      assert.equal(posts.length, 1);
    });
    await check('/tickets/manage', 'Rejected event creation', async () => {
      await click('#createBtn');
      await p.getByText('Missing event details').first().waitFor();
    });
    await check('/tickets/scan', 'Gate in and out selectors', async () => {
      await el('#mode').selectOption('out');
      assert.equal(await el('#mode').inputValue(), 'out');
      await el('#mode').selectOption('in');
      await fill('#eventId', '1');
    });
    await check('/tickets/mine', 'Open and close QR panel with dummy image', async () => {
      await click('#list button');
      await wait('#qrModal.open');
      await click('#qrClose');
      await hidden('#qrModal');
    });
    await check('/tickets/staff-accept', 'Missing invitation notice', () =>
      p.getByText('Missing invite token').waitFor(),
    );
    await check('/tickets/staff-accept?token=sample', 'Accepted invitation scanner link', () =>
      wait('#goScan[href="/tickets/scan?event=1"]'),
    );
    for (const name of ['data-plans', 'josseyfey-data', '247api-plans'])
      await check('/admin/' + name, 'Open plan editor and cancel', async () => {
        if (name === '247api-plans') {
          await click('#createBtn');
          await wait('#createModal');
          assert(await el('#createModal .modalCard').evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
          await click('#createModal button');
          await hidden('#createModal');
        } else {
          await click('#addBtn');
          await wait('#m_cancel');
          await click('#m_cancel');
          await hidden('#m_cancel');
        }
      });
    await check('/admin/emails', 'Enable and disable scheduled send', async () => {
      await click('[data-tab=compose]');
      await click('#scheduleCheckbox');
      await wait('#scheduleOptions');
      await click('#scheduleCheckbox');
      await hidden('#scheduleOptions');
    });
    await check('/admin/push-notifications', 'Change audience to segment', async () => {
      await click('[for=targetSegment]');
      await wait('#segmentValue');
    });
    for (const name of ['tv', 'betting', 'docs/data', 'docs/betting', 'docs/cable'])
      await check('/' + name, 'Retired state, no checkout, recovery destination', async () => {
        const target =
          name === 'docs/data'
            ? '/docs/budget-data'
            : name.startsWith('docs/')
              ? '/docs/orders'
              : '/transactions';
        assert.equal(await p.locator('main form,main input,main button').count(), 0);
        await click('main .ia-closed a');
        await p.waitForURL('**' + target);
        assert.equal(posts.length, 0);
      });
    const expectRequest = async (fn, match) => {
      const [r] = await Promise.all([p.waitForRequest((req) => req.url().includes(match)), fn()]);
      assert.equal(r.method(), 'GET');
    };
    await check('/transactions', 'Service chip propagates to list query and drawer', async () => {
      await expectRequest(() => click('[data-filter=airtime]'), 'type=airtime');
      assert.equal(await el('#f_type').inputValue(), 'airtime');
    });
    await check('/data', 'All four catalogue links open the intended route', async () => {
      for (const dest of ['data2', 'data3', 'data4', 'datack']) {
        await click(`main a[href="/${dest}"]`);
        await p.waitForURL('**/' + dest);
        await p.goto('https://local.test/data');
      }
    });
    await check('/more', 'Five dock shortcuts navigate to their matching screens', async () => {
      for (const dest of ['dashboard', 'transactions', 'support', 'profile', 'more']) {
        await click(`.dock a[href="/${dest}"]`);
        await p.waitForURL('**/' + dest);
        assert.equal(await el('.dock [aria-current]').getAttribute('href'), '/' + dest);
      }
    });
    await check('/profile', 'All settings sections show the intended number of groups', async () => {
      for (const [key, n] of [
        ['wallet', 2],
        ['developer', 2],
        ['account', 3],
      ]) {
        await click(`[data-key=${key}]`);
        assert.equal(await p.locator('details.setting:visible').count(), n);
      }
    });
    await check('/pricing', 'Load error, retry, all four data networks', async () => {
      await p.route('**/api/pricing/meta', (r) => r.fulfill({ status: 503, json: { success: false } }), {
        times: 1,
      });
      await p.reload();
      await click('#rates button');
      await wait('#rates table');
      await el('#tabs button:nth-child(2)').click();
      for (let i = 1; i <= 4; i++) {
        await expectRequest(() => click(`#rates nav button:nth-child(${i})`), 'network_id=' + i);
        await wait(`#rates nav button:nth-child(${i})[aria-pressed=true]`);
      }
    });
    for (const kind of ['exam', 'epins'])
      await check('/' + kind, 'Catalogue outage disables payment, retry and history search', async () => {
        await p.route(
          kind === 'exam' ? '**/exampins/products' : '**/api/epins/config',
          (r) => r.fulfill({ status: 503, json: { success: false } }),
          { times: 1 },
        );
        await p.reload();
        await wait('#productList button');
        assert(await el('#review').isDisabled());
        await click('#productList button');
        await wait('#productList [aria-pressed]');
        await click('#libraryBtn');
        await expectRequest(() => fill('#orderSearch', 'demo8'), 'demo8');
      });
    await check('/dashboard', 'Drawer reopens with keyboard focus and returns focus to menu', async () => {
      await el('.baymenu').focus();
      await p.keyboard.press('Enter');
      await wait('#baydrawer[open]');
      assert(await p.evaluate(() => document.activeElement.closest('#baydrawer') != null));
      await esc();
      await wait('.baymenu:focus');
      await click('.baymenu');
      await click('.baybrand button');
      await hidden('#baydrawer');
    });
    for (const name of [
      'api-keys',
      'sessions',
      'referrals',
      'user',
      'transactions',
      'pricing',
      'transactions/pending',
      'spin-chance',
      'smm-pricing',
      'airtime-cash',
      'ck-plans',
    ])
      await check('/admin/' + name, 'Search sent as a read-only request', async () => {
        const field = name === 'transactions/pending' ? '#searchInput' : '#q';
        await expectRequest(async () => {
          await fill(field, 'demo8');
          const action = {
            'spin-chance': '#btnSearch',
            'smm-pricing': '#loadBtn',
            'airtime-cash': '#loadSales',
            'ck-plans': '#loadBtn',
          }[name];
          if (action) await click(action);
          else if (name === 'transactions/pending' || name === 'user') await el(field).press('Enter');
        }, 'demo8');
      });
    await check('/admin', 'Password toggle and empty form validation', async () => {
      await click('#reveal');
      assert.equal(await el('#password').getAttribute('type'), 'text');
      await click('#reveal');
      assert(!(await el('#accountForm').evaluate((f) => f.checkValidity())));
    });
    await check('/admin/analysis', 'Known analytics values and named table row', async () => {
      await p.getByText('Sample Customer').waitFor();
      assert.match(await el('#totalUserBalance').innerText(), /4,250/);
    });
    await check('/admin/manual-funding', 'Reload evidence log', () =>
      expectRequest(() => click('#reloadBtn'), '/api/'),
    );
    await check('/admin/dashboard', 'Refresh summary', () =>
      expectRequest(() => click('#refreshBtn'), '/api/admin/analysis'),
    );
    await check('/admin/bot-manager', 'Request latest connection status', () =>
      expectRequest(() => click('[onclick="refreshStatus()"]'), '/api/bot/'),
    );
    await check('/admin/ck-transactions', 'Missing request validation without requery', async () => {
      await click('#inspectBtn');
      assert.match(await el('#msg').innerText(), /Enter request/);
      assert.equal(posts.length, 0);
    });
    await check('/admin/jossyfey-refund', 'Missing ID prevents refund', async () => {
      await click('#loadBtn');
      assert.match(await el('#notice').innerText(), /request/i);
      assert(await el('#refundTop').isDisabled());
      assert.equal(posts.length, 0);
    });
    await check('/admin/notifications', 'Short customer search validation', async () => {
      await fill('#uSearch', 'a');
      await click('#uSearchBtn');
      await p.getByText('Enter at least 2 characters').waitFor();
    });
    await check('/admin/provider-sync', 'Compare and fetch tabs without provider write', async () => {
      await click('[data-tab=compare]');
      await wait('#tab-compare');
      await click('[data-tab=fetch]');
      await wait('#tab-fetch');
      assert.equal(posts.length, 0);
    });
    await check('/admin/maintenance', 'Custom duration selection, no live change', async () => {
      await fill('#customDuration', '17');
      assert.equal(await el('#durationMinutes').inputValue(), '17');
      assert.equal(posts.length, 0);
    });
    await check('/admin/vouchers', 'Delivery reference search', () =>
      expectRequest(() => fill('#orderFilter', 'demo8'), 'demo8'),
    );
    await check(
      '/admin/operations?limited=1',
      'Restricted staff: only granted tab in menu, no owner destinations',
      async () => {
        await el('#tabs button').waitFor({ state: 'attached' });
        await click('body>.ia-bar .ia-open');
        assert.equal(await p.locator('.ia-sheet a:not([href="/admin/logout"])').count(), 0);
        assert.equal(await p.locator('#tabs button').count(), 1);
        await esc();
      },
    );
    if (!process.env.SKIP_MENUS)
      for (const f of Object.keys(map).filter(
        (f) =>
          f.startsWith('admin/') &&
          f !== 'admin/login.html' &&
          f !== 'admin/operations.html' &&
          !f.includes('_shell') &&
          !f.includes('partials'),
      )) {
        await check(map[f], 'Owner menu search, active destination and Escape', async () => {
          await click('#workOpen');
          await fill('#workFind', 'PIN deliveries');
          await wait('#workNav a[href="/admin/vouchers"]');
          await fill('#workFind', '');
          assert.equal(await el('#workNav a[aria-current=page]').getAttribute('href'), map[f]);
          await esc();
          await hidden('#workNav');
        });
      }
  } finally {
    fs.writeFileSync(process.env.EVIDENCE || '/tmp/interactions.json', JSON.stringify(evidence));
    await browser.close();
  }
})();
