'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  crypto = require('node:crypto'),
  express = require('express'),
  session = require('express-session'),
  request = require('supertest');
const { Pool } = require('pg');
const rates = require('../lib/rates');
const ops = require('../server/operations');
const secret = () => crypto.randomBytes(32).toString('hex');
const stub = (name, exports) => {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
const sql = fs.readFileSync('migrations/001_operations.sql', 'utf8');
test('kobo rounding and no silent price fallback', async () => {
  assert.equal(rates.discount(5000, 2.5), 125);
  assert.equal(rates.discount(10100, 0.5), 51);
  await assert.rejects(rates.get({ query: async () => ({ rows: [] }) }, 'missing'));
});
test('retired services stop before purchase', async () => {
  await request(express().use(require('../lib/unavailable')))
    .post('/')
    .expect(503);
});
test('isolated PostgreSQL and HTTP integration', { skip: !process.env.CAFE_TEST_SOCKET }, async (t) => {
  process.env.NODE_ENV = 'test';
  process.env.PLAN_TEST_LEGACY_FIXTURE = 'true';
  process.env.JOBS_ENABLED = 'false';
  process.env.BOT_ENABLED = 'false';
  const socket = process.env.CAFE_TEST_SOCKET;
  assert.match(socket, /^\/tmp\/[\w-]+$/);
  const config = {
    host: socket,
    port: 5432,
    database: 'postgres',
    user: process.env.USER,
    ssl: false,
  };
  const root = new Pool(config),
    name = 'qa_' + crypto.randomBytes(6).toString('hex');
  await root.query('CREATE DATABASE ' + name);
  const pool = new Pool({ ...config, database: name });
  const run = (...a) => pool.query(...a);
  const balance = async () => Number((await run('select balance from users')).rows[0].balance);
  t.after(async () => {
    await pool.end();
    await root.query('DROP DATABASE ' + name);
    await root.end();
  });
  await run(sql);
  await run(sql);
  await run(`CREATE TABLE users(uid text PRIMARY KEY,pin text,balance numeric(15,2),email text,phone text,full_name text,is_locked boolean default false,last_active_at timestamptz,created_at timestamptz default now(),webhook_events text[]);
 INSERT INTO users(uid,balance,email,full_name) VALUES ('one',1000,'one@example.test','Test customer');
 CREATE TABLE transactions(id serial PRIMARY KEY,uid text,request_id text,type text,status text,service_id text,amount numeric,amount_charged numeric,net_amount numeric,discount numeric,fee numeric,transaction_ref text,balance_before numeric,balance_after numeric,created_at timestamptz default now(),phone text,message text,order_id text,reference text,provider text,product text,extra jsonb);
 CREATE TABLE api_transactions(id serial PRIMARY KEY,uid text,request_id text,category text,service_id text,product_name text,status text,amount numeric,discount numeric,amount_charged numeric,initial_balance numeric,final_balance numeric,customer_id text,meta_data jsonb,variation_id text,created_at timestamptz default now(),updated_at timestamptz);
 CREATE TABLE virtual_accounts_legacy(uid text,account_number text);INSERT INTO virtual_accounts_legacy VALUES('one','0123456789');
 CREATE TABLE virtual_accounts AS SELECT * FROM virtual_accounts_legacy;
 `);
  await run(fs.readFileSync('migrations/011_mail.sql', 'utf8'));
  await run(fs.readFileSync('migrations/012_plan_centre.sql', 'utf8'));
  await run(fs.readFileSync('migrations/013_hub.sql', 'utf8'));
  const ddl9 = fs.readFileSync('migrations/009_reconciliation.sql', 'utf8');
  await run(ddl9);
  await run(ddl9);
  const controls = fs.readFileSync('migrations/004_rewards_orders.sql', 'utf8');
  await run(controls);
  await run(controls);
  const provisions = fs.readFileSync('migrations/002_platform.sql', 'utf8');
  await run(provisions);
  for (let n = 0; n < 2; n++) await run(fs.readFileSync('migrations/014_delivery_watch.sql', 'utf8'));
  await run(provisions);
  for (let n = 0; n < 2; n++) await run(fs.readFileSync('migrations/016_conversion_claims.sql', 'utf8'));
  const env = process.env;
  Object.assign(env, {
    ADMIN_EMAIL: 'owner@example.test',
    ADMIN_PASS: secret(),
    PLUZZPAY: secret(),
    ASPFIY_SECRET_KEY: secret(),
    ASPFIY_RELAY_SECRET: secret(),
    AIRTIME_RELAY_SECRET: secret(),
    AIRTIME_DEFAULT_PROVIDER: 'vtu2',
    A247_API_KEY: secret(),
    PLUZZPAY_ALLOWED_IPS: '',
    ASPFIY_FEE_BUMP: '0.001',
  });
  delete env.ADMIN_PASSWORD_HASH;
  stub('../db', { pool });
  stub('../server', { recordReferralTransaction: async () => {} });
  const deliverySql = fs.readFileSync('migrations/005_delivery.sql', 'utf8');
  await run(deliverySql);
  await run(deliverySql);

  let calls = 0,
    answer = 'success';
  stub('node-fetch', async (url, opts) => {
    calls++;
    if (answer === 'timeout') throw Error('Timeout');
    const ref = opts?.body ? JSON.parse(opts.body)['request-id'] : url.split('/').pop();
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: answer,
        Status: answer === 'success' ? 'successful' : answer,
        'request-id': ref,
      }),
    };
  });
  const app = express();
  app.use('/deposit', express.raw({ type: '*/*' }), require('../routes/deposit'));
  app.use(express.json({ verify: (req, res, b) => (req.rawBody = b) }));
  app.use('/asp', require('../routes/aspfiy-webhook'));
  app.use(session({ secret: secret(), resave: false, saveUninitialized: false }));
  ops.mount(app, pool, null, (_, res) => res.sendStatus(200));
  app.post('/admin/login', ops.login(pool));
  app.use('/api/admin/users', require('../server/user'));
  app.use(
    '/air',
    (req, res, next) => {
      req.session.user = { uid: 'one' };
      next();
    },
    require('../routes/airtime'),
  );
  app.use('/a2c', require('../routes/airtime-to-cash'));
  const base = '/api/admin/ops/',
    agent = request.agent(app),
    staff = request.agent(app),
    pw = secret(),
    email = 'staff@example.test';
  const post = (a, key, b) =>
    a
      .post(base + key)
      .set('X-IA-Console', '1')
      .send(b);
  const change = {
    email,
    password: pw,
    active: true,
    permissions: ['orders'],
    revision: 0,
    reason: 'Assign transaction support',
  };
  await t.test('admin sign-in, allowlisted rights and revocation', async () => {
    await request(app)
      .get(base + 'overview')
      .expect(401);
    await agent
      .post('/admin/login')
      .send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASS })
      .expect(302)
      .expect('Location', '/admin/operations');
    await post(agent, 'team', change).expect(200);
    assert.equal((await agent.get(base + 'team')).body[0].password_hash, undefined);
    await staff
      .post('/admin/login')
      .send({ email, password: pw })
      .expect(302)
      .expect('Location', '/admin/operations');
    await staff.get(base + 'orders').expect(200);
    const held = express();
    require('../lib/serviceGate')(held, pool);
    held.all('/devapi/v1/airtime', (_, res) => res.sendStatus(204));
    await run("update cafe_ops.switches set enabled=false where service='airtime'");
    await request(held).get('/devapi/v1/airtime').expect(503);
    await request(held).post('/devapi/v1/airtime').expect(503);
    await run("update cafe_ops.switches set enabled=true where service='airtime'");
    await request(held).get('/devapi/v1/airtime').expect(204);
    for(const name of ['business','decision','prizes']){await staff.get(base+name).expect(403);await post(staff,name,{}).expect(403)}
    await staff.get(base + 'health').expect(403);
    await post(staff, 'delivery', { id: 1 }).expect(403);
    await post(staff, 'reconcile', {}).expect(403);
    await staff.get(base + 'reconcile?id=1').expect(403);
    await staff.get(base + 'team').expect(403);
    await staff.get('/api/admin/users').expect(403);
    await post(staff, 'rates', {}).expect(403);
    await post(agent, 'team', { ...change, password: '', active: false, revision: 1 }).expect(200);
    await staff.get(base + 'orders').expect(401);
    for (const url of ['customers', 'orders', 'overview', 'activity', 'audit', 'rates'])
      await agent.get(base + url).expect(200);
  });
  await t.test('rate validation, stale edits, checkout propagation, append-only audit', async () => {
    const v = {
      key: 'airtime.web.247',
      value: '3.50',
      revision: 1,
      reason: 'Test price change',
    };
    await post(agent, 'rates', { ...v, value: 105 }).expect(400);
    await post(agent, 'rates', v).expect(200);
    await post(agent, 'rates', v).expect(409);
    assert.equal((await request(app).get('/air/config')).body.data.discount_percent, 3.5);
    assert.equal((await request(app).get('/a2c/config')).body.data.charge_percent, 10);
    assert.equal((await rates.conversion(pool, 'api')).flat, 0);
    await assert.rejects(run('DELETE FROM cafe_ops.audit'), /append only/);
  });
  await t.test('wallet adjustment: duplicate debit, overdraft and audit', async () => {
    const req = {
      direction: 'debit',
      amount: 100,
      reason: 'QA adjustment',
      idempotency_key: crypto.randomUUID(),
    };
    const adjust = (b) => agent.post('/api/admin/users/one/adjust-balance').send(b);
    await adjust({ ...req, reason: '' }).expect(400);
    await adjust(req).expect(200);
    await adjust(req).expect(409);
    await adjust({ ...req, idempotency_key: crypto.randomUUID(), amount: 1001 }).expect(422);
    assert.equal(await balance(), 900);
  });
  await t.test('API concurrent reservations, overdraft, refund replay and terminal state', async () => {
    const core = require('../API/controllers/_createOrder');
    const order = {
      uid: 'one',
      category: 'data',
      request_id: 'same',
      service_id: 'glo',
      product_name: 'data',
      baseAmount: 650,
    };
    const all = await Promise.all(Array.from({ length: 8 }, () => core.createOrder(order)));
    assert.equal(all.filter((x) => x.duplicate).length, 7);
    assert.equal(await balance(), 250);
    assert.ok((await core.createOrder({ ...order, request_id: 'second' })).insuff);
    await Promise.all([core.refund('one', 'same'), core.refund('one', 'same')]);
    assert.equal(await balance(), 900);
    assert.equal(await core.updateStatus('one', 'same', 'completed-api'), null);
  });
  await run('UPDATE users SET pin=$1', [await require('bcrypt').hash('1234', 4)]);
  const buy = (request_id, opts = {}) =>
    request(app)
      .post('/air')
      .send({
        request_id,
        pin: '1234',
        service_id: 'mtn',
        phone: '08030000000',
        amount: 100,
        ...opts,
      });
  await t.test('airtime: validation, stale rate, simultaneous submit, rejection, ambiguity', async () => {
    await buy('bad', { pin: '1230' }).expect(403);
    await buy('bad', { amount: -1 }).expect(400);
    await buy('bad', { quoted_rate: 2 }).expect(409);
    const before = await balance();
    const all = await Promise.all([buy('a'), buy('a')]);
    assert.deepEqual(all.map((r) => r.status).sort(), [200, 409]);
    assert.equal(calls, 1);
    assert.equal(await balance(), before - 96.5);
    answer = 'failed';
    await buy('b').expect(422);
    assert.equal(await balance(), before - 96.5);
    answer = 'timeout';
    await buy('c').expect(202);
    assert.equal(await balance(), before - 193);
  });
  const sign = (url, key, data) => {
    const at = String(Math.floor(Date.now() / 1000));
    return request(app)
      .post(url)
      .set('X-IA-Time', at)
      .set(
        'X-IA-Signature',
        crypto
          .createHmac('sha256', key)
          .update(at + '.' + JSON.stringify(data))
          .digest('hex'),
      )
      .send(data);
  };
  await t.test('signed relay settles once, duplicate refund is a no-op', async () => {
    const before = await balance(),
      event = { request_id: 'c', status: 'failed', provider: 'VTU 2' };
    await request(app).post('/air/webhook').send(event).expect(401);
    await Promise.all([1, 2, 3].map(() => sign('/air/webhook', env.AIRTIME_RELAY_SECRET, event).expect(200)));
    assert.equal(await balance(), before + 96.5);
  });
  await t.test(
    'Airtime status checks: one enquiry under concurrency; no resale, audit trail and receipt notice',
    async () => {
      const watch = require('../lib/airDelivery');
      const before = await balance();
      answer = 'timeout';
      await buy('air-hold').expect(202);
      const after = calls;
      const ref = (
        await run(
          "update cafe_ops.air_watch set due=now()-interval '1 minute' where request='air-hold' returning reference",
        )
      ).rows[0].reference;
      await watch.send(pool, ref);
      assert.equal(calls, after);
      answer = 'success';
      await Promise.all([watch.tick(pool), watch.tick(pool)]);
      assert.equal(calls, after + 1);
      assert.equal(await balance(), before - 96.5);
      const tx = (await run("select * from transactions where request_id='air-hold'")).rows[0];
      assert.equal(tx.status, 'success');
      const audit = await agent.get(base + 'delivery?id=' + tx.id).expect(200);
      assert.equal(audit.body.timeline.length, 2);
      assert.equal(audit.body.canCheck, false);
      await post(agent, 'delivery', { id: tx.id }).expect(409);
      assert.equal(
        (await run("select 1 from notifications where data->>'transaction_id'=$1", [tx.id])).rowCount,
        1,
      );
      await sign('/air/webhook', env.AIRTIME_RELAY_SECRET, {
        request_id: 'air-hold',
        provider: 'VTU 2',
        status: 'failed',
      }).expect(200);
      assert.equal(await balance(), before - 96.5);
      answer = 'timeout';
      await buy('air-review').expect(202);
      await run("update cafe_ops.air_watch set attempts=11,due=now() where request='air-review'");
      await watch.tick(pool);
      assert.equal(
        (await run("select state from cafe_ops.air_watch where request='air-review'")).rows[0].state,
        'review',
      );
    },
  );
  await t.test(
    '2FAST direct success without echo; strict history; signed callbacks; replay and mismatched target',
    async () => {
      const w = require('../lib/airDelivery'),
        r = {
          reference: w.reference(),
          provider: 'VTU 3',
          network: 'airtel',
          phone: '08030000000',
          amount: 100,
        };
      for (const b of [
        { status: 'success', reference: 'wrong' },
        { status: 'success', data: { status: 'pending' } },
        { status: 'pending' },
        { status: 'success', success: false },
        { status: 'success', code: 202 },
      ])
        assert.equal(w.outcome(r, b), 'pending');
      assert.equal(
        w.outcome(
          r,
          { status: 'error', message: 'Duplicate reference. This transaction has already been processed.' },
          false,
          400,
        ),
        'pending',
      );
      assert.equal(
        w.outcome(
          r,
          { status: 'error', message: 'Insufficient wallet balance for this transaction.' },
          false,
          400,
        ),
        'refunded',
      );
      assert.equal(w.outcome(r, { status: 'success', message: 'Sent' }), 'success');
      assert.equal(w.outcome(r, { status: 'success' }, true), 'pending');
      const d = {
        reference: r.reference,
        beneficiary: '2348030000000',
        network: 'Airtel',
        type: 'Airtime',
        amount: 100,
        status: 'Successful',
      };
      assert.equal(w.outcome(r, { status: 'success', data: d }, true), 'success');
      assert.equal(w.outcome(r, { status: 'success', data: { ...d, amount: 99 } }, true), 'pending');
      const orig = require.cache[require.resolve('../routes/airtime')];
      delete require.cache[require.resolve('../routes/airtime')];
      env.AIRTIME_DEFAULT_PROVIDER = 'amaksub';
      env.TWOFAST_API_KEY = secret();
      env.TWOFAST_WEBHOOK_SECRET = secret();
      const provider = require('../API/utils/provider_amaksub'),
        save = provider.airtime;
      let sent = 0;
      provider.airtime = async (b) => {
        sent++;
        assert.equal(b.type, 'VTU');
        assert.equal(b.networkId, 2);
        return { status: sent === 1 ? 'success' : 'pending' };
      };
      app.use(
        '/fast-air',
        (req, res, next) => {
          req.session.user = { uid: 'one' };
          next();
        },
        require('../routes/airtime'),
      );
      const order = (request_id) =>
        request(app)
          .post('/fast-air')
          .send({ request_id, pin: '1234', phone: r.phone, service_id: r.network, amount: 100 });
      await order('fast-ok').expect(200);
      const before = await balance();
      await order('fast-late').expect(202);
      assert.equal(sent, 2);
      const tx = (await run("select * from transactions where request_id='fast-late'")).rows[0];
      const receiver = express().post(
        '/',
        express.raw({ type: 'application/json' }),
        require('../server/plans/webhook')(pool),
      );
      const callback = (amount, ok = false) => {
        const body = JSON.stringify({
          'request-id': tx.transaction_ref,
          service: 'airtime',
          event: ok ? 'transaction.success' : 'transaction.failed',
          status: ok ? 'success' : 'fail',
          phone_number: r.phone,
          network: 'Airtel',
          amount,
        });
        const stamp = Math.floor(Date.now() / 1000);
        return request(receiver)
          .post('/')
          .set('Content-Type', 'application/json')
          .set(
            'X-2Fast-Signature',
            `t=${stamp},v1=` +
              crypto
                .createHmac('sha256', env.TWOFAST_WEBHOOK_SECRET)
                .update(stamp + '.' + body)
                .digest('hex'),
          )
          .send(body);
      };
      await callback(101).expect(202);
      assert.equal(await balance(), before - 97.5);
      await Promise.all([callback(100).expect(200), callback(100).expect(200)]);
      await callback(100, true).expect(200);
      assert.equal(await balance(), before);
      assert.equal((await run("select 1 from cafe_ops.audit where action='order.conflict'")).rowCount, 1);
      const old = (
        await run(
          "insert into transactions(uid,request_id,order_id,reference,provider,type,service_id,amount,amount_charged,phone,status) values('one','req_old_321','req_old_321','req_old_321','VTU 3','airtime','airtel',100,97.5,'08030000000','pending') returning id",
        )
      ).rows[0];
      const lookup = provider.verifyTransaction;
      provider.verifyTransaction = async () => ({
        status: 'success',
        data: { ...d, status: 'Pending', reference: 'req_old_321' },
      });
      assert.equal((await post(agent, 'delivery', { id: old.id }).expect(200)).body.status, 'pending');
      provider.verifyTransaction = async () => ({
        status: 'success',
        data: { ...d, type: 'VTU', reference: 'req_old_321' },
      });
      assert.equal((await post(agent, 'delivery', { id: old.id }).expect(200)).body.status, 'success');
      assert.equal(await balance(), before);
      assert.equal(sent, 2);
      provider.verifyTransaction = lookup;
      provider.airtime = save;
      env.AIRTIME_DEFAULT_PROVIDER = 'vtu2';
      delete env.TWOFAST_API_KEY;
      require.cache[require.resolve('../routes/airtime')] = orig;
    },
  );
  await t.test('PluzzPay mock callback: signature and concurrent credit', async () => {
    const before = await balance(),
      body = {
        event_type: 'paga.payment.received',
        data: {
          account_number: '0123456789',
          amount: 100,
          settled_amount: 98,
          transaction_reference: 'paid-a',
          timestamp: Math.floor(Date.now() / 1000),
        },
      };
    await request(app).post('/deposit').send(body).expect(401);
    const sig = crypto.createHmac('sha256', env.PLUZZPAY).update(JSON.stringify(body)).digest('hex');
    await Promise.all(
      [1, 2, 3].map(() =>
        request(app).post('/deposit').set('x-pluzzpay-signature', sig).send(body).expect(200),
      ),
    );
    assert.equal(await balance(), before + 98);
  });
  await t.test('Aspfiy relay mock: duplicate payment credited once', async () => {
    const before = await balance(),
      event = {
        event: 'PAYMENT',
        data: {
          account_number: '0123456789',
          amount: 100,
          status: 'successful',
          transaction_ref: 'paid-b',
        },
      };
    const sig = crypto.createHash('md5').update(env.ASPFIY_SECRET_KEY).digest('hex');
    await Promise.all(
      [1, 2].map(() =>
        sign('/asp', env.ASPFIY_RELAY_SECRET, event).set('x-aspfiy-signature', sig).expect(200),
      ),
    );
    assert.equal(await balance(), before + 98.9);
  });
  await t.test(
    'data: price visibility, PIN, stale quote, duplicate checkout, uncertain outcome and legacy mapping',
    async () => {
      await run(`ALTER TABLE transactions ADD COLUMN customer_id text, ADD COLUMN updated_at timestamptz;
 CREATE TABLE api247_data_plans(id int primary key,network_id int,data_plan int,name text,provider text,user_price numeric,api_user_price numeric,network_name text,data_type text,validity text,active boolean);
 INSERT INTO api247_data_plans VALUES(10,1,23,'1GB','VTU 2',100,90,'MTN','SME','30 days',true),(11,1,24,'Inactive','VTU 2',99,88,'MTN','SME','1 day',false);`);
      await run('UPDATE users SET pin=$1', [await require('bcrypt').hash('1234', 4)]);
      let hits = 0,
        mode = 'success';
      stub('../API/utils/provider_247', {
        data: async (p) => {
          hits++;
          assert.equal(p.data_plan, 23);
          if (mode === 'timeout') throw Error('timeout');
          return { status: mode };
        },
      });
      const data = require('../routes/data.247api'),
        user = (req, res, next) => {
          req.session.user = { uid: 'one' };
          next();
        };
      app.use('/data', user, data);
      app.use('/legacy', user, require('../routes/data.rbsapi'), data);
      app.use('/prices', require('../routes/pricing'));
      assert.equal((await request(app).get('/prices/meta').expect(200)).body.meta.airtime_discount_user, 3.5);
      assert.equal((await request(app).get('/prices/budget-data/plans').expect(200)).body.items.length, 1);
      assert.equal(
        (await request(app).get('/data/plans?network_id=1').expect(200)).body.data[0].data_plan,
        10,
      );
      const buy = (requestId, options = {}, base = '/data') =>
        request(app)
          .post(base + '/purchase')
          .send({
            phone: '08030000000',
            network: 1,
            pin: '1234',
            data_plan: 10,
            quoted_price: 100,
            requestId,
            ...options,
          });
      const start = await balance();
      await buy('bad', { pin: '5678' }).expect(400);
      await buy('stale', { quoted_price: 90 }).expect(400);
      assert.equal(hits, 0);
      const both = await Promise.all([buy('row1'), buy('row1')]);
      assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
      assert.equal(hits, 1);
      assert.equal(await balance(), start - 100);
      mode = 'failed';
      await buy('row2').expect(400);
      assert.equal(await balance(), start - 100);
      mode = 'timeout';
      const timed = await buy('row3').expect(202);
      assert.equal(timed.body.status, 'PROCESSING');
      assert.equal(timed.body.success, false);
      assert.equal(await balance(), start - 200);
      mode = 'success';
      await buy('row4', { data_plan: 23 }, '/legacy').expect(200);
      assert.equal(await balance(), start - 300);
      assert.equal(hits, 4);
    },
  );
  await t.test(
    'manual funding must include evidence; simultaneous retries produce one audit and one credit',
    async () => {
      app.use('/api/admin/funding', require('../server/manual-funding.admin'));
      const before = await balance();
      const credit = (note) =>
        agent.post('/api/admin/funding/credit').send({ uid: 'one', ref: 'unique_qa', amount: 2100, note });
      await credit('').expect(400);
      const results = await Promise.all([credit('Payment verified'), credit('Payment verified')]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      assert.equal(await balance(), before + 2100);
      assert.equal(
        (await run("select 1 from cafe_ops.audit where action='wallet.manual_funding'")).rowCount,
        1,
      );
    },
  );
  await t.test('JO: duplicate reservation and unconfirmed delivery retain exactly one debit', async () => {
    await run(`CREATE TABLE josseyfey_data(id int,network text,plan text,type text,service_id text,amount_user numeric,amount_api numeric,validity text,active boolean);
 CREATE TABLE josseyfey_data_type_flags(network text,type text,disabled boolean);INSERT INTO josseyfey_data VALUES(1,'MTN','1GB','SME','QA1',125,110,'30d',true)`);
    env.DATAVTU_KEY = secret();
    answer = 'timeout';
    app.use(
      '/jo',
      (req, res, next) => {
        req.session.user = { uid: 'one' };
        next();
      },
      require('../routes/data2'),
    );
    const order = {
      service_id: 'QA1',
      mobileNumber: '08030000000',
      pin: '1234',
      quoted_price: 125,
      requestId: crypto.randomUUID(),
    };
    const before = await balance();
    await request(app)
      .post('/jo/purchase')
      .send({ ...order, quoted_price: 100 })
      .expect(400);
    await request(app).post('/jo/purchase').send(order).expect(202);
    await request(app).post('/jo/purchase').send(order).expect(409);
    assert.equal(await balance(), before - 125);
  });
  await t.test(
    'mock bank timeout leaves reservation; signed failure including fee reimbursed once',
    async () => {
      await run(`CREATE TABLE banks_cache(bank_code text,bank_name text);INSERT INTO banks_cache VALUES('test','Test bank');
 CREATE TABLE withdrawal_accounts(id int,uid text,account_number text,bank_code text,email_verified boolean);INSERT INTO withdrawal_accounts VALUES(23,'one','0123456789','test',true);`);
      answer = 'timeout';
      app.use(
        '/wd',
        (req, res, next) => {
          req.session.user = { uid: 'one' };
          next();
        },
        require('../routes/withdrawal'),
      );
      const order = {
        account_id: 23,
        amount: 150,
        pin: '1234',
        quoted_fee: 55,
        requestId: crypto.randomUUID(),
      };
      const before = await balance();
      const r = await request(app).post('/wd/request').send(order).expect(202);
      assert.equal(r.body.processing, true);
      await request(app).post('/wd/request').send(order).expect(409);
      assert.equal(await balance(), before - 205);
      const event = {
        event_type: 'bank_transfer.failed',
        data: {
          transaction_reference: r.body.requestId,
          timestamp: Math.floor(Date.now() / 1000),
        },
      };
      const sig = crypto.createHmac('sha256', env.PLUZZPAY).update(JSON.stringify(event)).digest('hex');
      await Promise.all(
        [1, 2].map(() =>
          request(app).post('/deposit').set('x-pluzzpay-signature', sig).send(event).expect(200),
        ),
      );
      assert.equal(await balance(), before);
    },
  );
  await t.test('lookup indexes build outside a transaction', async () => {
    for (const statement of fs.readFileSync('migrations/003_lookup_indexes.sql', 'utf8').split(';'))
      if (statement.trim()) await run(statement);
  });
  await t.test(
    'withdrawal: no refund on ambiguous result; simultaneous failures refund once; terminal success never refunded',
    async () => {
      const w = require('../lib/withdrawals');
      assert.equal(w.outcome(200, { message: 'success' }).outcome, 'pending');
      assert.equal(
        w.outcome(202, { status: true, data: { status: 'success', reference: 'qa' } }).outcome,
        'pending',
      );
      await run(
        "INSERT INTO transactions(uid,request_id,type,status,amount,fee,balance_before,balance_after) VALUES('one','wd1','withdrawal','processing',120,55,500,325),('one','wd2','withdrawal','pending',200,55,500,245),('one','wd3','withdrawal','processing',175,0,500,500)",
      );
      const before = await balance();
      await Promise.all([1, 2, 3].map(() => w.settle(pool, 'wd1', 'failed')));
      assert.equal(await balance(), before + 175);
      await assert.rejects(w.settle(pool, 'wd3', 'failed'));
      assert.equal(
        (await run(`select status from transactions where request_id='wd1'`)).rows[0].status,
        'refunded',
      );
      assert.equal(
        (
          await run(
            `select count(*)::int n from transactions where type='wallet_refund' and message='Return for transaction #'||(select id from transactions where request_id='wd1')`,
          )
        ).rows[0].n,
        1,
      );
      await w.settle(pool, 'wd2', 'success');
      await assert.rejects(w.settle(pool, 'wd2', 'failed'));
      assert.equal(await balance(), before + 175);
    },
  );
  await t.test('manual conversion: require receipt and link once before concurrent approval', async () => {
    await run(`CREATE TABLE airtime_sales(id serial,request_id text,uid text,network text,expected_amount numeric,payout_amount numeric,expected_sender text,status text,matched_sms_id int,message text,completed_at timestamptz,updated_at timestamptz);
 CREATE TABLE sms_inbox(id serial,network text,parsed_amount numeric,matched boolean);INSERT INTO airtime_sales(request_id,uid,network,expected_amount,payout_amount,status) VALUES('cash-qa','one','MTN',100,85,'user_sent');INSERT INTO sms_inbox(network,parsed_amount,matched)VALUES('MTN',100,false);`);
    app.use('/cash', require('../routes/airtime-cash'));
    const before = await balance();
    const approve = () => agent.post('/cash/admin/approve').send({ id: 1, reason: 'Receipt verified' });
    await approve().expect(409);
    await agent.post('/cash/admin/link').send({ sale_id: 1, sms_id: 1 }).expect(200);
    const results = await Promise.all([approve(), approve()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await balance(), before + 85);
  });
  await t.test('API authentication and locked user', async () => {
    const key = secret();
    await run(
      "INSERT INTO user_api_keys(uid,key_hash,active,name,last4)VALUES('one',$1,true,'test','test')",
      [crypto.createHash('sha256').update(key).digest('hex')],
    );
    app.get('/api-check', require('../API/middleware/auth'), (req, res) => res.json(req.api.uid));
    await request(app).get('/api-check').expect(401);
    await request(app).get('/api-check').set('x-api-key', key).expect(200);
    await run('UPDATE users SET is_locked=true');
    await request(app).get('/api-check').set('x-api-key', key).expect(401);
  });
  await t.test('transaction rollback on write failure', async () => {
    const before = await balance();
    await assert.rejects(
      require('../lib/settle').atomic(pool, async (c) => {
        await c.query('UPDATE users SET balance=0');
        await c.query('SELECT 1/0');
      }),
    );
    assert.equal(await balance(), before);
  });
  await run(`CREATE TABLE referrals(id serial primary key,referrer_uid text,referred_uid text,status text,qualified_at timestamptz,expires_at timestamptz,credited_at timestamptz,disqualified_at timestamptz,transaction_count int,total_spent numeric);
  CREATE TABLE referral_ledger(uid text,type text,amount numeric,referral_id integer,created_at timestamptz default now());
  CREATE TABLE smm_services(id int,provider_service_id int,name text,category text,type text,min int,max int,cancelable boolean,refill boolean,price_ngn_per_1k numeric,active boolean);
  CREATE TABLE smm_orders(id serial primary key,uid text,service_id int,provider_service_id int,link text,comments text,quantity int,status text,amount_ngn numeric,cancelable boolean,created_at timestamptz,updated_at timestamptz,provider_order_id bigint,start_count int,remains int);
  INSERT INTO smm_services VALUES (1,2,'Example','QA','Default',1,5000,true,false,100,true);
  ALTER TABLE transactions ADD COLUMN IF NOT EXISTS customer_id text;
  UPDATE users SET is_locked=false,balance=1000 WHERE uid='one'`);
  await run("UPDATE users SET pin=$1 WHERE uid='one'", [await require('bcrypt').hash('1234', 4)]);
  const qa = express();
  qa.use(express.json(), (req, res, next) => {
    req.session = { user: { uid: 'one' } };
    next();
  });
  require('../lib/serviceGate')(qa, pool);
  qa.use('/spin', require('../routes/spin'));
  qa.use('/ref', require('../routes/referral'));
  await t.test('spin quote, PIN, replay, purchase and play once', async () => {
    const wheel = (await request(qa).get('/spin/status').expect(200)).body.wheel;
    assert.ok(wheel.weights.every((n) => n > 0));
    assert.equal(wheel.weights.length, wheel.segments.length);
    const buy = { quantity: 3, pin: '1234', unitPrice: 50, requestId: crypto.randomUUID() };
    const submit = (b) =>
      request(qa)
        .post('/spin/buy')
        .send({ ...buy, ...b });
    await submit({ unitPrice: 25 }).expect(409);
    await submit({ pin: '0000' }).expect(403);
    assert.deepEqual((await Promise.all([submit(), submit()])).map((r) => r.status).sort(), [200, 409]);
    assert.equal(await balance(), 850);
    const play = { requestId: crypto.randomUUID() };
    await request(qa).post('/spin/spin').send(play).expect(200);
    await request(qa).post('/spin/spin').send(play).expect(409);
    assert.equal((await run('SELECT spin_chances FROM users')).rows[0].spin_chances, 2);
  });
  await t.test('referral events, delayed reward and concurrent withdrawal', async () => {
    const reward = require('../lib/rewards');
    const before = await balance();
    await run(`INSERT INTO referrals(referrer_uid,referred_uid,status,expires_at,transaction_count,total_spent) VALUES('one','friend','pending',now()+interval '1 day',8,800);
  INSERT INTO transactions(uid,request_id,type,status,amount) VALUES ('friend','p1','airtime','success',100),('friend','p2','airtime','success',100)`);
    await Promise.all([1, 2].map(() => reward.record(pool, 'friend', 'p1')));
    assert.equal((await run('SELECT transaction_count FROM referrals')).rows[0].transaction_count, 9);
    await reward.record(pool, 'friend', 'p2');
    assert.equal(await reward.credit(pool), 0);
    await run("UPDATE referrals SET qualified_at=now()-interval '4 days'");
    await Promise.all([reward.credit(pool), reward.credit(pool)]);
    const results = await Promise.all([1, 2].map(() => request(qa).post('/ref/withdraw').send({})));
    assert.equal(results.filter((r) => r.body.success).length, 1);
    assert.equal(await balance(), before + 120);
    await run("INSERT INTO referrals(status,expires_at) VALUES('pending',now()-interval '1 hour')");
    assert.equal(await reward.expire(pool), 1);
    assert.equal(await reward.expire(pool), 0);
  });
  await t.test(
    'social order checkout, timeout, concurrent cancellation settlement and confirmed completion',
    async (t) => {
      env.EXO_API_URL = 'https://social.example.test';
      env.EXO_API_KEY = secret();
      const axios = require('axios');
      let sends = 0;
      t.mock.method(axios, 'post', async () => {
        if (++sends === 2) throw Error('timeout');
        return { data: { order: 12 + sends } };
      });
      qa.use('/api/smm', require('../routes/smm_pannel'));
      const before = await balance();
      const intent = {
        serviceId: 1,
        quotedRate: 100,
        link: 'https://example.test/post',
        quantity: 1000,
        pin: '1234',
        requestId: crypto.randomUUID(),
      };
      const submit = (b) =>
        request(qa)
          .post('/api/smm/order')
          .send({ ...intent, ...b });
      await submit({ pin: '0000' }).expect(403);
      await submit({ quotedRate: 101 }).expect(409);
      const accepted = await submit().expect(202);
      assert.equal(accepted.body.status, 'processing');
      await submit().expect(409);
      assert.equal(sends, 1);
      assert.equal(await balance(), before - 100);
      const settle = require('../lib/social').update;
      await Promise.all(
        [1, 2].map(() => settle(pool, 'one', accepted.body.id, { status: 'Canceled', remains: 1000 })),
      );
      assert.equal(await balance(), before);
      const pending = await submit({ requestId: crypto.randomUUID() }).expect(202);
      assert.equal(pending.body.success, false);
      assert.equal(await balance(), before - 100);
      const done = await submit({ requestId: crypto.randomUUID() }).expect(202);
      await settle(pool, 'one', done.body.id, { status: 'Completed', remains: 0 });
      await settle(pool, 'one', done.body.id, { status: 'Canceled', remains: 1000 });
      assert.equal(await balance(), before - 200);
    },
  );
  await t.test('admin service controls, reports and review access', async () => {
    const firstTV={service:'tv',enabled:true,revision:0,reason:'QA owner enables new service'};
    await post(agent,'switches',firstTV).expect(200);await post(agent,'switches',firstTV).expect(409);await post(agent,'switches',{...firstTV,enabled:false,revision:1}).expect(200);
    const pause = { service: 'spin', revision: 1, enabled: false, reason: 'QA checkout pause' };
    await post(agent, 'switches', pause).expect(200);
    await post(agent, 'switches', pause).expect(409);
    await request(qa).post('/spin/buy').send({}).expect(503);
    await post(agent, 'switches', { ...pause, enabled: true, revision: 2 }).expect(200);
    for (const path of [
      'switches',
      'customer?uid=one',
      'order?id=1',
      'finance',
      'usage',
      'review',
      'deliveries',
      'api',
      'social',
      'customers?state=open',
    ])
      await agent.get(base + path).expect(200);
  });
  await t.test(
    'internal transfer locks both wallets, single replay, external timeout reserves once',
    async () => {
      env.WEALTH_TRADING_API_KEY = secret();
      env.WEALTH_TRADING_URL = 'https://partner.example.test';
      qa.use('/api/transfer', require('../routes/transfer'));
      await run("INSERT INTO users(uid,full_name,balance) VALUES ('second','Other',100)");
      const intent = {
        amount: 50,
        pin: '1234',
        recipient_uid: 'second',
        quoted_percent: 0,
        request_id: crypto.randomUUID(),
      };
      const send = (b) =>
        request(qa)
          .post('/api/transfer/send')
          .send({ ...intent, ...b });
      const balances = async () =>
        Object.fromEntries(
          (await run('SELECT uid,balance FROM users')).rows.map((x) => [x.uid, Number(x.balance)]),
        );
      const before = await balances();
      await send({ recipient_uid: 'one' }).expect(400);
      await send({ amount: '50.001' }).expect(400);
      await send({ quoted_percent: 1 }).expect(409);
      assert.deepEqual((await Promise.all([send(), send()])).map((r) => r.status).sort(), [200, 409]);
      assert.deepEqual(await balances(), { one: before.one - 50, second: 150 });
      const ext = () =>
        request(qa)
          .post('/api/transfer/send-external')
          .send({ ...intent, site_key: 'wealth_trading', account_id: 'QA' });
      answer = 'timeout';
      await ext().expect(202);
      await ext().expect(409);
      assert.equal((await balances()).one, before.one - 100);
      answer = 'success';
    },
  );
  await t.test(
    'CK pending order, mismatched evidence, ownership and verified cancellation race',
    async () => {
      const sql = fs.readFileSync('migrations/006_ck.sql', 'utf8');
      await run(sql);
      await run(sql);
      await run(
        `CREATE TABLE clubkonnect_data_plans(id serial,network_code text,plan_code text,active boolean,name text,provider_price numeric,sell_price numeric,validity text,category text);INSERT INTO clubkonnect_data_plans(network_code,plan_code,active,name,sell_price) VALUES ('01','a',true,'Test',50)`,
      );
      env.CLUBKONNECT_USER_ID = 'qa';
      env.CLUBKONNECT_API_KEY = secret();
      delete env.CLUBKONNECT_CALLBACK_BASE;
      env.PUBLIC_ORIGIN = 'https://shop.example.test';
      let data = { orderid: '111', status: 'ORDER_RECEIVED', statuscode: '100' },
        sends = 0;
      stub('node-fetch', async (url) => {
        if (url.includes('APIDatabundle')) {
          sends++;
          assert.equal(
            new URL(url).searchParams.get('CallBackURL'),
            'https://shop.example.test/api/data/ck/callback',
          );
        }
        return { ok: true, status: 200, json: async () => data };
      });
      qa.use('/api/data/ck', require('../routes/data.clubkonnect'));
      const intent = {
        mobile_network: '01',
        data_plan: 'a',
        mobile_number: '08030000000',
        pin: '1234',
        quoted_price: 50,
        request_id: crypto.randomUUID(),
      };
      const send = (b) =>
        request(qa)
          .post('/api/data/ck/buy')
          .send({ ...intent, ...b });
      const funds = async () =>
        Number((await run("SELECT balance FROM users WHERE uid='one'")).rows[0].balance);
      const before = await funds();
      await send({ quoted_price: 51 }).expect(409);
      const ref = (await send().expect(202)).body.request_id;
      await send().expect(409);
      assert.equal(sends, 1);
      assert.equal(await funds(), before - 50);
      const verify = require('../lib/ck').verify;
      assert.equal(await verify(pool, { uid: 'second', ref }), null);
      data = { orderid: '222', status: 'ORDER_COMPLETED', statuscode: '200' };
      await assert.rejects(verify(pool, { ref }));
      data = { orderid: '111', status: 'ORDER_CANCELLED', statuscode: '400' };
      await Promise.all([verify(pool, { ref }), verify(pool, { ref })]);
      assert.equal(await funds(), before);
      assert.equal((await verify(pool, { ref })).status_mapped, 'refunded');
      data = { orderid: '4321', status: 'ORDER_COMPLETED', statuscode: '200' };
      const confirmed = await send({ request_id: crypto.randomUUID() }).expect(200);
      assert.equal(confirmed.body.status, 'SUCCESS');
      assert.equal(sends, 2);
      assert.equal(await funds(), before - 50);
      const report = (await agent.get(base + 'health').expect(200)).body;
      assert.ok(report.routes.some((x) => x.route === 'Electricity'));
      assert.ok(!JSON.stringify(report).includes(env.CLUBKONNECT_API_KEY));
    },
  );
  await t.test(
    'developer social reservation rolls back with order insert; ambiguity stays reserved',
    async (t) => {
      env.FULFILL_UPSTREAM = 'true';
      const axios = require('axios');
      let sends = 0;
      t.mock.method(axios, 'post', async () => {
        sends++;
        throw Error('Timeout');
      });
      const smm = require('../API/controllers/smm');
      qa.post(
        '/qa-api',
        (req, res, next) => {
          req.api = { uid: 'one' };
          next();
        },
        smm.order,
      );
      await run(
        'ALTER TABLE smm_services ADD COLUMN dripfeed boolean,ADD COLUMN price_ngn_per_1k_api numeric default 100,ADD COLUMN provider_rate_usd_per_1k numeric',
      );
      const send = () =>
        request(qa).post('/qa-api').send({
          serviceId: 1,
          quantity: 1000,
          link: 'https://example.test/post',
          request_id: 'qa-smm',
        });
      const funds = async () =>
        Number((await run("SELECT balance FROM users WHERE uid='one'")).rows[0].balance);
      const before = await funds();
      await send().expect(500);
      assert.equal(await funds(), before);
      assert.equal(sends, 0);
      await run(
        'ALTER TABLE smm_orders ADD COLUMN username text,ADD COLUMN sub_min int,ADD COLUMN sub_max int,ADD COLUMN posts int,ADD COLUMN old_posts int,ADD COLUMN delay int,ADD COLUMN expiry_date date,ADD COLUMN is_subscription boolean,ADD COLUMN request_id text',
      );
      await send().expect(202);
      assert.equal(sends, 1);
      assert.equal(await funds(), before - 100);
      await send().expect(409);
      assert.equal(sends, 1);
      delete env.FULFILL_UPSTREAM;
    },
  );
  await t.test('API social status: single, bulk, cancel, worker, partial and ledger rollback', async (t) => {
    const smm = require('../API/controllers/smm');
    env.FULFILL_UPSTREAM = 'true';
    const auth = (req, res, next) => {
      req.api = { uid: 'one' };
      next();
    };
    qa.get('/social-test/:id', auth, smm.statusOne);
    qa.post('/social-test', auth, smm.statusBulk);
    qa.post('/cancel-test', auth, smm.cancel);
    const states = {};
    let sequence = 9700;
    t.mock.method(require('axios'), 'post', async (url, data) => {
      const params = new URLSearchParams(data);
      const action = params.get('action');
      const ids = (params.get('orders') || '').split(',');
      return {
        status: 200,
        data:
          action === 'add'
            ? { order: ++sequence }
            : action === 'cancel'
              ? ids.map((order) => ({ order, cancel: 1 }))
              : params.get('order')
                ? states[params.get('order')]
                : Object.fromEntries(ids.map((id) => [id, states[id]])),
      };
    });
    await run("UPDATE users SET balance=1000 WHERE uid='one'");
    const buy = async (ref) => {
      await request(qa)
        .post('/qa-api')
        .send({ serviceId: 1, quantity: 1000, link: 'https://example.test/post', request_id: ref })
        .expect(202);
      return (await run('SELECT id FROM smm_orders WHERE request_id=$1', [ref])).rows[0].id;
    };
    const a = await buy('case-cancel'),
      b = await buy('case-partial'),
      c = await buy('case-complete');
    const funds = async () =>
      Number((await run("SELECT balance FROM users WHERE uid='one'")).rows[0].balance);
    const one = async (id) =>
      (
        await request(qa)
          .get('/social-test/' + id)
          .expect(200)
      ).body.data.order;
    const bulk = async () =>
      (
        await request(qa)
          .post('/social-test')
          .send({ orderIds: [a, b, c] })
          .expect(200)
      ).body.data;
    await request(qa)
      .post('/cancel-test')
      .send({ orderIds: [a] })
      .expect(202);
    assert.equal(await funds(), 700);
    states[9701] = { status: 'Canceled', remains: 99 };
    assert.equal((await one(a)).status, 'processing');
    states[9701] = { status: 'Cancelled', remains: 1000 };
    await run("ALTER TABLE smm_orders ADD CONSTRAINT test_order_stop CHECK(status<>'cancelled') NOT VALID");
    assert.equal((await one(a)).status, 'processing');
    assert.equal(await funds(), 700);
    await run('ALTER TABLE smm_orders DROP CONSTRAINT test_order_stop');
    await Promise.all([one(a), bulk()]);
    assert.equal(await funds(), 800);
    states[9702] = { status: 'Partial', remains: 250 };
    states[9703] = { status: 'Completed', order: 9999, remains: 0 };
    delete env.SMM_PARTIAL_FINAL;
    assert.equal((await one(b)).status, 'processing');
    assert.equal((await one(c)).status, 'processing');
    env.SMM_PARTIAL_FINAL = 'true';
    states[9703].order = 9703;
    await smm.runSmmSyncTick();
    const result = await bulk();
    assert.equal(result.find((r) => r.id === b).status, 'partial');
    assert.equal(result.find((r) => r.id === c).remains, 0);
    assert.equal(await funds(), 825);
    states[9703] = { status: 'Cancelled', remains: 1000 };
    await bulk();
    assert.equal((await one(c)).status, 'completed');
    assert.equal(await funds(), 825);
    assert.deepEqual(
      (
        await run("SELECT status FROM api_transactions WHERE request_id LIKE 'case-%' ORDER BY request_id")
      ).rows.map((x) => x.status),
      ['refunded-api', 'completed-api', 'completed-api'],
    );
    delete env.SMM_PARTIAL_FINAL;
    delete env.FULFILL_UPSTREAM;
  });
  const ddl8 = fs.readFileSync('migrations/008_fulfillment.sql', 'utf8');
  await run(ddl8);
  await run(ddl8);
  await run(`ALTER TABLE transactions ADD COLUMN units text,ADD COLUMN value numeric,ADD COLUMN quantity int,ADD COLUMN customer_name text,ADD COLUMN customer_address text,ADD COLUMN band text,ADD COLUMN variation_id text,ADD COLUMN token text,ADD COLUMN provider_response jsonb,ADD COLUMN requery_attempts int,ADD COLUMN resolved_at timestamptz;
    CREATE TABLE epin_vouchers(id serial,uid text,request_id text,amount numeric,voucher_code text UNIQUE,service_type text,service_name text,status text,network text,serial text,value numeric,instruction text,load_pin text,check_balance text,pin_cipher bytea NOT NULL,pin_iv bytea NOT NULL,pin_tag bytea NOT NULL,created_at timestamptz default now());
    CREATE TABLE exampin_products(card_type_id text,card_name text,availability text,provider_amount numeric,user_price numeric);INSERT INTO exampin_products VALUES ('local','QA Exam','In Stock',90,100);UPDATE users SET balance=5000 WHERE uid='one';`);
  env.EPINS_KEY = crypto.randomBytes(32).toString('hex');
  env.EXAMPIN_TOKEN = secret();
  env.EXAMPIN_BASE = 'https://exam.example.test';
  delete env.RESEND_API_KEY;
  const fundsOne = async () =>
    Number((await run("SELECT balance FROM users WHERE uid='one'")).rows[0].balance);
  await t.test(
    'retail ePIN: exact issuance, encrypted vault, replay, stale quote and ambiguous delivery',
    async (t) => {
      const axios = require('axios');
      let count = 0;
      const sample = '1234567890123456';
      t.mock.method(axios, 'post', async () => {
        if (++count === 2) throw Error('timeout');
        if (count === 1) await run("UPDATE users SET balance=balance+10 WHERE uid='one'");
        return { status: 200, data: { pin: sample, serial: '111', quantity: 1, status: 'success' } };
      });
      qa.use('/api/epins', require('../routes/epins'));
      const payload = {
        request_id: crypto.randomUUID(),
        value: 100,
        quantity: 1,
        pin: '1234',
        service_id: 'mtn',
        quoted_rate: 2,
      };
      const order = (b) =>
        request(qa)
          .post('/api/epins/purchase')
          .send({ ...payload, ...b });
      const before = await fundsOne();
      await order({ plan_type: 1013 }).expect(400);
      await order({ quoted_rate: 1 }).expect(409);
      await order({ pin: '2222' }).expect(400);
      const pair = await Promise.all([order(), order()]);
      assert.deepEqual(pair.map((x) => x.status).sort(), [200, 409]);
      assert.equal(count, 1);
      assert.equal(await fundsOne(), before - 88);
      assert.equal(
        Number(
          (
            await run('SELECT balance_after FROM transactions WHERE request_id=$1', [
              pair.find((x) => x.status === 200).body.trx.request_id,
            ])
          ).rows[0].balance_after,
        ),
        before - 88,
      );
      const voucher = (await run('SELECT id,pin_cipher FROM epin_vouchers')).rows[0];
      assert.ok(!voucher.pin_cipher.includes(sample));
      const reveal = (pin) => request(qa).post('/api/epins/reveal').send({ voucher_id: voucher.id, pin });
      await reveal('0000').expect(400);
      assert.equal((await reveal('1234').expect(200)).body.pin, sample);
      for (const quantity of [1, 2, 1]) {
        const pending = await order({ request_id: crypto.randomUUID(), quantity }).expect(202);
        assert.equal(pending.body.status, 'processing');
      }
      assert.equal(await fundsOne(), before - 488);
      assert.equal((await run('SELECT id FROM epin_vouchers')).rowCount, 1);
    },
  );
  await t.test('API vouchers: scoped delivery recovery without plaintext transaction metadata', async () => {
    env.FULFILL_UPSTREAM = 'true';
    const sample = '1234567890123456';
    let sends = 0;
    stub('../API/utils/provider_247', {
      rechargeCard: async () => {
        if (++sends === 2) throw Error('unknown');
        return { [Symbol.for('ia.httpStatus')]: 200, pin: sample, serial: '200', status: 'success' };
      },
    });
    const api = require('../API/controllers/epins');
    const auth = (req, res, next) => {
      req.api = { uid: 'one', scopes: ['read', 'epins'] };
      next();
    };
    qa.post('/dev-epins', auth, api.create);
    qa.get('/dev-epins/:id', auth, api.delivery);
    const send = (id) =>
      request(qa).post('/dev-epins').send({ request_id: id, value: 100, quantity: 1, service_id: 'mtn' });
    const before = await fundsOne();
    await send('cards1').expect(200);
    await send('cards1').expect(409);
    await send('cards2').expect(202);
    assert.equal(await fundsOne(), before - 195);
    assert.equal((await request(qa).get('/dev-epins/cards1').expect(200)).body.pins[0].pin, sample);
    await request(qa).get('/dev-epins/cards2').expect(404);
    assert.ok(
      !JSON.stringify(
        (await run("SELECT meta_data FROM api_transactions WHERE request_id='cards1'")).rows,
      ).includes(sample),
    );
    assert.equal(await require('../lib/fulfillment').retrieve(pool, 'second', 'cards1'), null);
    delete env.FULFILL_UPSTREAM;
  });
  await t.test('exam PIN full batch required, no timeout refund or duplicate dispatch', async () => {
    let calls = 0;
    stub('node-fetch', async () => {
      if (++calls === 2) throw Error('timeout');
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            status: true,
            reference: 'qa',
            cards: [{ pin: '001234', serial_no: '1000' }],
          }),
      };
    });
    qa.use('/exampins', require('../routes/exampins'));
    const order = {
      request_id: crypto.randomUUID(),
      card_type_id: 'local',
      pin: '1234',
      quantity: 1,
      quoted_price: 100,
    };
    const send = (b) =>
      request(qa)
        .post('/exampins/purchase')
        .send({ ...order, ...b });
    const before = await fundsOne();
    await send({ quoted_price: 101 }).expect(409);
    await send().expect(200);
    await send().expect(409);
    await send({ request_id: crypto.randomUUID() }).expect(202);
    await send({ request_id: crypto.randomUUID(), quantity: 2 }).expect(202);
    assert.equal(calls, 3);
    assert.equal(await fundsOne(), before - 400);
  });
  await t.test(
    'Issued web cards: retrieve both real encrypted formats from successful orders only',
    async () => {
      require('../server/vouchers').mount(qa, pool, (req, res) => res.sendStatus(403), {
        epins: require('../routes/epins'),
        exampins: require('../routes/exampins'),
      });
      for (const [type, expected] of [
        ['epin', '1234567890123456'],
        ['exampin', '001234'],
      ]) {
        const history = await request(qa)
          .get('/api/epins/library?type=' + type)
          .expect(200);
        assert.ok(!history.text.includes(expected));
        const order = history.body.orders.find((t) => t.status === 'success' && t.issued === 1);
        assert.ok(order);
        const cards = await request(qa)
          .post('/api/epins/unlock')
          .send({ id: order.id, pin: '1234' })
          .expect(200);
        assert.ok(cards.body.cards[0].pin === expected);
        const waiting = history.body.orders.find((t) => t.status === 'processing');
        assert.ok(waiting);
        await request(qa).post('/api/epins/unlock').send({ id: waiting.id, pin: '1234' }).expect(404);
      }
    },
  );
  await t.test(
    'electricity meter limits, server quote, concurrent submit, pending, explicit refund and token',
    async () => {
      env.AUTOSYNC_WEBHOOK_SECRET = crypto.randomBytes(32).toString('hex');
      let calls = 0;
      stub('../API/utils/provider_autosync', {
        assertElectricityPurchaseConfig: () => {},
        verifyElectricity: async () => ({ data: { customer_name: 'QA', minimum_payable: 100 } }),
        purchaseElectricity: async () => {
          if (++calls === 1) throw Error('timeout');
          return calls === 2
            ? { status: 'failed' }
            : { status: 'success', token: '12345678901234567890', units: '4.1' };
        },
      });
      qa.use('/api/electricity', require('../routes/electricity'));
      const order = {
        request_id: crypto.randomUUID(),
        customer_id: '0001001',
        service_id: 'abuja-electric',
        variation_id: 'prepaid',
        amount: 100,
        pin: '1234',
        quoted_rate: 0.5,
      };
      const send = (b) =>
        request(qa)
          .post('/api/electricity/purchase')
          .send({ ...order, ...b });
      const before = await fundsOne();
      await send({ amount: 50 }).expect(400);
      await send({ quoted_rate: 1 }).expect(409);
      const responses = await Promise.all([send(), send()]);
      assert.deepEqual(responses.map((r) => r.status).sort(), [202, 409]);
      assert.equal(calls, 1);
      assert.equal(responses.find((r) => r.status === 202).body.success, false);
      assert.equal((await send({ request_id: crypto.randomUUID() }).expect(200)).body.trx.status, 'refunded');
      assert.equal(await fundsOne(), before - 99.5);
      assert.equal(
        (await send({ request_id: crypto.randomUUID() }).expect(200)).body.trx.token,
        '12345678901234567890',
      );
      assert.equal(await fundsOne(), before - 199);
    },
  );
  await t.test('signed webhook subscription, individual delivery lease, retry and history', async (t) => {
    const delivery = require('../lib/delivery');
    let delivered = 0;
    const ids = [];
    t.mock.method(delivery, 'send', async (url, headers, body) => {
      ids.push(JSON.parse(body).id);
      assert.ok(headers['X-VTU-Signature']);
      return { ok: ++delivered > 1 };
    });

    const hooks = require('../API/utils/webhooks');
    qa.use('/dev', require('../routes/dev'));
    const event = 'transaction.created';
    await request(qa)
      .post('/dev/webhooks')
      .send({ url: 'https://receiver.example.test/notify', events: [event] })
      .expect(200);
    await hooks.queue('one', 'transaction.status_changed', {});
    await hooks.queue('one', event, { order: 'test' });
    await Promise.all([hooks.drain(1), hooks.drain(1)]);
    assert.equal(delivered, 1);
    await run('UPDATE webhook_outbox SET next_attempt_at=now()');
    await hooks.drain(1);
    assert.equal(ids[0], ids[1]);
    const log = (await request(qa).get('/dev/deliveries').expect(200)).body.rows;
    assert.equal(log.length, 1);
    assert.equal(log[0].status, 'delivered');
  });
  await t.test('transactional delivery queue: failed enqueue cannot commit an orphan debit', async () => {
    const api = require('../API/controllers/_createOrder');
    const before = await fundsOne();
    const order = {
      uid: 'one',
      category: 'airtime',
      product_name: 'Airtime',
      service_id: 'mtn',
      request_id: 'atomic-event',
      baseAmount: 100,
      meta_data: { internal: 'private' },
    };
    await run("ALTER TABLE webhook_outbox ADD CONSTRAINT qa_stop CHECK(status<>'queued') NOT VALID");
    await assert.rejects(api.createOrder(order));
    assert.equal(await fundsOne(), before);
    assert.equal((await run("SELECT 1 FROM api_transactions WHERE request_id='atomic-event'")).rowCount, 0);
    await run('ALTER TABLE webhook_outbox DROP CONSTRAINT qa_stop');
    await api.createOrder(order);
    const events = await run(
      "SELECT payload FROM webhook_outbox WHERE payload->'data'->>'request_id'='atomic-event'",
    );
    assert.equal(events.rowCount, 1);
    assert.ok(!JSON.stringify(events.rows).includes('private'));
    assert.equal(await fundsOne(), before - 100);
  });
  await t.test(
    'Developer airtime: one debit, history settlement, matching API and wallet states',
    async () => {
      const saved = env.FULFILL_UPSTREAM;
      env.FULFILL_UPSTREAM = 'true';
      answer = 'timeout';
      const start = await fundsOne();
      const client = express()
        .use(express.json())
        .post(
          '/',
          (req, res, next) => {
            req.api = { uid: 'one' };
            next();
          },
          require('../API/controllers/airtime').create,
        );
      const go = () =>
        request(client)
          .post('/')
          .send({ request_id: 'air-api-r14', amount: 100, phone: '08030000000', service_id: 'mtn' });
      const reply = await go().expect(202);
      assert.equal(reply.body.code, 'pending');
      await go().expect(409);
      answer = 'success';
      await run("update cafe_ops.air_watch set due=now() where request='air-api-r14'");
      const lookup = express().get(
        '/',
        (req, res, next) => {
          req.api = { uid: 'one' };
          next();
        },
        require('../API/controllers/orders').requery,
      );
      const v = await lookupClient();
      async function lookupClient() {
        return request(lookup).get('/?request_id=air-api-r14').expect(200);
      }
      assert.equal(v.body.status_changed, true);
      assert.equal(v.body.requery_result, 'history_requested');
      assert.equal((await lookupClient()).body.requery_result, 'already_final');
      assert.equal(
        (await run("select status from api_transactions where request_id='air-api-r14'")).rows[0].status,
        'completed-api',
      );
      assert.equal(
        (await run("select status from transactions where request_id='air-api-r14'")).rows[0].status,
        'completed-api',
      );
      assert.equal(await fundsOne(), Number((start - 97.8).toFixed(2)));
      env.FULFILL_UPSTREAM = saved;
      await agent.get(base + 'alerts').expect(200);
      await agent.get(base + 'readiness').expect(200);
    },
  );
  await t.test(
    'owner reconciliation: costs, race, audit, pending restrictions and reversal exclusion',
    async () => {
      const before = await fundsOne();
      const tx = (
        await run(
          `INSERT INTO transactions(uid,request_id,type,status,amount,amount_charged,provider) VALUES ('one','book-qa','airtime','success',100,98,'Test supplier') RETURNING id`,
        )
      ).rows[0];
      const path = 'reconcile?id=' + tx.id;
      const data = (await agent.get(base + path).expect(200)).body;
      const payload = {
        ...data,
        id: tx.id,
        stage: 'matched',
        evidence: 'QA:2026-001',
        provider_cost: '95.25',
        commission: '0.75',
        reason: 'Checked supplier account',
      };
      await post(agent, 'reconcile', { ...payload, provider_cost: '-1' }).expect(400);
      const responses = await Promise.all([
        post(agent, 'reconcile', payload),
        post(agent, 'reconcile', payload),
      ]);
      assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
      const margin = async () =>
        (await agent.get(base + 'finance').expect(200)).body.margins.find(
          (m) => m.provider === 'Test supplier',
        );
      assert.equal(Number((await margin()).contribution), 3.5);
      await run('UPDATE transactions SET amount_charged=90 WHERE id=$1', [tx.id]);
      assert.equal((await margin()).contribution, null);
      await run("UPDATE transactions SET status='processing' WHERE id=$1", [tx.id]);
      assert.equal(await margin(), undefined);
      const changed = (await agent.get(base + path)).body;
      await post(agent, 'reconcile', {
        ...payload,
        ...changed,
        stage: 'matched',
        provider_cost: '95.25',
        commission: '0.75',
      }).expect(409);
      await post(agent, 'reconcile', { ...payload, ...changed, stage: 'escalated' }).expect(200);
      assert.equal(await fundsOne(), before);
      assert.equal(
        (await run("SELECT 1 FROM cafe_ops.audit WHERE action='order.reconciled' AND subject=$1", [tx.id]))
          .rowCount,
        2,
      );
    },
  );
  await t.test(
    'email receipt: PIN, account-only PDF, actual card attachment and mail failures',
    async (t) => {
      await run(
        'ALTER TABLE transactions ADD COLUMN gross_amount numeric,ADD COLUMN package_name text,ADD COLUMN subscription_type text',
      );
      const axios = require('axios');
      let body;
      env.EMAIL_MODE = 'live';
      env.EMAIL_FROM = 'sender@example.test';
      env.RESEND_API_KEY = secret();
      t.mock.method(axios, 'post', async (url, payload) => {
        assert.equal(url, 'https://api.resend.com/emails');
        body = payload;
        return { data: { id: 'test-id' } };
      });
      qa.use('/receipts', require('../routes/transactions'));
      const id = (
        await run("SELECT id FROM transactions WHERE type='epin' AND status='success' AND uid='one' LIMIT 1")
      ).rows[0].id;
      const submit = (fields) =>
        request(qa)
          .post(`/receipts/${id}/email`)
          .send({ include_epins: true, pin: '1234', ...fields });
      await submit({ pin: '5678' }).expect(400);
      await submit({ email: 'other@example.test' }).expect(400);
      assert.equal(body, undefined);
      await submit({}).expect(200);
      assert.ok(Buffer.from(body.attachments[0].content, 'base64').toString('ascii', 0, 4) === '%PDF');
      delete env.RESEND_API_KEY;
      await assert.rejects(require('../email/email').sendEmail({ to: 'qa@example.test' }), /not configured/);
    },
  );
  await t.test(
    'assembled Express application with local Postgres sessions: pages, admin, account and developer flows',
    async () => {
      await run(`CREATE TABLE session(sid varchar PRIMARY KEY,sess json NOT NULL,expire timestamp NOT NULL);
 CREATE TABLE maintenance(is_active boolean,page_path text);
 ALTER TABLE users ADD COLUMN password text,ADD COLUMN reset_token text,ADD COLUMN reset_expiry bigint;
 ALTER TABLE users ALTER COLUMN uid SET DEFAULT 'new';`);
      const revision = fs.readFileSync('migrations/007_session.sql', 'utf8');
      await run(revision);
      await run(revision);
      env.SMS_RELAY_SECRET = secret();
      env.SMS_VERIFIED_SENDERS = 'MTN';
      env.NODE_ENV = 'test';
      env.JOBS_ENABLED = 'false';
      env.BOT_ENABLED = 'false';
      env.SESSION_SECRET = secret();
      env.FULFILL_UPSTREAM = 'false';
      let mail;
      stub('../email/email', {
        sendEmail: async (msg) => {
          mail = msg;
          return { success: true };
        },
      });
      delete require.cache[require.resolve('../server')];
      const live = require('../server').app;
      const visitor = request(live),
        customer = request.agent(live),
        owner = request.agent(live);
      await visitor.get('/dashboard.html').expect(302).expect('Location', '/dashboard');
      await run(`ALTER TABLE sms_inbox ADD COLUMN hash text UNIQUE,ADD COLUMN sender text,ADD COLUMN body text,ADD COLUMN sim text,ADD COLUMN message_time timestamptz,ADD COLUMN received_at timestamptz;
      ALTER TABLE airtime_sales ADD COLUMN created_at timestamptz DEFAULT now();
      INSERT INTO airtime_sales(request_id,uid,network,expected_sender,expected_amount,payout_amount,status,created_at) VALUES('qa-relay','one','MTN','08030000000',100,85,'user_sent',now()-interval '1 minute')`);
      const sms = JSON.stringify({
        message: 'You have received N100 from 08030000000',
        sender: 'MTN',
        time: new Date().toISOString(),
      });
      const stamp = String(Math.floor(Date.now() / 1000));
      const postSMS = () =>
        visitor
          .post('/airtime-callback')
          .set('Content-Type', 'application/json')
          .set('X-IA-Time', stamp)
          .set(
            'X-IA-Signature',
            crypto
              .createHmac('sha256', env.SMS_RELAY_SECRET)
              .update(stamp + '.' + sms)
              .digest('hex'),
          )
          .send(sms);
      await visitor.post('/airtime-callback').send({}).expect(401);
      await Promise.all([postSMS().expect(200), postSMS().expect(200)]);
      assert.equal(
        (await run(`SELECT request_id FROM transactions WHERE request_id='qa-relay'`)).rowCount,
        1,
      );
      const rehearsal = require('node:child_process').spawnSync(process.execPath, ['test/production.cjs'], {
        cwd: process.env.CAFE_BUILD_DIR || process.cwd(),
        timeout: 15000,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          USER: process.env.USER,
          CAFE_TEST_SOCKET: socket,
          CAFE_QA_DB: name,
        },
      });
      assert.equal(rehearsal.status, 0, rehearsal.stderr.slice(-450));
      assert.match(rehearsal.stdout, /Production rehearsal passed/);
      await visitor.get('/healthz').expect(200);
      await visitor.get('/readyz').expect(200);
      const preflight = require('../lib/preflight');
      assert.deepEqual(await preflight.schema(pool), []);
      await run('ALTER TABLE cafe_ops.voucher_receipts RENAME TO qa_offline');
      try {
        await visitor.get('/readyz').expect(503);
        assert.ok((await preflight.schema(pool)).includes('cafe_ops.voucher_receipts.uid'));
      } finally {
        await run('ALTER TABLE cafe_ops.qa_offline RENAME TO voucher_receipts');
      }
      await visitor.get('/dashboard').expect(302);
      await visitor.get('/api/admin/ops/me').expect(401);
      for (const [, path] of fs
        .readFileSync('public/sitemap.xml', 'utf8')
        .matchAll(/<loc>https:\/\/iacafe\.com\.ng([^<]+)<\/loc>/g))
        await visitor.get(path).expect(200).expect('Content-Type', /html/);
      await visitor.head('/app.apk').expect('Content-Type', /android.package/);
      await visitor.get('/admin').expect(200);
      await owner
        .post('/admin/login')
        .type('form')
        .send({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASS })
        .expect(302)
        .expect('Location', '/admin/operations');
      await owner.get('/admin/operations').expect(200);
      for(const legacy of ['josseyfey-refund','price-rules','smm-pannel','system-health','terms','virtual-accounts','webhooks','transactions','transactions/pending','data-plans','pricing','ck-plans','provider-sync','247api-plans','campaign','josseyfey-data'])await owner.get('/admin/'+legacy).expect(302).expect('Location',/^\/admin\//);
      await owner.get('/api/admin/ops/rates').expect(200);
      const menu = fs.readFileSync('admin/assets/partials/menu.html', 'utf8');
      for (const href of new Set([...menu.matchAll(/href="(\/admin\/[^"#]+)/g)].map((m) => m[1])))
        if (href !== '/admin/logout') await owner.get(href).expect(200).expect('Content-Type', /html/);
      const account = {
        email: 'new@example.test',
        phone: '08030000000',
        password: secret(),
        fullName: 'Test account',
      };
      await customer.post('/register').type('form').send(account).expect('Location', /terms/);
      await customer
        .post('/register')
        .type('form')
        .send({ ...account, terms: 'on' })
        .expect('Location', '/dashboard');
      await customer.get('/dashboard').expect(200);
      await customer.get('/api/dashboard').expect(200);
      await customer.get('/api/withdrawal/config').expect(200);
      if(process.env.EXTRA_READS)await require('./read-routes.cjs')({customer,visitor,owner,run});
      await owner.get('/api/admin/ops/business').expect(200);
      await customer.get('/api/support/address').expect(200);
      for(const path of ['getting-started','wallet','airtime','data','budget-data','electricity','cable','betting','epins','smm','verify','a2c','orders','webhooks'])await customer.get('/docs/'+path).expect(200);
      for(const path of ['/airtime','/tv','/data','/giveaways','/epins','/exam','/transactions','/fund','/spin','/profile','/support','/withdraw','/transfer','/electricity','/more','/airtime-to-cash','/airtime-cash','/refer','/tickets','/social-boost','/qr','/access','/bulk','/inbox','/schedules','/community'])await customer.get(path).expect(200).expect('Content-Type',/html/);
      for(const path of ['overview','switches','activity','orders','review','customers','audit','team','api','usage','readiness','health'])await owner.get(base+path).expect(200);

      await customer
        .get('/data')
        .expect(200)
        .expect(/Budget Data/);
      for (const path of ['/data2','/datack','/josseyfey-data','/data3','/data4'])
        await customer.get(path).expect(302).expect('Location', '/data');
      await customer.get('/api/notifications').expect(200);
      assert.equal((await customer.get('/api/fund/fee-meta').expect(200)).body.paga_pct, 1.1);
      await customer.get('/api/admin/ops/me').expect(401);
      await customer.get('/api/rbs/plans?network_id=1').expect(410);
      await customer.get('/api/jossyfey/plans').expect(410);await customer.get('/api/data/ck/plans').expect(410);
      await customer.get('/tv').expect(200).expect(/tvVerify/);await customer.get('/dashboard').expect(/href="\/tv"/);
      const created = (
        await customer
          .post('/api/dev/api-keys')
          .send({ name: 'Test app', scopes: ['read'] })
          .expect(200)
      ).body.key;
      const key = created.value;
      const list = (await customer.get('/api/dev/api-keys').expect(200)).body.keys;
      assert.equal(list.length, 1);
      assert.ok(!JSON.stringify(list).includes(key));
      await visitor.get('/devapi/v1/whoami').set('x-api-key', key).expect(200);
      await visitor
        .get('/devapi/v1/whoami')
        .set('Authorization', 'Bearer ' + key)
        .expect(200);
      await visitor.post('/devapi/v1/airtime').set('x-api-key', key).send({}).expect(403);
      assert.ok((await customer.get('/api/dev/usage').expect(200)).body.rows.some((x) => x.status === 403));
      await customer.delete('/api/dev/api-keys/' + list[0].id).expect(200);
      await visitor.get('/devapi/v1/whoami').set('x-api-key', key).expect(401);
      await customer.get('/api/dashboard').expect(200);
      await visitor.post('/forgot').type('form').send({ email: account.email }).expect(302);
      const token = mail.html.match(/reset\/([0-9a-f]{64})/)[1];
      assert.notEqual(
        (await run("SELECT reset_token FROM users WHERE uid='new'")).rows[0].reset_token,
        token,
      );
      const password = secret();
      await visitor
        .post('/reset/' + token)
        .type('form')
        .send({ password })
        .expect('Location', /^\/login/);
      await visitor
        .post('/reset/' + token)
        .type('form')
        .send({ password })
        .expect('Location', /^\/forgot/);
      await customer.get('/api/dashboard').expect(403);
      await customer
        .post('/login')
        .type('form')
        .send({ email: account.email, password })
        .expect('Location', '/dashboard');
      await customer.get('/api/dashboard').expect(200);
      const sessions = (await owner.get('/api/admin/sessions-admin').expect(200)).body.data;
      const entry = sessions.find((r) => r.user.uid === 'new');
      assert.ok(entry.handle);
      assert.ok(!entry.raw && !entry.sid);
      await owner
        .delete('/api/admin/sessions-admin/' + entry.handle)
        .send({ reason: 'QA forced sign-out' })
        .expect(200);
      await customer.get('/dashboard').expect(302);
    },
  );
  await t.test(
    'conversion claim: one send across concurrent requests, timeout and ambiguous evidence held, matched credit atomic',
    async () => {
      const provider = require('../API/utils/provider_amaksub'),
        original = provider.a2cTransfer,
        key = env.TWOFAST_API_KEY;
      const { convert, recent } = require('../lib/conversion');
      env.TWOFAST_API_KEY = secret();
      await run(`CREATE TABLE a2c_sessions(id int primary key, uid text, phone_number text, network_id int,network_name text,otp_verified boolean,client_id text,step int,expires_at timestamptz,updated_at timestamptz);
    CREATE TABLE IF NOT EXISTS a2c_transactions(id serial,request_id text unique,uid text,phone_number text,network_id int,network_name text,amount numeric,charge_percent numeric,flat_fee numeric,total_charge numeric,payout_amount numeric,balance_before numeric,balance_after numeric,status text,provider text,provider_response jsonb,message text,completed_at timestamptz,created_at timestamptz default now());
    insert into users(uid,balance) values('conv',0);
    insert into a2c_sessions select n,'conv','0800000000'||n,1,'mtn',true,'approved',2,now()+interval '10 minutes',now() from generate_series(1,7) n`);
      let sends = 0,
        mode = 'ok';
      provider.a2cTransfer = async ({ reference, amount }) => {
        sends++;
        if (mode === 'timeout') throw Error('timeout');
        return {
          [Symbol.for('ia.httpStatus')]: mode === '202' ? 202 : 200,
          reference: mode === 'wrong' ? 'wrong' : reference,
          amount,
          status: mode === 'text' ? undefined : 'success',
          message: mode === 'text' ? 'not successful' : 'confirmed',
        };
      };
      async function pay(id, channel = 'web') {
        const rate = await require('../lib/rates').conversion(pool, channel);
        const amount = 1000,
          flatFee = amount < rate.threshold ? rate.flat : 0,
          totalCharge = (amount * rate.charge) / 100 + flatFee;
        const session = (await run('select * from a2c_sessions where id=$1', [id])).rows[0];
        return convert(pool, {
          uid: 'conv',
          session,
          amount,
          pin: '1234',
          charges: { chargePercent: rate.charge, flatFee, totalCharge, payout: amount - totalCharge },
          channel,
          request: 'testconv' + id,
        });
      }
      try {
        const race = await Promise.all([pay(1), pay(1)]);
        assert.deepEqual(race.map((r) => r.code).sort(), [200, 409]);
        assert.equal(sends, 1);
        const api = await pay(2, 'api');
        assert.equal(api.code, 200);
        const expected = race.find((r) => r.code === 200).data.payout + api.data.payout;
        for (const [i, m] of ['timeout', 'wrong', 'text', '202'].entries()) {
          mode = m;
          assert.equal((await pay(i + 3)).code, 202);
          assert.equal((await pay(i + 3)).code, 409);
        }
        mode = 'ok';
        await run(`alter table a2c_transactions add constraint no_credit check(request_id<>'testconv7')`);
        assert.equal((await pay(7)).code, 202);
        assert.equal(sends, 7);
        assert.equal(
          Number((await run("select balance from users where uid='conv'")).rows[0].balance),
          expected,
        );
        assert.equal((await recent(pool, 'conv', 10)).filter((x) => x.status === 'pending').length, 5);
        assert.equal((await run("select * from transactions where uid='conv'")).rowCount, 2);
      } finally {
        provider.a2cTransfer = original;
        if (key === undefined) delete env.TWOFAST_API_KEY;
        else env.TWOFAST_API_KEY = key;
      }
    },
  );
 await t.test('Owner: versioned business profile, controls and pending decisions',async()=>{
 await require('./owner.cjs')({run,pool,agent,post,base,app});
 });
});

test('all service switches on does not bypass the production hold, missing receipts or a bad origin', () => {
  const switches = require('../lib/serviceGate').services.map((service) => ({ service, enabled: true }));
  assert.equal(switches.length, 11);
  const env = {
    NODE_ENV: 'production',
    TWOFAST_API_KEY: 'fixture',
    CLUBKONNECT_USER_ID: 'set',
    CLUBKONNECT_API_KEY: 'set',
    PUBLIC_ORIGIN: 'http://not-https.test',
  };
  const report = () => require('../lib/serviceHealth').evaluate(env, switches, 0);
  assert.ok(report().every((r) => r.action.includes('CHECKOUT_ENABLED')));
  env.CHECKOUT_ENABLED = 'true';
  const routes = report();
  assert.ok(switches.every((x) => routes.some((r) => r.service === x.service)));
  assert.equal(routes.find((r) => r.route === 'Airtime · 2FAST').setting, 'Prerequisites present');
  assert.match(routes.find((r) => r.route === 'Developer airtime').action, /FULFILL/);
  assert.match(routes.find((r) => r.route === 'Cable TV').action, /VTU_TOKEN/);
  assert.match(routes.find((r) => r.route === 'Budget Data').action, /eligible/);
  assert.equal(require('../lib/paymentState').label('unknown'), 'Requires review');
  assert.equal(require('../lib/paymentState').state('reversed-api'), 'reversed');
});
test('conversion OTP: dynamic identifier must accompany authorized skip or verification', () => {
  const { authorization } = require('../lib/conversion');
  const ok = { status: 'success', identifier: 'fixture', [Symbol.for('ia.httpStatus')]: 200 };
  assert.equal(authorization({ ...ok, skip_otp: 'false' }).skip, false);
  assert.equal(authorization({ ...ok, skip_otp: true }).id, 'fixture');
  assert.equal(authorization({ ...ok, status: 'failed' }, true), null);
  assert.equal(authorization({ ...ok, identifier: null }, true), null);
  assert.equal(authorization({ ...ok, [Symbol.for('ia.httpStatus')]: 202 }), null);
});
test('status ambiguity stays pending', () => {
  const classify = require('../lib/dataOutcome');
  for (const body of [
    { success: true },
    { status: 'success', data: { status: 'failed' } },
    { message: 'processed successfully' },
    { status: 'success', code: 202 },
    { status: 'success', [Symbol.for('ia.httpStatus')]: 202 },
    { status: 'failed', success: true },
  ])
    assert.equal(classify(body, 200), 'PROCESSING');
  assert.equal(classify({ status: 'success' }, 200), 'SUCCESS');
  assert.equal(classify({ status: 'failed' }, 400), 'FAILED');
});
