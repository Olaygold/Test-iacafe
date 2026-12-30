// Disposable PostgreSQL only. A new empty database is created and dropped on a private local socket.
const assert = require('node:assert/strict'),
  { Pool } = require('pg'),
  fs = require('fs'),
  express = require('express'),
  request = require('supertest'),
  crypto = require('crypto');
const host = process.env.COMMUNITY_TEST_SOCKET;
assert(host?.startsWith('/tmp/') && process.env.NODE_ENV === 'test');
const db = 'community_' + crypto.randomBytes(8).toString('hex'),
  config = { host, user: 'qa', database: 'postgres', ssl: false, port: 5432 };
const admin = new Pool(config),
  pool = new Pool({ ...config, database: db });
Object.assign(process.env, {
  RESEND_API_KEY: '',
  EMAIL_MODE: 'off',
  AIRTIME_DEFAULT_PROVIDER: 'vtu2',
  A247_API_KEY: 'fixture',
  GIVEAWAYS_ENABLED: 'true',
  PLAN_TEST_LEGACY_FIXTURE: 'true',
  QR_PICTURES_ENABLED: 'true',
});
require.cache[require.resolve('../db')] = { exports: { pool } };
const g = require('../lib/gifts'),
  rw = require('../lib/rewards');
const app = express();
app.use(express.json({ limit: '1mb' }), (req, res, next) => {
  req.session = { user: req.headers.uid ? { uid: req.headers.uid } : null };
  next();
});
app.use('/api/community', require('../routes/community')(pool));
app.use('/api/tickets', require('../routes/tickets').router);
app.use('/api/referral', require('../routes/referral'));
app.use('/api/pricing', require('../routes/pricing'));
const sql = (s) => pool.query(s),
  one = async (s) => (await sql(s)).rows[0],
  read = (n) => fs.readFileSync('migrations/' + n + '.sql', 'utf8');
