// Controlled test harness; every upstream object is a TEST FIXTURE, never provider evidence.
const assert = require('node:assert/strict'),
  fs = require('fs'),
  path = require('path'),
  express = require('express'),
  pg = require('pg');
const cfg = {
  host: process.env.TEST_SOCKET,
  port: Number(process.env.TEST_PORT),
  user: process.env.TEST_ROLE,
};
assert(cfg.host?.startsWith('/tmp/') && cfg.user && cfg.port);
const db = 'settle_test_' + Date.now(),
  admin = new pg.Client({ ...cfg, database: 'postgres' }),
  pool = new pg.Pool({ ...cfg, database: db });
const sql = (q, v) => pool.query(q, v),
  one = async (q, v) => (await sql(q, v)).rows[0];
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const stub = (file, exports) => (require.cache[require.resolve('../App/' + file)] = { exports });
stub('db', { pool });
stub('server', { recordReferralTransaction: async () => {} });
stub('API/utils/pricing', { compute: async () => ({ discount: 5 }) });
stub('API/utils/webhooks', { queue: async () => {} });
const get = (k) => require('../App/server/settlement/' + k),
  p = get('providers'),
  w = get('worker'),
  s = get('store'),
  fast = p.registry.fast;
const app = express();
let counter = 0;
const check = (msg) => console.log('PASS', ++counter, msg);
let server, base, browser;
const realFetch = global.fetch;
global.fetch = async () => {
  throw Error('outbound blocked');
};
const fail = (ref) => ({
  source: 'wallet_history',
  status: 'failed',
  data: {
    status: 'failed',
    reference: ref,
    response: 'Insufficient wallet balance. Please fund your wallet.',
    amount: 269,
    fee: 0,
    type: 'GIFTING',
    network: 'GLO',
    volume: '1.5GB',
    beneficiary: '08000000000',
    route: 'Wallet',
    channel: 'Api',
  },
});
const win = (ref) => {
  let b = fail(ref);
  b.status = 'success';
  b.data.status = 'Successful';
  b.data.response = 'Gifted';
  return b;
};
async function main() {
  await admin.connect();
  await admin.query('create database ' + db);
  await sql(read('fixture.sql'));
  // Force two duplicate IDs on the isolated schema. No production renumbering or deletion.
  for (const [table, values] of [
    [
      'api_transactions',
      `(id,uid,request_id,category,service_id,product_name,status,amount) values(510,'a','same','data','test','test','pending','200'),(510,'b','same','data','test','test','pending','200')`,
    ],
  ]) {
    const c = await pool.connect();
    try {
      await c.query('insert into ' + table + values);
      await assert.rejects(c.query(read('../Database/01-Install.sql')), /ambiguous origin IDs/);
      await c.query('rollback');
      assert.equal((await c.query('select count(*) n from ' + table)).rows[0].n, '2');
      assert.equal((await c.query("select to_regclass('ia_settle.jobs') as j")).rows[0].j, null);
      await c.query('delete from ' + table + ' where id=510');
    } finally {
      c.release();
    }
  }
  check('duplicate API IDs block installation without changing original records');
  await sql(
    `insert into transactions(id,uid,request_id,type,status,balance_before,balance_after,provider,created_at) values (510,'tester','power-a','electricity','refunded',300,250,'vtu',now()-interval '4 days'),(510,'tester','power-b','electricity','needs_manual_review',250,200,'vtu',now()-interval '3 days')`,
  );
  const beforeRows = async () =>
    (
      await sql(
        `select to_jsonb(t)-'ia_settle_id' as original from public.transactions t where id=510 order by request_id`,
      )
    ).rows;
  const historical = await beforeRows();
  await sql(read('triggers.sql'));
  for (let i = 0; i < 2; i++) await sql(read('../Database/01-Install.sql'));
  assert.deepEqual(await beforeRows(), historical);
  assert.equal((await sql('select * from ia_settle.r03_hold')).rowCount, 2);
  check('repeat install with same-user electricity collision: both original rows preserved');
  delete process.env.IA_SETTLEMENT;
  assert(!s.active() && !w.start(pool));
  await w.init(pool);
  assert(!(await w.claim(pool, fast)));
  check('off by default + toggles start paused');
  Object.assign(process.env, {
    IA_REVIEWED_TRIGGER_SET: 'e0069637f680895abe43604d1ff2fd762ffb4161ca7049092d2fd621fea94f62',
    IA_SETTLEMENT: 'pilot',
    IA_SINGLE_WRITER: 'verified',
    IA_DATA_ROUTES: 'fast',
    AMAKSUB_CONTRACT_ID: 'test-key',
    TWOFAST_API_KEY: 'test-key',
    A247_API_KEY: 'test',
    FULFILL_UPSTREAM: 'true',
  });
  delete process.env.IA_FAST_REFUNDS;
  assert.equal(await get('ownership').signature(pool), process.env.IA_REVIEWED_TRIGGER_SET);
  assert.equal((await sql('select * from cafe_ops.audit')).rowCount, 0);
  await assert.rejects(sql('delete from cafe_ops.audit where false'), /append only/);
  check(
    'legacy trigger fingerprint preserved across migration; no historical status audit replay; append-only enforced',
  );
  let buy;
  require('../App/API/utils/provider_registry').getProvider('VTU 3').buyData = async (args) => {
    buy = args;
    return {};
  };
  process.env.VTU_WEBHOOK_PIN = 'mock-only';
  app.use(
    '/callback-test',
    express.raw({ type: 'application/json' }),
    require('../App/routes/webhooks.vtu'),
  );
  app.use(express.json());
  app.use((req, res, next) => {
    req.session = {
      user: { uid: 'tester' },
      admin: req.get('staff') ? null : { role: 'admin', email: 'owner@test.invalid' },
    };
    req.api = { uid: 'tester' };
    next();
  });
  app.use('/web', require('../App/routes/data.247api'));
  app.post('/api', require('../App/API/controllers/budget_data').create);
  app.use('/api/admin/settlement', get('admin')(pool));
  app.use('/admin/assets', express.static(path.join(__dirname, '../App/admin/assets')));
  app.get('/admin/settlement', (req, res) =>
    res.sendFile(path.join(__dirname, '../App/admin/settlement.html')),
  );
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  const pathA = '/api/admin/settlement',
    call = (path, body, headers = {}) =>
      realFetch(base + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          'content-type': 'application/json',
          origin: base,
          'X-IA-Settlement': '1',
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
  const toggle = (enabled) => call(pathA + '/worker', { id: 'fast', enabled });
  delete process.env.IA_SETTLEMENT;
  const cfgMode = get('settings');
  await cfgMode.boot(pool);
  const saveMode = (body, headers) => call(pathA + '/settings', body, headers);
  const enable = { action: 'enable', confirmed: true };
  const dashboard = async () => (await call(pathA)).json();
  assert.equal((await dashboard()).configuration, 'off');
  assert.equal((await saveMode(enable, { staff: 'yes' })).status, 403);
  assert.equal((await saveMode(enable, { origin: 'https://wrong.invalid' })).status, 403);
  assert.equal((await saveMode({ ...enable, action: 'pilot' })).status, 409);
  assert.equal((await saveMode({ ...enable, refunds: true })).status, 409);
  assert.equal((await saveMode({ action: 'enable' })).status, 409);
  assert.equal((await toggle(true)).status, 409);
  check('settings reject staff, cross-origin, missing confirmation and pilot or refund escalation');
  if (process.env.CHROME) {
    browser = await require('playwright').chromium.launch({
      executablePath: process.env.CHROME,
      args: [
        '--no-sandbox',
        '--single-process',
        '--no-zygote',
        '--disable-software-rasterizer',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    });
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(10000);
    await page.goto(base + '/admin/settlement', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#engineAction');
    await page.screenshot({ path: 'Reports/Enable.png', animations: 'disabled' });
    await page.click('#engineAction');
    await page.click('form.stack button.primary');
    await page.waitForSelector('#setup :text("Saved · restart required")');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#setup :text("Saved · restart required")');
    await page.screenshot({ path: 'Reports/Saved.png', animations: 'disabled' });
    await browser.close();
    browser = null;
    check('browser saves verification mode and shows restart notice after reload');
  } else assert.equal((await saveMode(enable)).status, 200);
  assert.equal((await saveMode(enable)).status, 409);
  assert.equal((await dashboard()).configuration, 'restart');
  assert(!s.active());
  assert.equal((await toggle(true)).status, 409);
  await cfgMode.boot(pool); // repeat the actual startup read before loading workers
  assert(s.active() && !s.pilot());
  const savedView = await dashboard();
  assert.equal(savedView.configuration, 'running');
  assert.equal(savedView.refunds, false);
  assert.equal(savedView.controls.filter((x) => p.registry[x.name] && x.enabled).length, 0);
  assert.equal((await toggle(true)).status, 200);
  await cfgMode.boot(pool);
  assert((await dashboard()).controls.find((x) => x.name === 'fast').enabled);
  assert.equal((await saveMode({ action: 'pause', confirmed: true })).status, 200);
  assert(!(await dashboard()).controls.find((x) => x.name === 'fast').enabled);
  assert.equal(
    (
      await one(
        "select count(*) n from ia_settle.events where action in ('verification_saved','workers_paused')",
      )
    ).n,
    '2',
  );
  check(
    'boot loads saved mode with provider switches paused; individual enable persists; pause all and audit',
  );
  process.env.IA_SETTLEMENT = 'pilot';
  assert.equal((await saveMode({ action: 'pause', confirmed: true })).status, 409);
  assert.equal((await dashboard()).configuration, 'server');
  check('server-managed pilot cannot be changed using verification settings');
  assert.equal((await call(pathA, null, { staff: 'yes' })).status, 403);
  assert.equal(
    (await call(pathA + '/worker', { id: 'fast', enabled: true }, { origin: 'https://wrong.invalid' }))
      .status,
    403,
  );
  assert.equal((await toggle(true)).status, 200);
  await w.claim(pool, fast);
  check('owner only, cross-origin rejection, enable and heartbeat');
  const j = { provider: 'fast', ref: 'Test-1', service: 'data' },
    norm = (b, h = 200) => p.normalize(j, h, b);
  assert.equal(norm(win(j.ref)).state, 'delivered');
  assert.equal(norm(fail(j.ref)).state, 'failed');
  assert.equal(norm(fail('other')).state, 'review');
  assert.equal(norm({ ...fail(j.ref), status: 'success' }).state, 'review');
  assert.notEqual(norm({ status: 'failed' }).state, 'failed');
  check('2FAST envelopes, mismatch, no receipt and contradictory outer status');
  for (const status of ['pending', 'processing']) assert.equal(norm({ status }).state, 'retry');
  for (const h of [0, 404, 408, 429, 500, 503]) assert.equal(norm({}, h).state, 'retry');
  for (const h of [401, 403]) assert.equal(norm(fail(j.ref), h).state, 'review');
  check('pending, processing, not found, throttling, timeout, server and auth');
  const a = { provider: '247', ref: 'txn_12345', service: 'electricity' },
    b = { status: 'success', Status: 'successful', 'request-id': a.ref, token: 'TEST_DO_NOT_STORE' };
  assert.equal(p.normalize(a, 200, b).state, 'delivered');
  assert(!JSON.stringify(p.evidence(a, 200, b)).includes('TEST_DO_NOT_STORE'));
  assert.equal(
    p.normalize(a, 200, { ...b, status: 'fail', Status: 'failed', response: 'SERVER ERROR' }).state,
    'retry',
  );
  assert.equal(p.normalize(a, 200, { ...b, status: 'fail', Status: 'failed' }).state, 'review');
  check('247 paired status, token redaction, unconfirmed failure and server error');
  for (const q of [j, a]) {
    let seen;
    const r = await p.lookup(q, async (url, opt) => {
      seen = { url: String(url), opt };
      return new Response(JSON.stringify(q === a ? b : win(j.ref)));
    });
    assert.equal(r.http, 200);
    assert.equal(
      seen.url,
      q === a
        ? 'https://247api.com.ng/api/transaction/txn_12345'
        : 'https://2fast.com.ng/api/transaction-history',
    );
    assert.equal(seen.opt.headers.Authorization, q === a ? 'Token test' : 'Bearer test-key');
    assert.equal(seen.opt.body, q === a ? undefined : '{"reference":"Test-1"}');
    assert.equal(seen.opt.redirect, 'error');
  }
  check('fixed GET Token and POST Bearer request construction, no redirects');
  const balance = async () => Number((await one('select balance from users')).balance);
  await sql(
    `insert into api247_data_plans values(38,1,null,'012931','2.0GB (Gifting +2mins free call+YouTube 2.2GB) (30 days)','VTU 3',269,315,305,true)`,
  );
  const startFunds = await balance();
  for (const path of ['/web/purchase', '/api']) {
    const response = await call(path, {
      phone: '08000000000',
      data_plan: 38,
      requestId: 'plan-hold',
      request_id: 'plan-hold',
    });
    assert.equal(response.status, 409, await response.text());
  }
  assert(!buy);
  assert.equal(await balance(), startFunds);
  assert.equal((await sql('select * from api_transactions')).rowCount, 0);
  assert.equal((await sql('select * from transactions')).rowCount, 2);
  assert(
    !s.eligiblePlan({
      id: 38,
      network_id: 1,
      data_plan: '012931',
      provider_price: 269,
      volume: '2.0GB',
    }),
  );
  assert(
    !s.eligiblePlan({ id: 39, network_id: 1, data_plan: '012931', provider_price: 269, volume: '2GB' }),
  );
  check(
    'plan 38 blocked before web/API debit or dispatch; code remains held after guessed volume or recataloguing',
  );
  let number = 0;
  const order = async (source = 'web') => {
    const ref = 'test-' + ++number;
    const before = await balance();
    const resp = await call('/' + source + (source === 'web' ? '/purchase' : ''), {
      phone: '08000000000',
      data_plan: 1,
      requestId: ref,
      request_id: ref,
    });
    const body = await resp.json();
    assert(body.success, JSON.stringify(body));
    const x = await one('select * from ia_settle.jobs where client_ref=$1', [ref]);
    assert(x?.bound);
    assert.equal(x.ref, buy.request_id);
    assert.equal(before - (await balance()), source === 'web' ? 315 : 300);
    return x;
  };
  const job = (x) => one('select * from ia_settle.jobs where client_ref=$1', [x.client_ref]);
  const ready = async (x) => {
    await sql("update ia_settle.controls set due=now(),heartbeat=now() where name='fast'");
    await sql('update ia_settle.jobs set due=now() where client_ref=$1', [x.client_ref]);
  };
  const claim = async (x) => {
    await ready(x);
    const y = await w.claim(pool, fast);
    assert.equal(y?.ref, x.ref);
    return y;
  };
  const finish = (x, fn) => w.finish(pool, x, { http: 200, b: fn(x.ref) });
  const run = async (x, fn) => finish(await claim(x), fn);
  if (process.env.FINANCE_TEST) {
    delete process.env.IA_SETTLEMENT;
    delete process.env.IA_SINGLE_WRITER;
    delete process.env.IA_REVIEWED_TRIGGER_SET;
    delete process.env.IA_DATA_ROUTES;
    const fpost = (body, h) => call(pathA + '/finance', body, h),
      readMoney = async () => (await dashboard()).money;
    const saving = (rev, refunds = ['fast']) => ({
      action: 'save',
      rev,
      routes: ['fast:budget'],
      refunds,
      isolated: true,
      singleWriter: true,
      reviewed: true,
      confirm: refunds.length ? 'ENABLE REFUNDS' : 'ENABLE SETTLEMENT',
    });
    const valid = saving('new');
    assert.equal((await readMoney()).blocked, '');
    assert.equal((await fpost(valid, { staff: 'yes' })).status, 403);
    assert.equal((await fpost(valid, { origin: 'https://wrong.invalid' })).status, 403);
    for (const bad of [
      { confirm: 'yes' },
      { singleWriter: false },
      { isolated: false },
      { reviewed: false },
      { routes: ['fast:airtime'] },
      { refunds: ['vtu'] },
      { routes: ['fast:budget', 'vtu:api-data'] },
      { amount: 1000 },
      { routes: ['__proto__'] },
      { refunds: ['fast', 'fast'] },
    ])
      assert.equal((await fpost({ ...valid, ...bad })).status, 409);
    check(
      'finance API blocks staff, cross-origin, unsupported routes, extra fields and incomplete attestation',
    );
    await sql("update ia_settle.controls set heartbeat=null where name='fast'");
    assert.equal((await fpost(valid)).status, 409);
    await w.claim(pool, fast);
    process.env.IA_REVIEWED_TRIGGER_SET = 'wrong';
    assert.equal((await fpost(valid)).status, 409);
    delete process.env.IA_REVIEWED_TRIGGER_SET;
    assert.equal((await readMoney()).rev, 'new');
    check('no grant without live worker and reviewed transaction trigger set');
    if (process.env.CHROME) {
      browser = await require('playwright').chromium.launch({
        executablePath: process.env.CHROME,
        args: [
          '--no-sandbox',
          '--single-process',
          '--no-zygote',
          '--disable-software-rasterizer',
          '--disable-dev-shm-usage',
          '--disable-gpu',
        ],
      });
      const page = await browser.newPage({ viewport: { width: 1360, height: 1060 } });
      page.setDefaultTimeout(7000);
      page.on('pageerror', (e) => console.error('Browser', e.message));
      await page.goto(base + '/admin/settlement', { waitUntil: 'domcontentloaded' });
      await page.click('#finance');
      await page.check('[name=settle]');
      await page.check('[value="fast:budget"]');
      await page.check('[name=refunds]');
      await page.check('[name=allow-fast]');
      await page.screenshot({ path: 'Reports/Refund-settings.png', animations: 'disabled' });
      await page.setViewportSize({ width: 390, height: 844 });
      assert(
        await page.evaluate(
          () =>
            document.body.scrollWidth <= innerWidth &&
            document.querySelector('.money-modal').scrollWidth <= innerWidth,
        ),
      );
      await page.click('[data-review]');
      for (const k of ['isolated', 'singleWriter', 'reviewed']) await page.check('[name=' + k + ']');
      await page.fill('[name=confirm]', 'ENABLE REFUNDS');
      await page.click('form.stack button.primary');
      await page.waitForSelector('#setup :text("New routes saved")');
      await cfgMode.boot(pool);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#signal :text("Selected routes")');
      await page.click('#finance');
      await page.waitForSelector('[data-stop="stop-refunds"]');
      await page.screenshot({ path: 'Reports/Refund-mobile.png', animations: 'disabled' });
      await browser.close();
      browser = null;
      check('Chromium desktop and mobile: save approval, restart status and live refund indicator');
    } else {
      assert.equal((await fpost(valid)).status, 200);
      await cfgMode.boot(pool);
    }
    assert(s.pilot() && s.owns('VTU 3') && !s.owns('VTU 2'));
    assert((await dashboard()).refunds);
    const original = await readMoney();
    assert.equal((await fpost(valid)).status, 409);
    const hidden = JSON.stringify(await dashboard());
    assert(
      !hidden.includes(p.account('fast')) &&
        !hidden.includes('refundGrant') &&
        !hidden.includes('settings:finance:v1'),
    );
    check(
      'saved ownership loads without environment gates; stale revision refused; private account not returned',
    );
    const before = await balance();
    const live = await order('api');
    assert(live.bound.refundGrant);
    await run(live, fail);
    assert.equal((await job(live)).state, 'waiting');
    const matureNow = async (x) =>
      sql("update ia_settle.jobs set first_failure=now()-interval '11 minutes' where client_ref=$1", [
        x.client_ref,
      ]);
    await matureNow(live);
    const second = await claim(live);
    await Promise.all([finish(second, fail), finish(second, fail)]);
    assert.equal(await balance(), before);
    assert.equal((await job(live)).state, 'refunded');
    assert.equal((await sql('select * from ia_settle.returns')).rowCount, 1);
    check('admin-enabled API refund posts original debit only once after two confirmed declines');
    const web = await order();
    await run(web, fail);
    await matureNow(web);
    const inflight = await claim(web);
    const beforeStop = await balance();
    assert.equal((await fpost({ action: 'stop-refunds', rev: original.rev })).status, 200);
    assert(!(await dashboard()).refunds);
    const notEligible = await order('api');
    assert(!notEligible.bound.refundGrant);
    assert.equal((await fpost(saving((await readMoney()).rev))).status, 200);
    await finish(inflight, fail);
    assert.equal((await job(web)).reason, 'refund_gate_closed');
    await run(notEligible, fail);
    assert.equal((await job(notEligible)).reason, 'refund_gate_closed');
    assert.equal(await balance(), beforeStop - 300);
    check('revocation fences in-flight lookup across re-enable and cannot authorize an older debit');
    const delivered = await order('web');
    await run(delivered, win);
    assert.equal((await job(delivered)).state, 'complete');
    assert.equal((await toggle(false)).status, 200);
    assert(!(await readMoney()).workers.some((w) => w.approved));
    await toggle(true);
    await w.claim(pool, fast);
    assert(!(await dashboard()).refunds);
    check('managed success completes and provider pause revokes refund permission across restart');
    const race = saving((await readMoney()).rev);
    const results = await Promise.all([fpost(race), fpost(race)]);
    assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
    const stop = await order();
    const work = await claim(stop);
    assert.equal((await fpost({ action: 'stop-settlement', rev: (await readMoney()).rev })).status, 200);
    await finish(work, win);
    assert.equal((await job(stop)).reason, 'settlement_paused');
    const funds = await balance();
    const pausedOrder = await call('/web/purchase', {
      phone: '08000000000',
      data_plan: 1,
      requestId: 'blocked',
      request_id: 'blocked',
    });
    assert(!(await pausedOrder.json()).success);
    assert.equal(await balance(), funds);
    check('competing owner edits fenced; pause blocks new debit and in-flight settlement');
    const resume = saving((await readMoney()).rev);
    assert.equal((await fpost(resume)).status, 200);
    await sql("update ia_settle.controls set enabled=true,heartbeat=now() where name in ('247','vtu')");
    process.env.VTU_TOKEN = 'synthetic';
    assert.equal(
      (
        await fpost({
          ...saving((await readMoney()).rev),
          routes: ['fast:budget', 'vtu:api-cable', '247:web-airtime'],
          refunds: ['247', 'vtu'],
        })
      ).status,
      200,
    );
    assert((await readMoney()).pending);
    await cfgMode.boot(pool);
    const after = await readMoney();
    assert.deepEqual(
      after.workers.filter((w) => w.live).map((w) => w.id),
      ['247', 'vtu'],
    );
    assert(after.workers.find((w) => w.id === 'fast').approved === false);
    process.env.AIRTIME_DEFAULT_PROVIDER = 'split';
    const vtuMock = require('../App/API/utils/provider_vtu');
    vtuMock.variationsData = async () => ({ data: [{ variation_id: 'plan-x', price: 200 }] });
    vtuMock.airtime =
      vtuMock.data =
      vtuMock.tv =
      vtuMock.betting =
        async () => ({ status: 'processing' });
    const vtuWin = (ref) => ({ data: { request_id: ref, status: 'completed-api' } });
    const fakeFetch = async (url, opts) => {
      if (String(url).endsWith('/airtime')) return Response.json({ status: 'pending' });
      if (String(url).includes('/variations/tv'))
        return Response.json({ data: [{ variation_id: 'plan-x', price: 200 }] });
      throw Error('unapproved mock call');
    };
    require.cache[require.resolve('node-fetch')] = { exports: fakeFetch };
    require('../App/API/utils/provider_247').airtime = async () => ({ status: 'pending' });
    app.use((req, res, next) => {
      req.rates = {
        api_standard: 1,
        web_airtime: 2,
        api_air_mtn: 2,
        web_dstv: 1,
        api_dstv: 1,
        api_bet: 1,
      };
      next();
    });
    app.use('/air', require('../App/routes/airtime'));
    app.use('/tv', require('../App/routes/tv'));
    for (const service of ['airtime', 'data', 'cable', 'betting'])
      app.post('/test/' + service, require('../App/API/controllers/' + service).create);
    const take = async (ref, fn) => {
      const current = await one('select * from ia_settle.jobs where client_ref=$1', [ref]);
      assert(current?.bound, ref);
      await sql(`update ia_settle.jobs set due=now()-interval '2 days' where client_ref=$1`, [ref]);
      await sql(`update ia_settle.controls set due=now(),heartbeat=now() where name=$1`, [
        current.provider,
      ]);
      const work = await w.claim(pool, p.registry[current.provider]);
      assert.equal(work?.client_ref, ref);
      await w.finish(pool, work, { http: 200, b: fn(work.ref) });
      return job(work);
    };
    const ok247 = (ref) => ({ 'request-id': ref, status: 'success', Status: 'successful' });
    const no247 = (ref) => ({
      'request-id': ref,
      status: 'fail',
      Status: 'failed',
      response: 'TRANSACTION FAILED',
    });
    const mature = (ref) =>
      sql(`update ia_settle.jobs set first_failure=now()-interval '11 minutes' where client_ref=$1`, [
        ref,
      ]);

    for (const [path, ref, decline] of [
      ['/air', 'p6air', no247],
      ['/test/cable', 'p6cable', (id) => ({ data: { request_id: id, status: 'failed' } })],
    ]) {
      const wallet = await balance();
      const response = await call(path, {
        request_id: ref,
        service_id: path === '/air' ? 'mtn' : 'dstv',
        amount: 200,
        customer_id: '1234567890',
        phone: '08000000000',
        variation_id: 'plan-x',
      });
      assert.equal(response.status, 202, await response.text());
      const paid = await balance();
      assert(paid < wallet);
      const first = await take(ref, decline);
      assert.equal(first.reason, 'confirm_failure_again', first.reason);
      assert.equal(await balance(), paid);
      await mature(ref);
      const end = await take(ref, decline);
      assert.equal(end.state, 'refunded', end.reason);
      assert.equal(await balance(), wallet);
      check('admin grant: ' + ref + ' checkout, matched repeated failure and exact wallet return');
    }
    assert.equal((await sql('select * from ia_settle.returns')).rowCount, 3);
    const savedToken = process.env.VTU_TOKEN;
    process.env.VTU_TOKEN = 'rotated';
    assert(!(await readMoney()).workers.find((w) => w.id === 'vtu').live);
    process.env.VTU_TOKEN = savedToken;
    check('changed merchant credentials disable effective approval');
    assert.equal((await saveMode({ action: 'pause', confirmed: true })).status, 200);
    assert(!(await readMoney()).workers.some((w) => w.approved));
    check('independent 247 and VTU grants; global pause clears all approvals without deleting history');
    return;
  }
  let x = await order();
  await ready(x);
  const claims = (await Promise.all([w.claim(pool, fast), w.claim(pool, fast)])).filter(Boolean);
  assert.equal(claims.length, 1);
  await finish(claims[0], win);
  assert.equal((await job(x)).state, 'complete');
  assert.equal((await one('select status from referrals')).status, 'qualified');
  assert.equal((await sql('select * from public.notifications')).rowCount, 1);
  check(
    'actual web checkout, duplicate workers, delivered and referral qualified with legacy notification',
  );
  x = await order('api');
  assert.notEqual(x.client_ref, x.ref);
  await run(x, fail);
  assert.equal((await job(x)).reason, 'refund_gate_closed');
  check('actual API checkout + derived upstream ID, disabled refund gate');
  process.env.IA_FAST_REFUNDS = 'verified';
  const before = await balance();
  x = await order('api');
  await run(x, fail);
  assert.equal((await job(x)).state, 'waiting');
  assert.equal(await balance(), before - 300);
  await sql("update ia_settle.jobs set first_failure=now()-interval '11 minutes' where client_ref=$1", [
    x.client_ref,
  ]);
  const second = await claim(x);
  await Promise.all([finish(second, fail), finish(second, fail)]);
  assert.equal((await job(x)).state, 'refunded');
  assert.equal(await balance(), before);
  assert.equal((await sql('select * from ia_settle.returns')).rowCount, 1);
  assert.equal((await sql('select * from webhook_outbox')).rowCount, 1);
  assert.equal(
    (await one('select status from api_transactions where id=$1', [x.origin_id])).status,
    'refunded-api',
  );
  check('two separated declines, discounted principal once, mirror, atomic API event, duplicate finish');
  x = await order();
  await run(x, fail);
  await sql("update ia_settle.jobs set first_failure=now()-interval '11 minutes' where client_ref=$1", [
    x.client_ref,
  ]);
  const initial = await balance();
  await sql("alter table transactions add constraint abort_test check(type<>'data_refund')");
  await run(x, fail);
  assert.equal((await job(x)).reason, 'settlement_error');
  assert.equal(await balance(), initial);
  assert.equal((await sql('select * from ia_settle.returns')).rowCount, 1);
  check('forced failure after wallet UPDATE rolls back refund marker and balance');
  const action = async (x, action) =>
    call(pathA + '/' + x.source + '/' + x.origin_id, { action, reason: 'Verified fixture' });
  assert.equal((await action(x, 'retry')).status, 200);
  await run(x, fail);
  assert.equal((await job(x)).state, 'waiting');
  await sql("update ia_settle.jobs set first_failure=now()-interval '11 minutes' where client_ref=$1", [
    x.client_ref,
  ]);
  await sql('alter table transactions drop constraint abort_test');
  await run(x, fail);
  assert.equal(await balance(), initial + 315);
  check('owner retry requires fresh evidence, web credit recorded');
  x = await order();
  const stale = await claim(x);
  await sql("update ia_settle.jobs set expires=now()-interval '1 minute' where state='checking'");
  const fresh = await claim(x);
  await finish(stale, fail);
  assert.equal((await job(x)).lease, fresh.lease);
  await finish(fresh, win);
  assert.equal((await job(x)).state, 'complete');
  check('expired lease recovery and old writer fenced');
  x = await order();
  const work = await claim(x);
  await sql("update transactions set status='SUCCESS' where ia_settle_id=$1", [x.origin_id]);
  await finish(work, fail);
  assert.equal((await job(x)).state, 'closed');
  check('concurrent success cannot be refunded');
  x = await order();
  await sql('update transactions set balance_after=balance_after+1 where ia_settle_id=$1', [x.origin_id]);
  await run(x, win);
  assert.equal((await job(x)).reason, 'changed_debit');
  check('changed debit proof rejected');
  x = await order('api');
  await run(x, (r) => {
    const b = fail(r);
    b.data.beneficiary = '08000000001';
    return b;
  });
  assert.equal((await job(x)).reason, 'receipt_or_scope_unverified');
  check('recipient mismatch blocked');
  x = await order();
  await w.finish(pool, await claim(x), { http: 404 });
  assert.equal((await job(x)).state, 'waiting');
  await sql('update ia_settle.jobs set tries=11 where client_ref=$1', [x.client_ref]);
  await w.finish(pool, await claim(x), { http: 404 });
  assert.equal((await job(x)).state, 'review');
  check('not found delayed, bounded and escalated without a refund');
  x = await order();
  const paused = await claim(x);
  await toggle(false);
  await finish(paused, win);
  assert.equal((await job(x)).reason, 'paused');
  assert(!(await w.claim(pool, fast)));
  await toggle(true);
  check('pause fences in-flight write');
  await sql(
    "insert into transactions(uid,request_id,provider,type,status,created_at) values ('tester','old','JO','data','PROCESSING',now()-interval '6 months'),('tester','old2','vtu','tv','pending',now()),('tester','old3','naijaresultpins','exampin','processing',now()),('tester','old4','VTU 4','data','processing',now())",
  );
  await s.scan(pool, 'web');
  await s.scan(pool, 'api');
  const both = (await (await call(pathA + '?status=held')).json()).orders;
  assert.equal(both.length, 2);
  assert.notEqual(both[0].origin_id, both[1].origin_id);
  for (const r of both) {
    assert.equal(r.state, 'review');
    assert.equal(r.reason, 'shared_legacy_id');
    const info = await (await call(pathA + '/web/' + r.origin_id)).json();
    assert.equal(info.order.client_ref, r.client_ref);
    assert(info.held && !info.lookup && !info.retry);
    assert.equal((await action(r, 'lookup')).status, 409);
    assert.equal((await action(r, 'retry')).status, 409);
    assert.equal(await s.nudge(pool, 'web', r.origin_id), 'manual_review');
  }
  assert.equal((await action(both[0], 'review')).status, 200);
  assert.equal((await call(pathA + '/web/510')).status, 409);
  assert.deepEqual(await beforeRows(), historical);
  check(
    'shared legacy ID: two independent review records; stale URL, lookup, retry and user nudges fenced',
  );
  assert.equal((await job({ client_ref: 'old' })).state, 'review');
  assert.equal((await job({ client_ref: 'old2' })).provider, 'vtu');
  assert.equal((await job({ client_ref: 'old3' })).provider, 'exam');
  assert.equal((await job({ client_ref: 'old4' })).provider, 'rbs');
  assert.equal((await sql("select * from ia_settle.jobs where service like '%api_debit'")).rowCount, 0);
  check('historical indexing, specialty routes and no API mirror duplication');
  await sql(
    `insert into transactions(uid,request_id,transaction_ref,type,status,balance_before,balance_after,message) values('tester','example-adjustment','power-a','adjustment','posted',250,300,'DO-NOT-EXPOSE'),('unrelated','another','power-a','adjustment','posted',250,300,'DO-NOT-EXPOSE')`,
  );
  for (const r of both) {
    const info = await (await call(pathA + '/web/' + r.origin_id)).json();
    assert.equal(info.evidence.rows.length, r.client_ref === 'power-a' ? 2 : 1);
    assert.equal(info.evidence.rows[0].direction, 'decrease');
    if (r.client_ref === 'power-a') assert(info.evidence.rows[1].equal_opposite);
    assert(!JSON.stringify(info).includes('DO-NOT-EXPOSE'));
  }
  assert.deepEqual(await beforeRows(), historical);
  check('related-entry evidence scoped to the individual request and account, raw messages excluded');
  const list = await (await call(pathA + '?status=returns')).json();
  assert.equal(list.orders.length, 2);
  assert(!JSON.stringify(list).includes('08000000000'));
  check('automatic return filter, no beneficiary in list');
  const specialty = get('native');
  let runs = 0;
  await sql("update ia_settle.controls set enabled=true where name='power'");
  await Promise.all(
    [1, 2, 3].map(() =>
      specialty.run(pool, 'power', async () => {
        runs++;
        await sql('select pg_sleep(0.03)');
      }),
    ),
  );
  assert.equal(runs, 1);
  check('native specialty batch lock across three schedulers');
  await sql(
    `create table smm_orders(id int,uid text,request_id text,status text,provider_order_id text,amount_ngn numeric,link text);insert into smm_orders values(1,'tester','SOCIAL','partial','upstream',35,'PRIVATE');`,
  );
  const specialtyRows = await (await call(pathA + '/special?key=social')).json();
  assert.equal(specialtyRows.rows[0].upstream, 'upstream');
  assert(!JSON.stringify(specialtyRows).includes('PRIVATE'));
  assert((await (await call(pathA + '/special?key=giftAir')).json()).missing);
  check('specialty ledger allowlist, redaction and absent table handling');
  assert.equal(
    s.identity({ service: 'electricity', source: 'api', vendor: 'vtu', settlement: 'webhook' }).provider,
    'autosync',
  );
  assert.equal(
    s.identity({
      service: 'airtime',
      source: 'api',
      vendor: 'VTU 3',
      chain: '["VTU 3","VTU 1"]',
      alt: 'ref',
    }).ref,
    null,
  );
  assert.equal(
    s.identity({ service: 'airtime', source: 'api', vendor: 'VTU 3', chain: '["VTU 3"]', alt: 'ref' })
      .ref,
    'ref',
  );
  assert.equal(
    s.identity({ service: 'airtime', source: 'web', vendor: 'VTU 3', chain: '["VTU 3"]' }).provider,
    'contract',
  );
  check('AutoSync alias, airtime attempt evidence and legacy contract separation');
  assert(
    s.withdrawal({ status: 'pending', amount: 100, fee: 5, balance_before: 150, balance_after: 45 }),
  );
  assert(
    !s.withdrawal({ status: 'success', amount: 100, fee: 5, balance_before: 150, balance_after: 45 }),
  );
  assert(
    !s.withdrawal({ status: 'pending', amount: 100, fee: 5, balance_before: 150, balance_after: 50 }),
  );
  check('withdrawal terminal and fee-inclusive proof guard');
  const apiOps = require('../App/API/controllers/_createOrder');
  const held = await order('api');
  await assert.rejects(apiOps.refund('tester', held.client_ref), /Bound order/);
  check('legacy API credit cannot override bound settlement');
  await sql(`alter table api_transactions add column requery_attempts int default 0,add column last_requery_at timestamptz;
 insert into api_transactions(service_id,product_name,uid,category,request_id,status,meta_data,amount_charged,amount) values('test','power','tester','electricity','PWR','completed-api','{"provider":"vtu","provider_request_id":"pwr-ref","meter_type":"prepaid"}',100,100);
 insert into transactions(uid,type,request_id,status,amount) values('tester','electricity_api_debit','PWR','completed-api',100);
 insert into api_transactions(service_id,product_name,uid,category,request_id,status,meta_data,requery_attempts,amount_charged,amount) values('test','power','tester','electricity','STALE','processing-api','{"provider":"vtu","provider_request_id":"no-ref","meter_type":"prepaid"}',290,100,100)`);
  const mockToken = '00000000000000000000';
  let calls = 0;
  stub('API/utils/provider_vtu', {
    requery: async (ref) => {
      calls++;
      assert.equal(ref, 'pwr-ref');
      return {
        data: { status: 'completed-api', request_id: ref, meta_data: { electricity_token: mockToken } },
      };
    },
  });
  const power = require('../App/API/controllers/electricity');
  const old = await balance();
  await power.runApiRequeryWorker();
  assert.equal(calls, 1);
  assert.equal(
    (await one("select token from transactions where request_id='PWR'")).token.replaceAll(' ', ''),
    mockToken,
  );
  assert.equal(await balance(), old);
  assert.equal(
    (await one("select status from api_transactions where request_id='STALE'")).status,
    'processing-api',
  );
  assert(
    !(await one('select details::text from ia_settle.events where details::text like $1', [
      '%' + mockToken + '%',
    ])),
  );
  check(
    'legacy power token recovered on completed order, exhausted attempt never refunded, no token in event',
  );
  x = await order();
  const manual = await claim(x);
  await w.finish(pool, manual, { http: 401 });
  assert.equal((await action(x, 'lookup')).status, 200);
  await run(x, win);
  assert.equal((await job(x)).state, 'review');
  assert.equal(
    (await one('select status from transactions where ia_settle_id=$1', [x.origin_id])).status,
    'PROCESSING',
  );
  check('manual lookup cannot settle a bound order');
  const disabled = await toggle(false);
  assert.equal(disabled.status, 200);
  let prior = await balance();
  const block = await call('/web/purchase', {
    data_plan: 1,
    phone: '08000000000',
    requestId: 'blocked',
  });
  assert(block.status >= 400);
  assert.equal(await balance(), prior);
  await toggle(true);
  check('paused route refuses checkout without committing debit');
  const oldFunds = await balance();
  x = await order('api');
  await run(x, fail);
  await sql("update ia_settle.jobs set first_failure=now()-interval '11 minutes' where client_ref=$1", [
    x.client_ref,
  ]);
  const crash = await claim(x);
  const victim = await pool.connect();
  victim.on('error', () => {});
  await victim.query('BEGIN');
  const locked = await s.get(victim, crash, true);
  assert.equal(
    await get('settle').apply(victim, crash, locked, { state: 'failed', reason: 'test' }),
    'refunded',
  );
  await sql('select pg_terminate_backend($1,5000)', [victim.processID]);
  victim.release(true);
  assert.equal(await balance(), oldFunds - 300);
  assert(
    !(await one('select * from ia_settle.returns where source=$1 and origin_id=$2', [
      x.source,
      x.origin_id,
    ])),
  );
  await sql("update ia_settle.jobs set expires=now()-interval '1 minute' where state='checking'");
  await run(x, fail);
  assert.equal(await balance(), oldFunds);
  assert.equal((await job(x)).state, 'refunded');
  check('terminated PostgreSQL session before COMMIT; restart recovers and refunds once');
  const gate = await call(pathA + '?status=returns');
  assert.equal((await gate.json()).orders.length, 3);
  x = await order();
  const t = await claim(x);
  process.env.TWOFAST_API_KEY = 'other-test-key';
  let sent = 0;
  const denied = await p.lookup(t, () => {
    sent++;
  });
  assert.equal(denied.issue, 'account_changed');
  assert.equal(sent, 0);
  await w.finish(pool, t, denied);
  process.env.TWOFAST_API_KEY = 'test-key';
  check('merchant credential change blocks lookup before HTTP');
  x = await order('api');
  await run(x, win);
  assert.equal((await job(x)).state, 'complete');
  assert.equal(
    (await one('select status from transactions where request_id=$1', [x.client_ref])).status,
    'completed-api',
  );
  assert.equal(await apiOps.updateStatus('tester', x.client_ref, 'processing-api', {}), null);
  check('API success synchronizes mirror, blocks stale processing overwrite');
  const changed = await order();
  const activeWork = await claim(changed);
  const oldAmount = await balance();
  await sql(
    `insert into transactions(id,uid,request_id,type,status) select id,'other','collision-after-claim','electricity','pending' from transactions where ia_settle_id=$1`,
    [changed.origin_id],
  );
  await finish(activeWork, win);
  assert.equal((await job(changed)).state, 'review');
  assert.equal(await balance(), oldAmount);
  assert.equal(
    (await one('select status from transactions where ia_settle_id=$1', [changed.origin_id])).status,
    'PROCESSING',
  );
  check('collision introduced after provider claim blocks the in-flight settlement');
  const ownership = get('ownership');
  await sql(
    `insert into transactions(uid,request_id,type,amount,amount_charged,status) values ('other','multi','data',100,'N/A','processing'),('other','multi','airtime',50,'0','processing')`,
  );
  const bad = await (await call(pathA + '?q=multi')).json();
  assert.equal(bad.orders.length, 2);
  assert.equal(bad.orders.find((o) => o.service === 'data').amount, null);
  assert.equal(+bad.orders.find((o) => o.service === 'airtime').amount, 0);
  check('malformed text does not abort listing; explicit zero is not a debit');
  x = await order('api');
  await sql(
    `insert into transactions(uid,request_id,transaction_ref,type,status,amount) values('another',$1,$1,'data_api_debit','processing-api',300);`,
    [x.client_ref],
  );
  await sql(
    `insert into api_transactions(uid,request_id,service_id,product_name,category,status,amount) values('another',$1,'s','d','data','processing-api','300')`,
    [x.client_ref],
  );
  await run(x, win);
  assert.equal((await job(x)).state, 'complete');
  assert.equal(
    (await one("select status from transactions where uid='another'")).status,
    'processing-api',
  );
  assert.equal(
    (await one("select status from api_transactions where uid='another'")).status,
    'processing-api',
  );
  check('same client reference across different accounts stays isolated');
  x = await order('api');
  await sql(
    `insert into transactions(uid,request_id,transaction_ref,type,status,amount) values('tester',$1,$1,'data_api_credit','refunded-api',300)`,
    [x.client_ref],
  );
  await run(x, win);
  assert.equal((await job(x)).reason, 'ledger_conflict');
  check('prior credit on same UID and request blocks settlement');
  x = await order();
  await sql(
    `insert into cafe_ops.air_watch(reference,channel,uid,request,provider,state) values($1,'web','tester',$1,'VTU 3','pending')`,
    [x.ref],
  );
  await ready(x);
  assert.equal(await w.claim(pool, fast), undefined);
  assert.equal((await job(x)).reason, 'legacy_air_journal');
  check('air_watch collision quarantined before any provider lookup');
  x = await order();
  const busy = await claim(x);
  await sql("insert into cafe_ops.dp_orders values($1,'web',$1,'tester','{}')", [x.ref]);
  await finish(busy, win);
  assert.equal((await job(x)).reason, 'legacy_data_journal');
  check('legacy data order discovered after lookup blocks settlement');
  assert.equal((await one('select count(*) from cafe_ops.dp_orders')).count, '1');
  await sql("insert into cafe_ops.gift_claims_v4 values('test','gift-order','sending',null)");
  const b0 = await balance();
  const rejected = await call('/web/purchase', {
    requestId: 'gift-order',
    phone: '08000000000',
    data_plan: 1,
  });
  assert(rejected.status >= 400);
  assert.equal(await balance(), b0);
  check('gift claim reference prevents pilot debit and dispatch');
  const crypto = require('node:crypto');
  process.env.EPINS_KEY = crypto.randomBytes(32).toString('hex');
  const pin = 'TEST-ONLY-NOT-REAL',
    iv = crypto.randomBytes(12),
    enc = crypto.createCipheriv('aes-256-gcm', Buffer.from(process.env.EPINS_KEY, 'hex'), iv),
    sealed = Buffer.concat([enc.update(JSON.stringify([{ pin, serial_no: 's-1' }])), enc.final()]);
  const rec = [sealed, iv, enc.getAuthTag()].map((a) => a.toString('base64'));
  await sql(
    `insert into cafe_ops.exam_orders_v1 values('exam-1','tester','web','client-1','1','EXAM',1,250,290,'review','provider-1',$1,'Storing cards',now()-interval '2 minutes')`,
    [JSON.stringify(rec)],
  );
  await sql(
    `insert into transactions(uid,request_id,type,status,amount,amount_charged,balance_before,balance_after) values ('tester','exam-1','exampin','processing',290,'290.00',1000,710),('tester','exam-1','airtime','pending',290,'290',710,420)`,
  );
  const exam = require('../App/routes/exampins');
  await exam.retryStorage('exam-1');
  await assert.rejects(exam.retryStorage('exam-1'));
  const voucher = await one('select * from epin_vouchers');
  assert.equal(+voucher.amount, 290);
  assert(voucher.voucher_code && !voucher.voucher_code.includes(pin));
  assert(voucher.pin_cipher && !voucher.pin_cipher.toString().includes(pin));
  assert.equal(await balance(), b0);
  assert.equal(
    (await one("select status from transactions where type='airtime' and request_id='exam-1'")).status,
    'pending',
  );
  check('encrypted exam recovery fills required columns once without touching sibling transaction');
  // Central 04 tests: fixtures only, NOT examples of undocumented live responses.
  process.env.IA_DATA_ROUTES = 'fast,247';
  process.env.IA_247_REFUNDS = 'verified';
  process.env.IA_SERVICE_ROUTES =
    'web-airtime:vtu,api-airtime:vtu,web-airtime:247,api-airtime:247,api-data:vtu,api-cable:vtu,api-betting:vtu,web-tv:vtu';
  process.env.AIRTIME_DEFAULT_PROVIDER = 'split';
  process.env.VTU_TOKEN = 'test-only';
  await sql(
    `update ia_settle.controls set enabled=true,heartbeat=now() where name in ('247','vtu');insert into api247_data_plans values(2,2,'1.5GB','16','Test 247','VTU 2',269,315,305,true)`,
  );
  let posts = 0;
  require('../App/API/utils/provider_registry').getProvider('VTU 2').buyData = async (args) => {
    posts++;
    return {
      status: 'pending',
      Status: 'processing',
      response: 'Laplace',
      'request-id': args.request_id,
    };
  };
  const take = async (ref, fn) => {
    const current = await one('select * from ia_settle.jobs where client_ref=$1', [ref]);
    assert(current?.bound, ref);
    await sql(`update ia_settle.jobs set due=now()-interval '2 days' where client_ref=$1`, [ref]);
    await sql(`update ia_settle.controls set due=now(),heartbeat=now() where name=$1`, [
      current.provider,
    ]);
    const work = await w.claim(pool, p.registry[current.provider]);
    assert.equal(work?.client_ref, ref);
    await w.finish(pool, work, { http: 200, b: fn(work.ref) });
    return job(work);
  };
  const ok247 = (ref) => ({ 'request-id': ref, status: 'success', Status: 'successful' });
  const no247 = (ref) => ({
    'request-id': ref,
    status: 'fail',
    Status: 'failed',
    response: 'TRANSACTION FAILED',
  });
  const mature = (ref) =>
    sql(`update ia_settle.jobs set first_failure=now()-interval '11 minutes' where client_ref=$1`, [ref]);
  for (const [route, ref] of [
    ['/web/purchase', 'web247'],
    ['/api', 'api247'],
  ]) {
    const res = await call(route, {
      requestId: ref,
      request_id: ref,
      data_plan: 2,
      phone: '08000000000',
    });
    assert(res.ok, await res.text());
  }
  const postFunds = await balance();
  assert.equal(posts, 2);
  assert.equal(
    (
      await take('web247', (r) => ({
        ...no247(r),
        response: 'SERVER ERROR. This provider system returned a server error.',
      }))
    ).state,
    'waiting',
  );
  assert.equal(
    (
      await take('web247', (r) => ({
        'request-id': r,
        status: 'pending',
        Status: 'processing',
        response: 'Laplace',
      }))
    ).state,
    'waiting',
  );
  assert.equal((await take('web247', ok247)).state, 'complete');
  assert.equal(await balance(), postFunds);
  check('247 actual web purchase: server error, Laplace, then matched success; no buy replay');
  assert.equal((await take('api247', no247)).reason, 'confirm_failure_again');
  await mature('api247');
  assert.equal((await take('api247', no247)).state, 'refunded');
  assert.equal(await balance(), postFunds + 300);
  assert.equal(posts, 2);
  check(
    '247 actual API purchase: paired exact failure twice; returned discounted charge, not provider cost',
  );
  assert.notEqual(
    p.normalize({ provider: '247', ref: 'abc' }, 200, {
      ...no247('abc'),
      api_response: 'Gifted successfully',
    }).state,
    'failed',
  );
  assert.notEqual(
    p.normalize({ provider: '247', ref: 'abc' }, 200, { ...no247('wrong') }).state,
    'failed',
  );
  check('contradictory failure and wrong echoed reference cannot authorize refunds');
  const priorAbsence = await balance();
  const absentOrder = await order();
  // Explicitly synthetic unit contract to exercise the disabled-by-default confirmation path.
  const negative = (ref) => ({
    status: 'error',
    message: 'TEST ONLY: transaction not found',
    data: { reference: ref },
  });
  assert.equal((await take(absentOrder.client_ref, negative)).absence_count, 0);
  process.env.IA_FINAL_ABSENCE = JSON.stringify({
    fast: { data: { body: negative('$REF'), minutes: 60, account: p.account('fast') } },
  });
  assert.equal((await take(absentOrder.client_ref, negative)).absence_count, 1);
  assert.equal((await take(absentOrder.client_ref, negative)).absence_count, 1);
  assert.equal(
    (await take(absentOrder.client_ref, (r) => ({ ...negative(r), message: 'SERVER ERROR' })))
      .absence_count,
    0,
  );
  assert.equal((await take(absentOrder.client_ref, negative)).absence_count, 1);
  for (let i = 2; i <= 3; i++) {
    await sql(
      `update ia_settle.jobs set absence_last=now()-interval '12 minutes',absence_first=now()-interval '70 minutes' where client_ref=$1`,
      [absentOrder.client_ref],
    );
    const settled = await take(absentOrder.client_ref, negative);
    assert.equal(settled.absence_count, i);
    assert.equal(settled.state, i === 3 ? 'refunded' : 'waiting');
  }
  delete process.env.IA_FINAL_ABSENCE;
  assert.equal(await balance(), priorAbsence);
  check(
    'synthetic approved absence: spaced checks, finality wait, error resets streak; default never pays',
  );
  const vtuMock = require('../App/API/utils/provider_vtu');
  vtuMock.variationsData = async () => ({ data: [{ variation_id: 'plan-x', price: 200 }] });
  vtuMock.airtime = vtuMock.data = vtuMock.tv = vtuMock.betting = async () => ({ status: 'processing' });
  const vtuWin = (ref) => ({ data: { request_id: ref, status: 'completed-api' } });
  const fakeFetch = async (url, opts) => {
    if (String(url).endsWith('/airtime')) return Response.json({ status: 'pending' });
    if (String(url).includes('/variations/tv'))
      return Response.json({ data: [{ variation_id: 'plan-x', price: 200 }] });
    throw Error('unapproved mock call');
  };
  require.cache[require.resolve('node-fetch')] = { exports: fakeFetch };
  require('../App/API/utils/provider_247').airtime = async () => ({ status: 'pending' });
  app.use((req, res, next) => {
    req.rates = { api_standard: 1, web_airtime: 2, api_air_mtn: 2, web_dstv: 1, api_dstv: 1, api_bet: 1 };
    next();
  });
  app.use('/air', require('../App/routes/airtime'));
  app.use('/tv', require('../App/routes/tv'));
  for (const service of ['airtime', 'data', 'cable', 'betting'])
    app.post('/test/' + service, require('../App/API/controllers/' + service).create);
  for (const [route, ref] of [
    ['/air', 'airweb'],
    ['/test/airtime', 'airapi'],
  ]) {
    const priorAir = await balance();
    const res = await call(route, {
      request_id: ref,
      phone: '08000000000',
      service_id: 'mtn',
      amount: 200,
    });
    assert.equal(res.status, 202, await res.text());
    assert.equal((await take(ref, no247)).state, 'waiting');
    await mature(ref);
    const end = await take(ref, no247);
    assert.equal(end.state, 'refunded', end.reason);
    assert.equal(await balance(), priorAir);
  }
  check('single-provider 247 web/API airtime: discount, locked debit, unique credit and terminal state');
  for (const [service, sid] of [
    ['data', 'mtn'],
    ['cable', 'dstv'],
  ]) {
    const ref = 'vtu-' + service;
    const res = await call('/test/' + service, {
      request_id: ref,
      service_id: sid,
      customer_id: '1234567890',
      phone: '08000000000',
      variation_id: 'plan-x',
      amount: 200,
    });
    assert.equal(res.status, 202, await res.text());
    const end = await take(ref, vtuWin);
    assert.equal(end.state, 'complete', end.reason);
  }
  check('VTU standard data and cable API checkouts settle on exact echoed completion');
  await sql('update users set pin=$1 where uid=$2', [await require('bcrypt').hash('1234', 4), 'tester']);
  const tv = await call('/tv/purchase', {
    service_id: 'dstv',
    customer_id: '1234567890',
    variation_id: 'plan-x',
    pin: '1234',
  });
  const tvResp = await tv.json();
  assert.equal(tv.status, 202, JSON.stringify(tvResp));
  const tvEnd = await take(tvResp.request_id, vtuWin);
  assert.equal(tvEnd.state, 'complete', tvEnd.reason);
  check('web TV debit committed before dispatch, central verification and settlement');
  await sql('update users set pin=null');
  const bettingResponse = await call('/test/betting', {
    request_id: 'b-test',
    service_id: 'Bet9ja',
    customer_id: '1234567890',
    amount: 200,
    skip_verify: 'true',
  });
  assert.equal(bettingResponse.status, 202, await bettingResponse.text());
  const betEnd = await take('b-test', vtuWin);
  assert.equal(betEnd.state, 'complete', betEnd.reason);
  check('betting API checkout and mirror settle on VTU requery');
  for (const [route, ref] of [
    ['/air', 'vtu-web-air'],
    ['/test/airtime', 'vtu-api-air'],
  ]) {
    const res = await call(route, {
      request_id: ref,
      service_id: 'mtn',
      phone: '08000000000',
      amount: 80,
    });
    assert.equal(res.status, 202, await res.text());
    if (route === '/air') {
      const before = await balance(),
        payload = { request_id: ref, status: 'success' };
      const signature = require('crypto')
        .createHmac('sha256', 'mock-only')
        .update(JSON.stringify(payload))
        .digest('hex');
      const cb = await call('/callback-test', payload, { 'X-Signature': signature });
      assert.equal(cb.status, 202, await cb.text());
      assert.equal(await balance(), before);
      assert((await job({ client_ref: ref })).positive);
    }
    const end = await take(ref, vtuWin);
    assert.equal(end.state, 'complete', end.reason);
  }
  check('VTU web/API airtime, signed positive callback becomes evidence without a second wallet writer');
  const dash = await (await call(pathA)).json();
  assert.equal(+dash.stats.refunded, 7);
  assert(+dash.stats.settled >= 6 && +dash.stats.attempts > 10);
  assert.equal((await (await call(pathA + '?status=settled')).json()).orders.length, +dash.stats.settled);
  check('admin totals separate verified settlements, attempts, queue, review and unique returns');
  await sql('update users set pin=null');
  const life = get('lifecycle');
  let passes = 0;
  life.register('Test service', 1000, async () => {
    passes++;
    await sql('select pg_sleep(0.02)');
  });
  const stamp = Date.now() + 5000;
  await Promise.all([life.tick(stamp), life.tick(stamp + 2000)]);
  assert.equal(passes, 1);
  assert.throws(() => life.register('Test service', 12, () => {}));
  check('single clock refuses duplicate registrations and overlapping runs');
  const long = await order();
  await sql('update ia_settle.jobs set tries=11 where client_ref=$1', [long.client_ref]);
  const pend = () => ({ status: 'pending' });
  assert.equal((await take(long.client_ref, pend)).state, 'waiting');
  assert.equal((await take(long.client_ref, pend)).state, 'waiting');
  check('processing continues past twelve attempts without a timeout credit');
  const preTrigger = await balance();
  x = await order();
  const late = await claim(x);
  await sql(
    `create or replace function cafe_ops.capture_status() returns trigger language plpgsql as $$ begin return new; end $$`,
  );
  await finish(late, win);
  assert.equal((await job(x)).reason, 'trigger_review_required');
  const report = await sql(read('../Database/00-Readiness.sql'));
  assert.equal(report.rowCount, 17);
  assert.equal(report.rows[13].result, await ownership.signature(pool));
  assert.equal(await balance(), preTrigger - 315);
  check('trigger version changed during verification: settlement blocked; readiness query tested');
  await sql(
    `create or replace function cafe_ops.capture_status() returns trigger language plpgsql as $$ begin if TG_OP='UPDATE' then update users set balance=balance+1 where uid=new.uid; end if; return new; end $$`,
  );
  process.env.IA_REVIEWED_TRIGGER_SET = await ownership.signature(pool);
  x = await order();
  const heldTrigger = await balance();
  await run(x, win);
  assert.equal((await job(x)).reason, 'settlement_error');
  assert.equal(await balance(), heldTrigger);
  assert.equal(
    (await one('select status from transactions where ia_settle_id=$1', [x.origin_id])).status,
    'PROCESSING',
  );
  check('simulated AFTER trigger changed wallet: status and extra credit both rolled back');
  const hookId = require.resolve('../App/API/utils/webhooks');
  delete require.cache[hookId];
  const hooks = require(hookId);
  await sql("update webhook_outbox set status='delivered'");
  await sql(
    `insert into webhook_outbox(uid,event,payload,status,attempts,next_attempt_at,created_at,updated_at,delivery_lease) values('tester','test','{}','delivering',0,now(),now(),now(),'older-owner'),('tester','test','{}','queued',0,now(),now(),now(),null)`,
  );
  const delivered = await Promise.all([hooks.drain(1), hooks.drain(1)]);
  assert.equal(delivered[0] + delivered[1], 1);
  assert.equal(
    (await one("select status from webhook_outbox where delivery_lease='older-owner'")).status,
    'delivering',
  );
  check('outbox overlapping claims with empty endpoint set; foreign lease untouched');
  const webPower = require('../App/routes/electricity');
  await sql(
    `insert into transactions(id,uid,request_id,type,status,provider,created_at) values(520,'tester','power-c','electricity','pending','autosync',now()-interval '3 days'),(520,'tester','power-d','electricity','refunded','autosync',now()-interval '3 days')`,
  );
  const checkFunds = await balance();
  const incoming = await webPower.applyAutoSyncWebhook(
    { id: 520, uid: 'tester', request_id: 'power-c', provider: 'autosync' },
    { status: 'failed', provider_reference: 'example' },
    () => true,
  );
  assert.equal(incoming, null);
  assert.equal(await balance(), checkFunds);
  assert.equal(
    (await one("select status from transactions where request_id='power-c'")).status,
    'pending',
  );
  check('web power callback cannot resolve a shared legacy ID');
  app.use('/old-admin', require('../App/server/transactions.admin'));
  for (const [url, body] of [
    ['/id/510', null],
    ['/id/510/manual', { action: 'fail' }],
    ['/power-a/auto-verify', {}],
  ])
    assert.equal((await call('/old-admin' + url, body)).status, 409);
  assert.equal(await balance(), checkFunds);
  assert.deepEqual(await beforeRows(), historical);
  check('legacy numeric detail, manual action and auto-verify reject ambiguous identities');
  if (process.env.CHROME) {
    browser = await require('playwright').chromium.launch({
      executablePath: process.env.CHROME,
      args: [
        '--no-sandbox',
        '--single-process',
        '--no-zygote',
        '--disable-software-rasterizer',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    });
    const page = await browser.newPage({ viewport: { width: 1360, height: 950 } });
    page.setDefaultTimeout(12000);
    let errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base + '/admin/settlement', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-row]');
    await page.screenshot({ timeout: 12000, animations: 'disabled', path: 'Reports/Desktop.png' });
    await page.click('[data-stat=settled]');
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-row]').length ===
        Number(document.querySelector('[data-stat=settled] strong').textContent),
    );
    await page.selectOption('select[name=status]', 'held');
    await page.click('#query button');
    await page.waitForFunction(() => document.querySelectorAll('[data-row]').length === 6);
    await page.locator('tr').filter({ hasText: 'power-a' }).locator('[data-row]').click();
    await page.waitForSelector('#hold-evidence');
    assert.equal(await page.locator('[data-op=lookup],[data-op=retry]').count(), 0);
    await page.screenshot({ timeout: 12000, animations: 'disabled', path: 'Reports/Hold.png' });
    check('Chromium shared-ID filter and owner-only evidence with no lookup or settlement actions');
    await page.click('[data-op=review]');
    await page.fill('[name=reason]', 'Review fixture only');
    await page.click('form.stack button.primary');
    await page.waitForSelector('dialog', { state: 'hidden' });
    await page.locator('#workers').evaluate((b) => b.click());
    await page.click('[data-p=fast]');
    await page.click('form.stack button.primary');
    await page.waitForSelector('dialog', { state: 'hidden' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.selectOption('select[name=status]', 'returns');
    await page.click('#query button');
    await page.waitForFunction(() => document.querySelectorAll('[data-row]').length === 7);
    await page.screenshot({ timeout: 12000, animations: 'disabled', path: 'Reports/Mobile.png' });
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    check('Chromium inspection, review note, pause, refund filter and mobile width');
  }
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    server?.close();
    assert.equal(pool.totalCount, pool.idleCount, 'database checkout leak');
    await pool.end();
    await admin.end();
    // Loaded purchase modules may keep housekeeping timers alive after closing the test server.
    process.exit(process.exitCode || 0);
  });
