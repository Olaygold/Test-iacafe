'use strict';
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  { Pool } = require('pg'),
  express = require('express'),
  request = require('supertest');
assert(process.env.NODE_ENV === 'test' && process.env.CAFE_TEST_SOCKET?.startsWith('/tmp/'));
Object.assign(process.env, {
  ADMIN_EMAIL: 'owner@example.test',
  PLAN_TEST_LEGACY_FIXTURE: 'false',
  JOBS_ENABLED: 'false',
  FULFILL_UPSTREAM: 'true',
  TWOFAST_API_KEY: 'mock-twofast-only',
  A247_API_KEY: 'mock-a247-only',
});
const stub = (name, exports) => {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
const opts = { host: process.env.CAFE_TEST_SOCKET, user: process.env.USER, database: 'postgres' },
  root = new Pool(opts),
  database = 'plan_test_' + process.pid,
  pool = new Pool({ ...opts, database });
const run = (...a) => pool.query(...a),
  first = async (...a) => (await run(...a)).rows[0];
const fast = {
  plan_id: '0041',
  volume: '1GB',
  type: 'GIFTING',
  validity: '30 Days',
  our_price: 260,
  telecom_price: 250,
  description: 'Monthly',
  sim: 'Yes',
  wallet: 'Yes',
  device: 'No',
  status: 'Active',
};
const a247 = { plan_id: 23, day: '30', type: 'SME', network: 'MTN', datasize: '500MB', price: 105 };
let items = [a247, { ...a247, plan_id: 25 }],
  mode = 'ok',
  hits = 0,
  lookups = 0,
  last;
const io = async ({ url, body, authorization, method }) => {
  const a = url.includes('247api');
  assert.equal(authorization, a ? 'Token mock-a247-only' : 'Bearer mock-twofast-only');
  if (mode === 'bad') return { http: 401 };
  if (mode === 'timeout') throw Object.assign(Error('test'), { issue: 'timeout' });
  if (url.endsWith('/data_plans')) {
    assert.equal(method, 'GET');
    return { http: 200, data: items };
  }
  if (url.endsWith('/data-plans')) {
    assert.equal(method, 'POST');
    return {
      http: 200,
      data: {
        status: 'success',
        count: mode === 'partial' ? 2 : 1,
        network: ['', 'MTN', 'AIRTEL', 'GLO', '9mobile'][body.network],
        data: [fast],
      },
    };
  }
  if (url.endsWith('/data')) {
    hits++;
    last = body;
    if (mode !== 'ok') throw Error('simulated timeout');
    return {
      http: 200,
      data: a
        ? {
            status: 'success',
            Status: 'successful',
            'request-id': body['request-id'],
            amount: '105',
            old_balance: 200,
            new_balance: 95,
          }
        : { status: 'success', reference: body.reference },
    };
  }
  lookups++;
  if (mode === 'ok' && !a)
    return {
      http: 200,
      data: {
        status: 'success',
        source: 'wallet_history',
        data: {
          ...fast,
          network: 'MTN',
          reference: body.reference,
          beneficiary: '08030000000',
          status: 'Successful',
          amount: 260,
          fee: 0,
          balance_before: 1000,
          balance_after: 740,
        },
      },
    };
  return { http: 404 };
};
stub('node-fetch', async (url, opt) => {
  const r = await io({
    url,
    method: opt.method,
    authorization: opt.headers.Authorization,
    body: opt.body && JSON.parse(opt.body),
  });
  return { status: r.http, json: async () => r.data };
});
stub('../db', { pool });
stub('../server', { recordReferralTransaction: async () => {} });
stub('../API/utils/webhooks', { queue: async () => {}, drain: async () => {} });
const { sync } = require('../server/plans/sync'),
  { manage } = require('../server/plans/manage'),
  { calculate } = require('../server/plans/pricing'),
  orders = require('../server/plans/orders');
const actor = 'owner@example.test',
  reason = 'QA approval',
  act = async (b, commit = true) => {
    b = { reason, provider: '247api', ...b };
    const result = await manage(pool, actor, b);
    return commit ? manage(pool, actor, { ...b, token: result.token }, true) : result;
  };
const refresh = (id = '247api', test = false) => sync(pool, { id, test, actor, why: reason }, io),
  settings = {
    action: 'settings',
    enabled: false,
    path: '/api/data_plans',
    auth: 'Token',
    minutes: 0,
    stale: 24,
    low: 100,
    rise: 500,
    fee: 0,
  };
const plan = (id) => first('select * from cafe_ops.dp_plans where id=$1', [id]);
async function test() {
  await root.query('create database ' + database);
  try {
    await run(`CREATE TABLE users(uid text PRIMARY KEY,pin text,balance numeric(15,2),email text,phone text,full_name text,is_locked boolean default false,last_active_at timestamptz,created_at timestamptz default now(),webhook_events text[]);
 INSERT INTO users(uid,balance,email,full_name) VALUES ('one',1000,'one@example.test','Test customer');
 CREATE TABLE transactions(id serial PRIMARY KEY,uid text,request_id text,type text,status text,service_id text,amount numeric,amount_charged numeric,net_amount numeric,discount numeric,fee numeric,transaction_ref text,balance_before numeric,balance_after numeric,created_at timestamptz default now(),phone text,message text,order_id text,reference text,provider text,product text,extra jsonb);
 CREATE TABLE api_transactions(id serial PRIMARY KEY,uid text,request_id text,category text,service_id text,product_name text,status text,amount numeric,discount numeric,amount_charged numeric,initial_balance numeric,final_balance numeric,customer_id text,meta_data jsonb,variation_id text,created_at timestamptz default now(),updated_at timestamptz);
 ALTER TABLE transactions ADD COLUMN customer_id text, ADD COLUMN updated_at timestamptz;
 CREATE TABLE api247_data_plans(id int primary key,network_id int,data_plan int,name text,provider text,user_price numeric,api_user_price numeric,network_name text,data_type text,validity text,active boolean);
 INSERT INTO api247_data_plans VALUES(10,1,23,'1GB','VTU 2',125,120,'MTN','SME','30 days',true);`);
    await run('update users set pin=$1,balance=10000', [await require('bcrypt').hash('1234', 4)]);
    for (let i = 0; i < 2; i++) await run(fs.readFileSync('migrations/012_plan_centre.sql', 'utf8'));
    await run(
      "create table cafe_ops.switches(service text primary key,enabled boolean);insert into cafe_ops.switches values('data',true)",
    );
    assert.equal(calculate(10500, 100, { bps: -500, add: 245, round: 500 }).amount, 10500);
    assert.equal(calculate(10500, 100, { fixed: 4000, profit: 200 }).amount, 10800);
    await act(settings);
    assert.equal((await refresh('247api', true)).fetched, 2);
    assert.equal(await plan(10), undefined);
    assert.equal((await refresh()).new, 2);
    assert.equal((await plan(10)).active, false);
    assert.equal((await refresh()).unchanged, 2);
    assert.equal((await refresh('2fast')).new, 4);
    console.log('PASS migration replay, pricing, test isolation, legacy ID, disabled imports, four networks');
    for (const m of ['bad', 'timeout', 'partial']) {
      mode = m;
      const r = await refresh('2fast');
      assert.equal(r.ok, false);
      assert.equal(r.requests, m === 'timeout' ? 3 : 1);
    }
    mode = 'ok';
    const orig = items;
    for (items of [[a247, a247], [{ ...a247, type: null }], []]) assert.equal((await refresh()).ok, false);
    items = orig;
    const blocker = await pool.connect();
    await blocker.query(
      "update cafe_ops.dp_providers set lease_until=now()+interval '1 minute' where id='247api'",
    );
    await assert.rejects(refresh(), /running/);
    await blocker.query('update cafe_ops.dp_providers set lease_until=null');
    blocker.release();
    assert.equal((await plan(10)).quote, 10500);
    await refresh();
    await refresh('2fast');
    console.log(
      'PASS credentials, timeout retries, partial network, duplicate/malformed feeds, non-overlap, last good',
    );
    const fastId = (await first("select id from cafe_ops.dp_plans where provider='2fast' and network=1")).id;
    for (const [provider, id, amount] of [
      ['247api', 10, 10500],
      ['2fast', fastId, 26000],
    ]) {
      const ids = [id];
      await act({ ...settings, provider, enabled: true });
      await assert.rejects(act({ provider, ids, action: 'approve' }));
      await act({
        provider,
        ids,
        action: 'cost',
        amount,
        attest: true,
        basis: 'quote',
        evidence: 'Checked ledger receipt',
      });
      for (const channel of ['web', 'api'])
        await act({ provider, action: 'rule', channel, scope: 'provider', bps: 1000 });
      await act({
        provider,
        action: 'rule',
        channel: 'web',
        scope: 'category',
        category: (await plan(id)).category,
        bps: 2000,
      });
      await act({ provider, action: 'rule', channel: 'web', scope: 'network', network: 1, bps: 500 });
      assert.equal((await plan(id)).web, id === 10 ? 12500 : 31200);
      await act({ provider, action: 'approve', ids });
      await act({ provider, action: 'enable', ids });
      assert.equal((await plan(id)).sellable, true);
    }
    const snap = await act({ action: 'snapshot' });
    await act({ action: 'disable', ids: [10] });
    await act({ action: 'restore', snapshot: +snap.snapshot, ids: [10] });
    assert.equal((await plan(10)).active, true);
    const stale = await act({ action: 'disable', ids: [10] }, false);
    await act({ action: 'gate', network: 1, category: '', blocked: true });
    assert(!(await orders.lookup(pool, 10)));
    await assert.rejects(
      manage(
        pool,
        actor,
        { provider: '247api', reason, action: 'disable', ids: [10], token: stale.token },
        true,
      ),
      /Preview/,
    );
    await act({ action: 'restore', snapshot: +snap.snapshot, full: true });
    assert((await plan(10)).sellable);
    console.log('PASS controls, precedence, manual preservation, snapshots, stale confirmations');
    const app = express();
    app.post('/signed', express.raw({ type: 'application/json' }), require('../server/plans/webhook')(pool));
    app.use(express.json());
    app.use((req, res, next) => {
      req.session = {
        admin: {
          role: 'admin',
          email: req.get('staff') ? 'staff@example.test' : actor,
          loginTime: Date.now(),
        },
        user: { uid: 'one' },
      };
      req.user = { uid: 'one' };
      next();
    });
    app.use('/api/admin/plan-centre', require('../server/plans/admin'));
    app.use('/web', require('../routes/data.247api'));
    app.use('/legacy', require('../routes/data.rbsapi'), require('../routes/data.247api'));
    app.use('/prices', require('../routes/pricing'));
    const dev = require('../API/controllers/budget_data');
    app.get('/api/plans', dev.plans);
    app.post('/api', dev.create);
    const call = request(app);
    await call.get('/api/admin/plan-centre/overview').set('staff', 'yes').expect(403);
    await call.post('/api/admin/plan-centre/commit').send({}).expect(403);
    for (const route of [
      'overview',
      'plans?q=SME',
      'log?kind=snapshots',
      'log?kind=history',
      'log?kind=orders',
    ]) {
      const response = await call.get('/api/admin/plan-centre/' + route).expect(200);
      assert(!response.text.includes('mock-twofast-only'));
    }
    for (const url of [
      '/web/plans?network_id=1',
      '/api/plans',
      '/prices/budget-data/plans',
      '/legacy/plans',
    ]) {
      const response = await call.get(url).expect(200);
      assert(!/mock-twofast-only|verified|metadata|evidence/.test(response.text));
      assert((response.body.items || response.body.data).length);
    }
    const admin = (op, b) =>
      call
        .post('/api/admin/plan-centre/' + op)
        .set('X-IA-Console', '1')
        .send(b);
    const configure = async (b) => {
      const data = { provider: '247api', ids: [10], reason, ...b };
      const pre = await admin('preview', data).expect(200);
      await admin('commit', { ...data, token: pre.body.token }).expect(200);
    };
    await configure({ action: 'disable' });
    assert.equal(
      (await call.get('/web/plans?network_id=1')).body.data.some((p) => p.data_plan === 10),
      false,
    );
    await configure({ action: 'enable' });
    await configure({ action: 'custom', name: 'Custom plan' });
    const custom = (await first('select id from cafe_ops.dp_catalogue where custom')).id;
    assert.equal((await plan(custom)).active, false);
    await assert.rejects(act({ action: 'link', ids: [custom], target: fastId, confirmEquivalent: true }));
    await configure({ action: 'rule', scope: 'group', ids: [custom, 10], channel: 'web', add: 2000 });
    assert.equal((await plan(custom)).web, 12500);
    await configure({ action: 'rule', scope: 'individual', ids: [custom], channel: 'web', add: 1500 });
    assert.equal((await plan(custom)).web, 12000);
    console.log(
      'PASS HTTP owner → customer publication, custom mapping, equivalence rejection, group/individual priority',
    );
    const buy = (requestId, quoted_price = 125) =>
      call
        .post('/web/purchase')
        .send({ requestId, phone: '08030000000', network: 1, pin: '1234', data_plan: 10, quoted_price });
    await buy('stale', 99).expect(400);
    await run('update cafe_ops.switches set enabled=false');
    await buy('switch').expect(400);
    await run('update cafe_ops.switches set enabled=true');
    assert.equal(hits, 0);
    assert.deepEqual((await Promise.all([buy('same'), buy('same')])).map((r) => r.status).sort(), [200, 409]);
    assert.equal(last.plan, 23);
    assert.equal(hits, 1);
    const api = (request_id) =>
      call.post('/api').send({ request_id, phone: '08030000000', data_plan: fastId });
    await api('test-api-1001').expect(200);
    assert.equal(last.planId, '0041');
    assert.equal(last.networkId, 1);
    assert.equal(hits, 2);
    const proof = await admin('verify-debit', { reference: last.reference, id: fastId, reason }).expect(200);
    assert.equal(proof.body.actual, 26000);
    await admin('verify-debit', { reference: last.reference, id: 10, reason }).expect(400);
    const balance = async () => +(await first('select balance from users')).balance;
    assert.equal(await balance(), 9589);
    mode = 'unknown';
    await api('test-api-1002').expect(202);
    assert.equal(hits, 3);
    assert.equal(lookups, 3);
    let ref = last.reference;
    await orders.review(pool, ref);
    assert.equal(await balance(), 9303);
    const sign = (delta = 0, phone = '2348030000000') => {
      const payload = JSON.stringify({
          'request-id': ref,
          event: 'transaction.failed',
          status: 'fail',
          service: 'data',
          network: 'MTN',
          phone_number: phone,
          type: 'GIFTING',
          volume: '1GB',
        }),
        ts = Math.floor(Date.now() / 1000) + delta;
      process.env.TWOFAST_WEBHOOK_SECRET = 'mock-webhook-only';
      const h = require('node:crypto')
        .createHmac('sha256', process.env.TWOFAST_WEBHOOK_SECRET)
        .update(ts + '.' + payload)
        .digest('hex');
      return call
        .post('/signed')
        .set('Content-Type', 'application/json')
        .set('X-2Fast-Signature', `t=${ts},v1=${h}`)
        .send(payload);
    };
    await sign(-400).expect(401);
    await sign(0, '08030000001').expect(202);
    assert.equal(await balance(), 9303);
    await Promise.all([sign().expect(200), sign().expect(200)]);
    await sign().expect(200);
    assert.equal(await balance(), 9589);
    assert.equal(hits, 3);
    const webAmount = (await plan(fastId)).web / 100;
    await call
      .post('/web/purchase')
      .send({
        requestId: 'web-pending',
        phone: '08030000000',
        network: 1,
        pin: '1234',
        data_plan: fastId,
        quoted_price: webAmount,
      })
      .expect(202);
    ref = last.reference;
    await run("alter table transactions add constraint no_returns check(type!='wallet_refund') not valid");
    await sign().expect(503);
    assert.equal(await balance(), 9589 - webAmount);
    assert.equal(
      (await first('select state from cafe_ops.dp_checks where reference=$1', [ref])).state,
      'pending',
    );
    await run('alter table transactions drop constraint no_returns');
    await Promise.all([sign().expect(200), sign().expect(200)]);
    assert.equal(await balance(), 9589);
    assert.equal(
      (
        await first(
          "select count(*)::int n from transactions where type='wallet_refund' and amount=$1 and balance_after-balance_before=$1",
          [webAmount],
        )
      ).n,
      1,
    );
    assert.equal(
      (
        await first(
          "select count(*)::int n from transactions where type='data' and status='REFUNDED' and amount_charged=$1",
          [webAmount],
        )
      ).n,
      1,
    );
    console.log('PASS web refund: forced ledger failure rolls back, duplicate signed callbacks credit once');
    mode = 'ok';
    await assert.rejects(run('update cafe_ops.dp_orders set amount=1'));
    console.log(
      'PASS owner, CSRF header, public lists, web + developer debit, duplicate, pending, signed refund replay, immutable receipt',
    );
    if (process.env.BROWSER_QA) await browser(app);
    await act({
      action: 'edit',
      ids: [10],
      fee: 0,
      priority: 0,
      name: 'Review',
      manual_web: true,
      manual_api: true,
      web: 10400,
      api: 12000,
    });
    await assert.rejects(act({ action: 'approve', ids: [10] }));
    await assert.rejects(act({ action: 'override', ids: [10], acceptLoss: true }));
    items = [{ ...a247, price: 111 }];
    const changed = await refresh();
    assert.equal(changed.price_changes, 1);
    assert.equal(changed.missing, 1);
    assert.equal((await plan(10)).cost, null);
    assert.equal((await plan(10)).web, 10400);
    await buy('blocked').expect(400);
    assert.equal(hits, 4);
    assert.equal((await first("select amount from cafe_ops.dp_orders where request='same'")).amount, 12500);
    console.log('PASS loss block, required reason, changed and missing review, historical price');
    await run("update cafe_ops.dp_providers set success=now()-interval '10 days' where id='2fast'");
    assert.equal(await orders.lookup(pool, fastId), null);
    mode = 'bad';
    await refresh('247api', true);
    assert.equal(
      (await first("select auth_hold from cafe_ops.dp_providers where id='247api'")).auth_hold,
      true,
    );
    mode = 'ok';
    await refresh('247api');
    const saved = process.env.TWOFAST_API_KEY;
    delete process.env.TWOFAST_API_KEY;
    assert.equal((await refresh('2fast')).error, 'key_missing');
    process.env.TWOFAST_API_KEY = saved;
    await refresh('2fast');
    assert((await plan(fastId)).sellable);
    const { client } = require('../server/plans/adapters');
    let probes = 0;
    await assert.rejects(
      client('247api', { auth: 'Bearer', path: '/api/data/data_plans' }, async (req) => {
        probes++;
        assert.equal(req.authorization, 'Bearer mock-a247-only');
        return { http: 302 };
      }).catalogue(),
      /redirect_refused/,
    );
    assert.equal(probes, 1);
    await assert.rejects(
      client('247api', { auth: 'Bearer', path: '/api/data' }, io).catalogue(),
      /choose_documented_route/,
    );
    await run(
      "update cafe_ops.dp_providers set settings=jsonb_set(settings,'{minutes}','15'),next_run=now() where id='2fast'",
    );
    await orders.tick(pool);
    assert.equal(
      (await first("select next_run>now() ok from cafe_ops.dp_providers where id='2fast'")).ok,
      true,
    );
    const beforeHits = hits;
    await orders.tick(pool);
    assert.equal(hits, beforeHits);
    process.env.TWOFAST_API_KEY = 'rotated-fixture';
    assert.equal(await orders.lookup(pool, fastId), null);
    const rotated = await sync(pool, { id: '2fast', actor, why: 'Credential change' }, (a) =>
      io({ ...a, authorization: 'Bearer mock-twofast-only' }),
    );
    assert.equal(rotated.ok, true);
    assert.equal((await plan(fastId)).cost, null);
    assert.equal((await plan(fastId)).active, false);
    console.log('PASS redirect refusal, route allowlist, due-only jobs, key rotation hold');
    console.log('PASS stale hold, absent credential, independent recovery');
  } finally {
    await pool.end();
    await root.query('drop database ' + database);
    await root.end();
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
async function browser(app) {
  app.use('/admin/assets', express.static('admin/assets'));
  app.use(express.static('public'));
  app.get('/admin/plan-centre', (_, res) =>
    res.sendFile(require('node:path').resolve('admin/plan-centre.html')),
  );
  const srv = app.listen(0, '127.0.0.1');
  const chrome = await require('playwright').chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  try {
    const p = await chrome.newPage(),
      errors = [];
    p.setDefaultTimeout(4000);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route('**/*', (r) =>
      r.request().url().startsWith('http://127.0.0.1:') ? r.continue() : r.abort(),
    );
    await p.goto('http://127.0.0.1:' + srv.address().port + '/admin/plan-centre');
    for (const width of [390, 1280]) {
      await p.setViewportSize({ width, height: 870 });
      for (let i = 0; i < 11; i++) {
        await p.locator('#planTabs button').nth(i).click();
        await p.waitForSelector(`#planPage[data-ready="${i}"]`);
        assert.equal(
          await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
          false,
          `overflow ${width} ${i}`,
        );
        if (process.env.PLAN_SHOTS)
          await p.screenshot({ path: `${process.env.PLAN_SHOTS}/${i}-${width}.jpg`, quality: 80 });
        if (i === 1) {
          await p.locator('[data-op=manage]').first().click();
          await p.locator('[data-op=edit]').click();
          await p.fill('[name=reason]', 'Browser review');
          await p.click('#changePlans button');
          await p.click('#cancelPlan');
          assert((await plan(10)).active);
        }
        if (i === 5) {
          await p.fill('[name=cost]', '100');
          await p.click('#priceCalc button');
          await p.waitForSelector('#priceResult:not(:empty)');
        }
        if (i === 8) {
          await p.click('[data-op=snapshot]');
          await p.fill('[name=reason]', 'Browser checkpoint');
          await p.click('#changePlans button');
          await p.click('#applyPlan');
          await p.waitForSelector('#planMessage:not(:empty)');
        }
      }
    }
    assert.deepEqual(errors, []);
    console.log('PASS 22 owner console states, edit/preview/cancel, calculator, confirmed snapshot');
  } finally {
    await chrome.close();
    srv.close();
  }
}