async function run() {
  await admin.query('create database ' + db);
  await sql(
    `create schema cafe_ops;create table users(uid text primary key,balance numeric,pin text,is_locked boolean default false,email text,full_name text,phone text,last_active_at timestamptz);create table transactions(uid text,request_id text unique,type text,status text,amount numeric,fee numeric,balance_before numeric,balance_after numeric,transaction_ref text unique,amount_charged numeric,created_at timestamptz default now());create table cafe_ops.rates(key text primary key,value numeric,unit text);create table cafe_ops.switches(service text,enabled boolean);insert into cafe_ops.switches values('airtime',true),('data',true);create table api247_data_plans(id int,network_id int,network_name text,name text,validity text,data_type text,data_plan text,user_price numeric,api_user_price numeric,provider text,active boolean);insert into api247_data_plans values(1,1,'MTN','2 GB','30 days','Direct','A',500,480,'VTU 2',true);create table cafe_ops.referral_events(uid text,request_id text,primary key(uid,request_id));create table cafe_ops.reward_quotes(referral_id text primary key,amount numeric);insert into cafe_ops.rates values('incentives.web.referral',120,'NGN');`,
  );
  await sql(
    'BEGIN;' +
      read('001_operations')
        .split('INSERT INTO cafe_ops.rates(key,value,unit) VALUES')
        .slice(1)
        .map((t) => 'INSERT INTO cafe_ops.rates(key,value,unit) VALUES' + t)
        .join(''),
  );
  await sql(
    `create table cafe_ops.audit(id bigserial,action text,subject text,current_value jsonb,actor text,reason text,previous jsonb)`,
  );
  for (let i = 0; i < 2; i++) await sql(read('010_community'));
  await sql('create table notifications(uid text,title text,body text,data jsonb)');
  for (let i = 0; i < 2; i++) await sql(read('015_giveaway_notices'));
  await pool.query("insert into users(uid,balance,pin) values('host',5000,$1),('friend',2000,$1)", [
    await require('bcrypt').hash('1234', 4),
  ]);
  await sql(read('011_mail'));
  const body = {
    pin: '1234',
    mode: 'instant',
    key: 'mtn',
    slots: 2,
    face: 100,
    unit: 9800,
    nonce: g.id(),
    ends: new Date(Date.now() + 3600000).toISOString(),
  };
  const wallet = async () => Number((await one("select balance from users where uid='host'")).balance);
  await assert.rejects(g.create(pool, 'host', { ...body, pin: '0000' }));
  await assert.rejects(g.create(pool, 'host', { ...body, unit: 1 }));
  await assert.rejects(g.create(pool, 'host', { ...body, slots: 100 }));
  const [a, b] = await Promise.all([1, 2].map(() => g.create(pool, 'host', body)));
  assert.equal(a.code, b.code);
  assert.equal(await wallet(), 4804);
  const join = (phone) => request(app).post('/api/community/join').send({ code: a.code, phone });
  const entries = await Promise.all(
    ['08012345678', '+2348012345678', '08011111111', '08111111111'].map(join),
  );
  assert.equal(entries.filter((r) => r.status === 200).length, 2);
  let calls = 0;
  const send = async () => (++calls === 1 ? 'SUCCESS' : 'FAILED');
  await Promise.all([1, 2, 3].map(() => g.dispatch(pool, send)));
  assert.equal(calls, 2);
  assert.equal(await wallet(), 4902);
  const d = await g.create(pool, 'host', {
    ...body,
    nonce: g.id(),
    mode: 'draw',
    key: 'plan-1',
    label: 'MTN · 2 GB · 30 days',
    unit: 50000,
    slots: 2,
  });
  const receipt = await g.join(pool, d.code, '08012345678');
  await assert.rejects(g.join(pool, d.code, '2348012345678'));
  await sql("update cafe_ops.gifts set ends=now()-interval '1 second'");
  await Promise.all([g.close(pool), g.close(pool)]);
  assert.equal(await wallet(), 4402);
  await g.dispatch(pool, async () => {
    throw Error('offline');
  });
  assert.equal(await g.dispatch(pool, send), false);
  assert.equal(await wallet(), 4402);
  assert(await g.resolve(pool, receipt.receipt, 'failed', 'verified'));
  assert(!(await g.resolve(pool, receipt.receipt, 'failed', 'verified')));
  assert.equal(await wallet(), 4902);
  console.log(
    'PASS migration twice, price, PIN, funds, concurrent reserve, guest joins, dispatch, draw, returns and unknown outcome',
  );
  const stalled = await g.create(pool, 'host', { ...body, slots: 1, nonce: g.id() });
  await g.join(pool, stalled.code, '08000000001');
  await pool.query("update cafe_ops.gifts set ends=now()-interval '25 hours' where code=$1", [stalled.code]);
  await g.tick(pool);
  await g.tick(pool);
  assert.equal(await wallet(), 4902);
  const post = (url, data, uid = 'host') =>
    request(app)
      .post('/api/tickets/' + url)
      .set('uid', uid)
      .send(data);
  const event = await post('events', {
    name: 'Market day',
    starts_at: new Date().toISOString(),
    capacity: 2,
  });
  assert(event.body.event?.can_manage);
  assert(!event.body.event.private_key_jwk);
  const type = await post('events/1/ticket-types', { name: 'Standard', price: 500, quantity_total: 2 });
  assert(type.body.success);
  const buy = { ticket_type_id: 1, quantity: 1, quoted_price: 500, pin: '1234', nonce: g.id() };
  assert.equal((await post('purchase', buy)).status, 400);
  assert.equal((await post('purchase', { ...buy, pin: '1111' }, 'friend')).status, 400);
  const orders = await Promise.all([1, 2].map(() => post('purchase', buy, 'friend')));
  assert.equal(orders[0].body.tickets.length, 1);
  assert.deepEqual(orders[0].body, orders[1].body);
  assert.equal(await wallet(), 5392);
  const png = await request(app).get('/api/tickets/1/qr.png').set('uid', 'friend').expect(200);
  const pic = require('pngjs').PNG.sync.read(png.body),
    token = require('jsqr')(pic.data, pic.width, pic.height).data;
  assert((await post('claim', { mode: 'in', token })).body.ok);
  assert(!(await post('claim', { mode: 'in', token })).body.ok);
  assert((await post('claim', { mode: 'out', token })).body.ok);
  console.log('PASS event, stock, checkout, replay, QR decode, entry, duplicate and exit');
  const register = (ref) => require('../lib/settle').atomic(pool, (c) => rw.attribute(c, 'friend', ref));
  assert(!(await register('friend')));
  assert(!(await register('missing')));
  assert(await register('host'));
  assert(!(await register('host')));
  assert.equal((await one("select referred_by from users where uid='friend'")).referred_by, 'host');
  await sql(
    "insert into transactions(uid,request_id,status,amount,type) select 'friend','T'||n,'success',100,'airtime' from generate_series(1,10)n",
  );
  for (let n = 1; n <= 10; n++) await rw.record(pool, 'friend', 'T' + n);
  await rw.record(pool, 'friend', 'T1');
  assert.equal((await one('select status from referrals')).status, 'qualified');
  await sql("update referrals set qualified_at=now()-interval '4 days'");
  await Promise.all([rw.credit(pool), rw.credit(pool)]);
  const overview = await request(app).get('/api/referral/overview').set('uid', 'host').expect(200);
  assert.equal(overview.body.available_balance, 120);
  await Promise.all(
    [1, 2].map(() => request(app).post('/api/referral/withdraw').set('uid', 'host').expect(200)),
  );
  assert.equal(await wallet(), 5512);
  console.log('PASS referral qualification, credit and competing wallet withdrawals');
  assert.equal((await request(app).get('/api/pricing/meta')).body.meta.airtime_discount_user, 2);
  assert.equal((await request(app).get('/api/pricing/budget-data/plans?network_id=1')).body.items.length, 1);
  console.log('PASS price and plan APIs');
  const prize = await g.create(pool, 'host', { ...body, slots: 1, nonce: g.id(), mode: 'draw' });
  await assert.rejects(g.join(pool, prize.code, '08010000001', 'host'));
  await pool.query("insert into users(uid,balance) values ('f2',0),('f3',0)");
  for (const [i, uid] of ['friend', 'f2', 'f3'].entries())
    await request(app)
      .post('/api/community/join')
      .set('uid', uid)
      .send({ code: prize.code, phone: '0801000000' + (i + 1) })
      .expect(200);
  await assert.rejects(g.join(pool, prize.code, '08010000004', 'friend'));

  await sql("update cafe_ops.gifts set ends=now()-interval '1 second'");
  await g.close(pool);
  assert.equal((await one("select count(*)::int n from cafe_ops.entries where state='missed'")).n, 2);
  const notices = async (state) =>
    Number(
      (
        await pool.query(
          "select count(*) n from notifications where data->>'giveaway'=$1 and data->>'state'=$2",
          [prize.code, state],
        )
      ).rows[0].n,
    );
  assert.equal(await notices('entered'), 3);
  assert.equal(await notices('queued'), 1);
  assert.equal(await notices('missed'), 2);
  assert.equal(
    (await pool.query("select 1 from notifications where uid='host' and data->>'giveaway'=$1", [prize.code]))
      .rowCount,
    1,
  );
  console.log('PASS entrant, winner, non-winner and host notices; account duplicate and host held');
  const air = require('../routes/airtime');
  let sent;
  air.sendGift = async (...args) => {
    sent = args;
    return { raw: { status: 'success' } };
  };
  await sql("update cafe_ops.switches set enabled=false where service='airtime'");
  await g.dispatch(pool);
  assert(!sent);
  await sql('update cafe_ops.switches set enabled=true');
  await g.dispatch(pool);
  assert.equal(sent[0], '247');
  assert.equal(sent[3], 'mtn');
  assert.equal(sent[4], 100);
  const bundle = await g.create(pool, 'host', {
    ...body,
    slots: 1,
    nonce: g.id(),
    key: 'plan-1',
    label: 'MTN · 2 GB · 30 days',
    unit: 50000,
  });
  await g.join(pool, bundle.code, '08012345678');
  const registry = require('../API/utils/provider_registry');
  let order;
  registry.getProvider('VTU 2').buyData = async (args) => {
    order = args;
    return { status: 'success' };
  };
  await g.dispatch(pool);
  assert.equal(order.data_plan, 'A');
  assert.equal(order.network, 1);
  assert.equal(order.phone, '08012345678');
  assert.equal(await notices('delivered'), 1);
  console.log('PASS random selection, service pause, mocked airtime and data adapter arguments');
  const extra = await g.create(pool, 'host', { ...body, nonce: g.id(), slots: 1 });
  const held = await g.join(pool, extra.code, '08012345671', 'friend');
  await g.dispatch(pool, async () => 'PROCESSING');
  await pool.query('update cafe_ops.entries set air_due=case when id=$1 then now() else null end', [
    held.receipt,
  ]);
  let checks = 0;
  const confirm = async (r, history) => {
    assert.equal(history, true);
    assert.equal(r.reference, 'G' + held.receipt);
    checks++;
    return 'success';
  };
  await Promise.all([g.checkAir(pool, confirm), g.checkAir(pool, confirm)]);
  assert.equal(checks, 1);
  assert.equal(
    (await pool.query('select state from cafe_ops.entries where id=$1', [held.receipt])).rows[0].state,
    'delivered',
  );
  console.log('PASS giveaway history claim under concurrency, one verification without redispatch');
  await sql(read('012_plan_centre'));
  const owner = express();
  owner.use(express.json(), (req, res, next) => {
    req.session = { admin: { role: 'admin', email: 'fixture@example.test', loginTime: Date.now() } };
    next();
  });
  process.env.ADMIN_EMAIL = 'fixture@example.test';
  require('../server/operations').mount(owner, pool);
  const gift = await g.create(pool, 'host', { ...body, nonce: g.id(), slots: 1 });
  const entry = await g.join(pool, gift.code, '08012345678');
  await g.dispatch(pool, async () => 'PROCESSING');
  const url = '/api/admin/ops/prizes',
    api = () =>
      request(owner)
        .post(url)
        .set('X-IA-Console', '1')
        .send({
          id: entry.receipt,
          reference: 'G' + entry.receipt,
          code: gift.code,
          decision: 'refund',
          reason: 'Confirmed failed prize',
          evidence: 'QA-prize-123',
          confirm: true,
        });
  await api().expect(409);
  await pool.query(`update cafe_ops.entries set updated_at=now()-interval '12 minutes' where id=$1`, [
    entry.receipt,
  ]);
  const [detail] = (
    await request(owner)
      .get(url + '?code=' + gift.code)
      .expect(200)
  ).body;
  assert.equal(detail.eligible, true);
  const funds = await wallet();
  assert.deepEqual((await Promise.all([api(), api()])).map((r) => r.status).sort(), [200, 409]);
  assert.equal(await wallet(), funds + 98);
  const cfg = (await request(owner).get('/api/admin/ops/business').expect(200)).body;
  const save = (hosting) =>
    request(owner)
      .post('/api/admin/ops/business')
      .set('X-IA-Console', '1')
      .send({ ...cfg, hosting, reason: 'QA hosting controls' });
  Object.assign(cfg, (await save(false).expect(200)).body);
  await request(app)
    .post('/api/community/host')
    .set('uid', 'host')
    .send({ ...body, nonce: g.id() })
    .expect(409);
  await save(true).expect(200);
  console.log('PASS owner hosting pause and timed prize decision race: one host return');
  if (process.env.BROWSER_QA) await require('./community-browser.cjs')(app, pool);
}
run()
  .catch((e) => {
    console.error(e.message, e.stack.split('\n').slice(1, 4));
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
    await admin.query('drop database if exists ' + db);
    await admin.end();
  });
