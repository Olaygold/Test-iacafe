// Optional browser smoke: local assets and fixture responses only. No live services.
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const launch = () =>
    chromium.launch({
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--no-sandbox', '--disable-gpu'],
    });
  let browser;
  const issues = new Set();
  let count = 0;
  let path = '';
  try {
    for (const width of process.env.LAYOUT_WIDTH ? [Number(process.env.LAYOUT_WIDTH)] : [320, 375, 390, 430, 768, 1366]) {
      browser = await launch();
      const page = await browser.newPage({ serviceWorkers: 'block' });
      page.setDefaultTimeout(6000);
      page.setDefaultNavigationTimeout(15000);

      page.on('console', (m) => {
        if (m.type() === 'error') issues.add(path + ': ' + m.text().slice(0, 100));
      });
      page.on('pageerror', (e) => issues.add(path + ': ' + e.stack.split('\n').slice(0, 3).join(' ')));
      const ops = {
        me: { owner: true, email: 'qa@example.test', permissions: [] },
        overview: {
          users: 1,
          unlocked: 1,
          liabilities: 25,
          api_orders: 0,
          active_month: 1,
          ledger: { orders: 1, successful: 1, failed: 0, pending: 0, returned: 0, volume: 50 },
        },
        activity: [],readiness:[],alerts:[],delivery:{timeline:[]},
        rates: [{ key: 'airtime.web.247', value: 2, unit: '%', revision: 1 }],
        team: [],
        switches: [{ service: 'spin', enabled: true, revision: 1 }],
        finance: {
          rows: [{ type: 'data', status: 'pending', volume: 50 }],
          rewards: [],
          performance: [],
          gaps: [],
          margins: [
            {
              type: 'airtime',
              purchases: 1,
              matched: 1,
              provider_cost: '90',
              commission: '0',
              contribution: '8',
            },
          ],
        },
        ...Object.fromEntries(
          ['review', 'api', 'usage', 'deliveries', 'social'].map((k) => [k, { rows: [] }]),
        ),
        orders: { rows: [{ id: 1, type: 'airtime', status: 'success' }] },
        order: [{ id: 1, type: 'airtime', status: 'success' }],
        reconcile: {
          modes: ['investigating', 'matched'],
          revision: 1,
          request_id: 'demo',
          status: 'success',
          amount_charged: 98,
        },
        audit: { rows: [] },
        customers: { rows: [] },
      };
      await page.route('**/*', async (route) => {
        const u = new URL(route.request().url());
        if (u.origin !== 'https://local.test')
          return route.fulfill({
            body: '',
            contentType:
              route.request().resourceType() === 'stylesheet' ? 'text/css' : 'application/javascript',
          });
        const name = u.pathname;
        const f = name.startsWith('/admin/') ? name.slice(1) : 'public' + name;
        if (fs.existsSync(f) && fs.statSync(f).isFile()) return route.fulfill({ path: f });
        if (name.startsWith('/api/admin/ops/'))
          return route.fulfill({ json: ops[name.split('/').pop()] || {} });
        if (name === '/api/notifications/stream')
          return route.fulfill({ contentType: 'text/event-stream', body: ': ping\n\n' });
        const data = {
          '/api/transactions/list': {
            success: true,
            data: [
              { id: 1, type: 'data', status: 'success', amount: 500, created_at: new Date().toISOString() },
            ],
            total: 1,
          },
          '/api/transactions/1': {
            success: true,
            tx: { id: 1, type: 'data', status: 'success', amount: 500 },
          },
          '/api/247/plans': {
            success: true,
            data: [{ name: '1 GB', validity: '7 days', user_price: 500, data_type: 'SME', data_plan: 18 }],
          },
          '/api/transfer/saved': {
            success: true,
            data: [{ id: 1, recipient_uid: 'A35', full_name: 'Test User' }],
          },
          '/api/transfer/config': {
            success: true,
            data: { fee_percent: 0, min_amount: 50, max_amount: 100000, external_sites: [] },
          },
          '/spin/status': {
            success: true,
            chances: 0,
            unitPrice: 50,
            recent_wins: [],
            wheel: { segments: [10, 20, 50, 100, 200, 500], weights: [30, 25, 18, 10, 2, 0.1] },
          },
          '/api/referral/overview': {
            success: true,
            reward: 120,
            stats: { total: 0 },
            referrals: [],
            referral_link: 'https://local.test/register?ref=qa',
            total_earned: 0,
          },
          '/api/smm/services': {
            success: true,
            services: [
              {
                id: 1,
                category: 'QA',
                type: 'Default',
                name: 'Example',
                min: 1,
                max: 5000,
                rate_ngn_per_1k: 100,
              },
            ],
          },
          '/api/smm/order': { success: true, status: 'processing', id: 1 },
          '/api/profile/me': { success: true, user: { uid: 'demo', full_name: 'QA', balance: 0 } },
          '/api/notifications': [],
          '/api/announcements': [],
          '/api/dashboard': {
            success: true,
            user: { full_name: 'QA', balance: 0, hasPin: true },
            transactions: [],
          },
          '/api/v2/airtime/config': {
            code: 'success',
            data: {
              discount_percent: 2,
              min_amounts: { mtn: 50, airtel: 50, glo: 50, '9mobile': 50 },
            },
          },
          '/exampins/products': { success: true, products: [] },
          '/exampins/my-pins': { success: true, orders: [] },
          '/api/electricity/verify': {
            success: true,
            data: {
              meter_number: '12345678901',
              customer_name: 'QA',
              min_purchase_amount: 100,
              discount_rate: 0.5,
            },
          },
          '/api/electricity/purchase': {
            success: false,
            trx: { status: 'processing', request_id: 'test' },
            msg: 'Check history.',
          },
          '/api/electricity/transactions': { success: true, transactions: [] },
          '/api/epins/config': { rate: 2 },
          '/api/withdrawal/config': { percent: 5, flat: 55, threshold: 1000 },
        };
        return route.fulfill({ json: data[name] || { success: true, data: [] } });
      });
      async function check(label) {
        count++;
        const size = await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]);
        if (size[1] > size[0] + 1) issues.add(label + ' overflow ' + size);
      }

      console.log('Checking width', width);
      await page.setViewportSize({ width, height: 850 });
      for (path of [
        'tickets/index',
        'tickets/mine',
        'about',
        'airtime-to-cash',
        'datack',
        'transfer',
        'spin',
        'social-boost',
        'refer',
        'docs/wallet',
        'terms',
        'more',
        'landing',
        'login',
        'register',
        'forgot',
        'resettoken',
        'pricing',
        'data',
        'admin/login',
        'docs/webhooks',
        'dashboard',
        'airtime',
        'epins',
        'electricity',
        'exam',
        'withdraw',
        'data2',
        'profile',
        'fund',
        'airtime-cash',
        'support',
        'transactions',
        'admin/operations',
      ]) {
        await page.goto('https://local.test/' + path + '.html');
        if(path==='admin/operations')await page.evaluate(()=>history.replaceState(null,'','/admin/operations'));
        await page.waitForLoadState('load');
        // Wait for chained account requests before navigating away from their screen.
        if (['withdraw', 'fund', 'transfer', 'datack', 'profile'].includes(path))
          await page.waitForLoadState('networkidle');
        else await page.waitForTimeout(160);
        await check(path);
        if (await page.locator('ia-navigation').count()) {
          const nav = page.locator(width <= 1000 ? 'ia-navigation .dock' : 'ia-navigation .rail');
          if (
            !(await nav.isVisible()) ||
            (await nav.evaluate((el) => getComputedStyle(el).position !== 'fixed'))
          )
            issues.add(path + ' missing fixed navigation at ' + width);
        }
        if (path === 'transfer') {
          await page.click('.baymenu');
          await page.locator('#baydrawer[open]').waitFor();
          await check('drawer');
          await page.click('.baybrand button');
          await page.click('.saved-item');
          await page.click('#iBtn1Next');
          await page.locator('#amountInput').waitFor();
          await check('transfer amount');
        }
        if (path === 'data') {
          await page.click('.plan-buy-btn');
          await page.locator('#buyPhone').waitFor();
          await check('data confirmation');
          await page.click('#cancelConfirmBtn');
        }
        if (path === 'transactions') {
          await page.click('.ledger-item');
          await page.locator('#receiptDetails').getByText('Transaction ID').waitFor();
          await check('receipt');
          await page.click('#txModal .modal-close-btn');
          await page.click('.historybar .refine');
          await page.locator('#f_type').waitFor();
          await check('history filters');
        }
        if (path === 'profile') {
          await page.locator('summary').filter({ hasText: 'Security' }).click();
          await page.click('#changePinBtn');
          await page.locator('#modalPin').waitFor();
          await check('profile PIN dialog');
        }
        if (path === 'dashboard') {
          await page.click('#toggleBal');
          await page.getByText('₦ ••••••').waitFor();
          await page.click('#toggleBal');
          await page.click('#expandServices');
          await page.locator('#grid a[href="/data"]').waitFor();
          await check('all services');
          await page.keyboard.press('/');
          await page.fill('#query', 'airtime');
          await page.locator('#matches a[href="/airtime"]').waitFor();
          await check('service search');
          await page.click('#finder button');
          await page.locator('#finder').waitFor({ state: 'hidden' });
          await page.click('#notifBtn');
          await page.locator('#notifPanel').waitFor();
          await check('notification panel');
        }
        if (path === 'electricity') {
          await page.locator('.disco-card').first().click();
          await page.locator('.meter-card.prepaid').click();
          await page.fill('#customerId', '12345678901');
          await page.click('#verifyBtn');
          await page.fill('#amount', '1000');
          await page.fill('#pin', '1234');
          await page.click('#payBtn');
          await check('electricity confirmation');
          const posted = page.waitForRequest('**/api/electricity/purchase');
          await page.click('#confirmPayBtn');
          const data = (await posted).postDataJSON();
          if (!data.request_id || data.quoted_rate !== 0.5) throw Error('Power quote missing');
          await page.getByText('Check your payment', { exact: true }).first().waitFor();
          await check('pending payment');
        }
        if (path === 'spin') {
          await page.locator('#qtyPlus').click();
          await page.waitForFunction(() =>
            document.querySelector('#spinCost').textContent.includes('100.00'),
          );
          await check('spin quantity');
        }
        if (path === 'social-boost') {
          await page.locator('#categorySelect').selectOption({ index: 1 });
          await page.locator('#serviceSelect').selectOption({ index: 1 });
          await page.fill('#targetLink', 'https://example.test/post');
          await page.fill('#quantity', '1000');
          await page.locator('#termsToggle').click();
          await page.locator('#placeOrderBtn').click();
          await page.fill('#confirmPin', '1234');
          await check('order confirmation');
          const posted = page.waitForRequest('**/api/smm/order');
          await page.locator('#confirmOrderBtn').click();
          const data = (await posted).postDataJSON();
          if (!data.requestId || data.quotedRate !== 100 || data.quantity !== 1000)
            throw Error('Invalid social order submission');
          await page.waitForTimeout(160);
        }
        if (path === 'admin/operations') {
          for (const label of [
            'Availability',
            'Financial report',
            'Pending review',
            'Developer orders',
            'API requests',
            'Webhook log',
            'Social orders',
            'All transactions',
            'Customers',
            'Audit log',
            'Service rates',
            'Staff access',
          ]) {
            if (width <= 1000) await page.click('#workOpen');
            await page
              .locator('#workNav nav')
              .getByRole('link', { name: label, exact: true })
              .click();
            await page.locator('#notice').filter({ hasText: 'Loading' }).waitFor({ state: 'hidden' });
            await check(label);
            if (label === 'Financial report') {
              await page.getByRole('button', { name: '30d', exact: true }).click();
              await page.getByText('Balance checks', { exact: true }).waitFor();
              await check('period report');
            }
            if (label === 'All transactions') {
              await page.locator('#view').getByRole('button', { name: 'View', exact: true }).click();
              await page.locator('#details select').selectOption('matched');
              await page.fill('[name=evidence]', 'QA-001');
              await page.fill('[name=provider_cost]', '90');
              await page.fill('#details [name=reason]', 'Statement checked');
              await check('matched cost editor');
              await page.getByRole('button', { name: 'Save review' }).click();
              await page.getByText(/Review saved/).waitFor();
              await page.locator('#inspect button').first().click();
            }
            if (label === 'Availability') {
              await page.getByRole('button', { name: 'Change', exact: true }).click();
              await check('service dialog');
              await page.locator('#inspect button').first().click();
            }
            if (label === 'Service rates' || label === 'Staff access') {
              await page
                .getByRole('button', { name: label === 'Staff access' ? /Add staff/ : /Edit/ })
                .click();
              await check('editor');
              await page.getByText('Cancel').click();
            }
          }
        }
      }
      await page.close();
      await browser.close();
      browser = null;
    }
  } finally {
    console.log(count, 'layout checks', Array.from(issues));
    if (browser) await browser.close();
  }
  if (issues.size) process.exitCode = 1;
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
