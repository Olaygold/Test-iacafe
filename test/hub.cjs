'use strict';
// Disposable socket only. No vendor network, enrollment, mail, or wallet traffic.
const assert = require('node:assert/strict'),
  { Pool } = require('pg'),
  fs = require('fs'),
  express = require('express'),
  session = require('express-session'),
  request = require('supertest'),
  crypto = require('crypto'),
  bcrypt = require('bcrypt'),
  jose = require('jose');
const host = process.env.CAFE_TEST_SOCKET;
assert(/^\/tmp\/[\w-]+$/.test(host) && process.env.NODE_ENV === 'test');
const db = 'hub_' + crypto.randomBytes(6).toString('hex'),
  root = new Pool({ host, user: process.env.USER, database: 'postgres', ssl: false }),
  pool = new Pool({ host, user: process.env.USER, database: db, ssl: false });
const q = (s, ...args) => pool.query(s, args),
  one = async (...a) => (await q(...a)).rows[0];
const stub = (n, x) => (require.cache[require.resolve(n)] = { exports: x, loaded: true });
stub('../db', { pool });
const rnd = () => crypto.randomUUID();
const { digest } = require('../server/hub/core');
Object.assign(process.env, {
  ADMIN_EMAIL: 'owner@example.test',
  EMAIL_MODE: 'off',
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: rnd(),
  APPLE_PRIVATE_KEY: rnd(),
  APPLE_TEAM_ID: rnd(),
  APPLE_KEY_ID: rnd(),
  APPLE_SERVICES_ID: 'apple-id',
  PUBLIC_ORIGIN: 'https://example.test',
  TWILIO_ACCOUNT_SID: rnd(),
  TWILIO_AUTH_TOKEN: rnd(),
  TWILIO_VERIFY_SERVICE_SID: rnd(),
  AIRTIME_DEFAULT_PROVIDER: 'amaksub',
  TWOFAST_API_KEY: rnd(),
  TWOFAST_WEBHOOK_SECRET: rnd(),
  SUMSUB_SANDBOX_TOKEN: rnd(),
  SUMSUB_SANDBOX_WEBHOOK: rnd(),
  SUMSUB_SANDBOX_SECRET: rnd(),
  KYC_AES_KEY: crypto.randomBytes(32).toString('hex'),
  CHECKOUT_ENABLED: 'true',
  FULFILL_UPSTREAM: 'true',
  HUB_WORKER_ENABLED: 'true',
  JOBS_ENABLED: 'false',
  PLAN_TEST_LEGACY_FIXTURE: 'false',
});
const { net } = require('node:net');
global.fetch = async () => {
  throw Error('External access prohibited');
};
stub('node-fetch', global.fetch);
const worker = require('../server/hub/automation'),
  app = express(),
  hub = require('../server/hub'),
  kyc = require('../server/hub/kyc'),
  identity = require('../server/hub/identity');
app.post('/kyc/:mode', express.raw({ type: 'application/json' }), kyc.hook(pool));
app.post('/fast', express.raw({ type: 'application/json' }), require('../server/plans/webhook')(pool));
app.use(express.json(), session({ secret: rnd(), resave: false, saveUninitialized: false }));
app.use((req, res, next) => {
  if (req.get('actor')) req.session.user = { uid: req.get('actor') };
  if (req.get('owner') === 'yes')
    req.session.admin = { role: 'admin', email: process.env.ADMIN_EMAIL, loginTime: Date.now() };
  next();
});
let kycID;
app.use(
  '/api/hub',
  hub.router(pool, {
    identity: {
      sms: async (n, code) => !code || code === '123456',
      exchange: async () => ({ sub: 'subject-one', email: 'one@example.test' }),
    },
    kyc: async (mode, path, b) => {
      assert.equal(mode, 'sandbox');
      kycID = b.userId;
      return { url: 'https://api.sumsub.com/websdk/test' };
    },
  }),
);
app.use('/api/admin/hub', require('../server/hub/admin')(pool));
app.use('/devapi/v1', require('../API'));
const customer = request.agent(app),
  anon = request.agent(app),
  admin = request.agent(app),
  auth = (path, body, agent = customer) =>
    agent
      .post('/api/hub' + path)
      .set('X-IA-Hub', '1')
      .set('Idempotency-Key', rnd())
      .send(body),
  owner = (path, b) =>
    admin
      .post('/api/admin/hub/' + path)
      .set('owner', 'yes')
      .set('X-IA-Hub', '1')
      .send({ ...b, reason: 'Owner QA control' }),
  dev = (path, b, token = 'example-api', nonce = rnd()) => {
    const r = request(app)
      [b ? 'post' : 'get']('/devapi/v1' + path)
      .set('X-API-Key', token)
      .set('Idempotency-Key', nonce);
    return b ? r.send(b) : r;
  };
async function ok(r) {
  const a = await r;
  if (a.status !== 200)
    throw Error(a.status + ': ' + (a.body?.message || a.body.error?.code || 'unexpected'));
  return a.body;
}
async function main() {
  await root.query('CREATE DATABASE ' + db);
  try {
    const sql = (n) => q(fs.readFileSync('migrations/' + n + '.sql', 'utf8'));
    await sql('001_operations');
    await q(
      `create table users(uid text primary key default gen_random_uuid()::text,full_name text,email text,phone text,balance numeric,pin text,password text,last_active_at timestamptz,auth_revision int default 0,is_locked boolean default false,created_at timestamptz default now());create table transactions(id serial primary key,uid text,type text,status text,amount numeric,amount_charged numeric,fee numeric,balance_before numeric,balance_after numeric,request_id text unique,transaction_ref text,phone text,service_id text,product text,provider text,message text,created_at timestamptz,updated_at timestamptz);create table api247_data_plans(id int,network_id int,data_plan int,name text,user_price numeric,api_user_price numeric,network_name text,data_type text,validity text,provider text,active boolean);create table cafe_ops.switches(service text primary key,enabled boolean);insert into cafe_ops.switches values('airtime',true),('data',true);`,
    );
    for (const n of ['002_platform', '005_delivery', '012_plan_centre', '013_hub', '013_hub']) await sql(n);
    const twofast = require('../lib/twofast'),
      registry = require('../API/utils/provider_registry'),
      adapter = require('../server/plans/adapters').providers.get('2fast');
    const saved = process.env.TWOFAST_API_KEY;
    process.env.VTU3_API_KEY = rnd();
    process.env.AMAKSUB_API_KEY = rnd();
    assert.equal(adapter.key(), saved);
    process.env.TWOFAST_API_KEY = ' ';
    assert.equal(adapter.key(), process.env.VTU3_API_KEY);
    delete process.env.VTU3_API_KEY;
    assert.equal(twofast.key(), process.env.AMAKSUB_API_KEY);
    assert(registry.isProviderConfigured('VTU 3'));
    delete process.env.AMAKSUB_API_KEY;
    assert(!registry.isProviderConfigured('VTU 3'));
    process.env.TWOFAST_API_KEY = saved;
    console.log('PASS 2FAST dynamic primary key, fallback order and missing-key hold');
    const password = 'sample-user-test';
    await q(
      "insert into users(uid,email,full_name,phone,balance,password,pin) values('one','one@example.test','Test','08030000000',50000,$1,$2),('two','two@example.test','Other','08030000001',0,$1,$2)",
      await bcrypt.hash(password, 4),
      await bcrypt.hash('1234', 4),
    );
    for (const [uid, key, scopes] of [
      ['one', 'example-api', ['read', 'schedules', 'bulk', 'airtime', 'budget-data']],
      ['one', 'readonly', ['read']],
      ['two', 'another', ['read', 'bulk', 'airtime']],
    ])
      await q(
        "insert into user_api_keys(name,uid,key_hash,last4,scopes) values('QA',$1,$2,'test',$3)",
        uid,
        digest(key),
        scopes,
      );
    await q(
      `insert into user_webhooks(uid,url,events,secret_hash,secret_enc) values('one','https://example.test',array['batch.accepted','batch.item','schedule.changed','schedule.executed'],'test','test')`,
    );
    const state = await ok(admin.get('/api/admin/hub').set('owner', 'yes'));
    await request(app).get('/api/admin/hub').expect(403);
    await ok(
      owner('settings', {
        ...state.settings,
        features: state.features,
        languages: state.languages,
        level: 'qa-check',
      }),
    );
    await ok(customer.get('/api/hub/context').set('actor', 'one'));
    await ok(auth('/language', { lang: 'ar' }));
    assert.equal((await ok(customer.get('/api/hub/context'))).lang, 'ar');
    await ok(
      owner('link', {
        label: 'Example',
        icon: 'support',
        url: 'https://example.test/',
        position: 1,
        audience: 'public',
        enabled: true,
      }),
    );
    const link = (await ok(admin.get('/api/admin/hub'))).links[0];
    assert.equal((await ok(anon.get('/api/hub/context'))).links.length, 1);
    await ok(owner('link', { ...link, enabled: false }));
    assert.equal((await ok(anon.get('/api/hub/context'))).links.length, 0);
    const campaign = {
      title: 'Access update',
      body: 'Review the test notice',
      kind: 'important',
      priority: 3,
      frequency: 'acknowledge',
      segment: 'selected',
      uids: ['one'],
      starts: new Date(Date.now() - 60000),
      expires: new Date(Date.now() + 120000),
      confirm: true,
    };
    await ok(owner('campaign', campaign));
    const mail = (await ok(customer.get('/api/hub/context'))).inbox[0];
    assert(mail);
    assert.equal((await ok(request(app).get('/api/hub/context').set('actor', 'two'))).inbox.length, 0);
    await ok(auth('/message/' + mail.id, { ack: true }));
    assert((await ok(customer.get('/api/hub/context'))).inbox[0].ack);
    await ok(owner('campaign', { ...campaign, segment: 'all' }));
    await q("update cafe_ops.hub_campaigns set expires=now()-interval '1 minute'");
    assert.equal((await ok(customer.get('/api/hub/context'))).inbox.length, 0);
    console.log(
      'PASS migration replay, owner gates, language persistence, community visibility, targeting/ack/expiry',
    );
    const n = '08030000000';
    const otp = await ok(auth('/auth/start', { purpose: 'link', provider: 'phone', phone: n, password }));
    await auth('/auth/verify', { phone: n, challenge: otp.challenge, code: '000000' }).expect(400);
    await ok(auth('/auth/verify', { phone: n, challenge: otp.challenge, code: '123456' }));
    await auth('/auth/verify', { phone: n, challenge: otp.challenge, code: '123456' }).expect(400);
    await q("update cafe_ops.hub_challenges set created=now()-interval '3 minutes'");
    const ch = await ok(auth('/auth/start', { provider: 'phone', purpose: 'recover', phone: n }, anon));
    await ok(auth('/auth/verify', { challenge: ch.challenge, phone: n, code: '123456' }, anon));
    assert((await ok(anon.get('/api/hub/context'))).signed);
    const pair = await jose.generateKeyPair('RS256');
    for (const p of ['apple', 'google']) {
      const issuer = p === 'apple' ? 'https://appleid.apple.com' : 'https://accounts.google.com';
      const signed = await new jose.SignJWT({ nonce: 'test' })
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer(issuer)
        .setSubject('subject-one')
        .setAudience(p + '-id')
        .setIssuedAt()
        .setExpirationTime('2m')
        .sign(pair.privateKey);
      await identity.claims(signed, p, 'test', pair.publicKey);
      await assert.rejects(identity.claims(signed, p, 'wrong', pair.publicKey));
      const s = await ok(auth('/auth/start', { purpose: 'link', provider: p, password }));
      const st = new URL(s.redirect).searchParams.get('state');
      await customer
        .get('/api/hub/auth/' + p + '/callback?code=example&state=' + st)
        .expect(302)
        .expect('Location', '/access');
      await customer
        .get('/api/hub/auth/' + p + '/callback?code=example&state=' + st)
        .expect(302)
        .expect('Location', '/access?failed=1');
      const guest = request.agent(app),
        ll = await ok(auth('/auth/start', { purpose: 'login', provider: p }, guest));
      await guest
        .get(
          '/api/hub/auth/' +
            p +
            '/callback?code=example&state=' +
            new URL(ll.redirect).searchParams.get('state'),
        )
        .expect(302)
        .expect('Location', '/dashboard');
    }
    console.log(
      'PASS mocked OTP link/recovery and replay, Apple/Google JOSE signature + nonce, callback state consumption and login',
    );
    await ok(auth('/kyc', { consent: true }));
    const hook = (answer, invalid = false) => {
      const raw = JSON.stringify({
        externalUserId: kycID,
        levelName: 'qa-check',
        sandboxMode: true,
        createdAtMs: new Date().toISOString(),
        applicantId: 'redacted-test-id',
        type: 'applicantReviewed',
        reviewStatus: 'completed',
        reviewResult: { reviewAnswer: answer, reviewRejectType: 'RETRY' },
      });
      const sig = crypto.createHmac('sha256', process.env.SUMSUB_SANDBOX_WEBHOOK).update(raw).digest('hex');
      return request(app)
        .post('/kyc/sandbox')
        .set('Content-Type', 'application/json')
        .set('x-payload-digest-alg', 'HMAC_SHA256_HEX')
        .set('x-payload-digest', invalid ? '00' : sig)
        .send(raw);
    };
    await hook('GREEN', true).expect(401);
    await hook('RED').expect(200);
    assert((await ok(customer.get('/api/hub/kyc'))).attempts[0].retry);
    await ok(auth('/kyc', { consent: true }));
    await hook('GREEN').expect(200);
    const k = await ok(customer.get('/api/hub/kyc'));
    assert.equal(k.tier, 0);
    assert.equal(k.attempts[0].state, 'verified');
    assert(!JSON.stringify(k).includes('redacted-test-id'));
    console.log(
      'PASS simulated hosted sandbox, signed rejection, retry, approval, private reference, no live tier',
    );
    const recipient = { phone: n, amount: 500, network: 'mtn' },
      bulk = {
        kind: 'airtime',
        recipients: [recipient, { phone: '08050000000', network: 'glo', amount: 300 }],
      };
    await dev('/bulk/preview', bulk, 'readonly').expect(403);
    await request(app).get('/devapi/v1/bulk').expect(401);
    const bad = await ok(
      dev('/bulk/preview', { kind: 'airtime', recipients: [recipient, recipient, { phone: 'abc' }] }),
    );
    assert.equal(bad.invalid, 2);
    const v = await ok(dev('/bulk/preview', bulk));
    assert.equal(v.total, 77300);
    await dev('/bulk/' + v.batch, null, 'another').expect(404);
    const nonce = rnd(),
      buy = () =>
        dev('/bulk/' + v.batch + '/confirm', { confirm: true, total: v.total }, 'example-api', nonce);
    await Promise.all([ok(buy()), ok(buy())]);
    const balance = async () => +(await one("select balance from users where uid='one'")).balance;
    assert.equal(await balance(), 50000 - 773);
    let calls = 0;
    const send = async (r) => {
      calls++;
      if (r.quote.network === 'glo') throw Error('timeout');
      return { state: 'delivered' };
    };
    await Promise.all([worker.dispatch(pool, send), worker.dispatch(pool, send)]);
    assert.equal(calls, 2);
    const progress = await ok(dev('/bulk/' + v.batch));
    assert.equal(progress.counts.successful, 1);
    assert.equal(progress.counts.pending_verification, 1);
    assert.equal(await balance(), 49227);
    const ref = progress.items[1].reference;
    const failed = () => {
      const raw = JSON.stringify({
        service: 'airtime',
        'request-id': ref,
        event: 'transaction.failed',
        status: 'fail',
        phone_number: '2348050000000',
        network: 'GLO',
        amount: 300,
      });
      const ts = Math.floor(Date.now() / 1000),
        sig = crypto
          .createHmac('sha256', process.env.TWOFAST_WEBHOOK_SECRET)
          .update(ts + '.' + raw)
          .digest('hex');
      return request(app)
        .post('/fast')
        .set('Content-Type', 'application/json')
        .set('x-2fast-signature', `t=${ts},v1=${sig}`)
        .send(raw);
    };
    await Promise.all([failed().expect(200), failed().expect(200)]);
    assert.equal(await balance(), 49515);
    assert.equal((await one('select count(*)::int n from webhook_outbox')).n, 4);
    console.log(
      'PASS scoped API, tenant isolation, duplicate prevention, mixed networks, timeout hold, signed refund once and webhook outbox',
    );
    const schedule = {
      kind: 'airtime',
      recipient,
      frequency: 'monthly',
      count: 3,
      timezone: 'Africa/Lagos',
      start: '2032-01-31T09:00',
      funding: 'pause',
    };
    const review = await ok(dev('/schedules', schedule));
    const made = await ok(
      dev('/schedules', { ...schedule, confirmation: review.confirmation, confirm: true }),
    );
    const base = '/schedules/' + made.schedule;
    await ok(dev(base + '/pause', { revision: 1 }));
    await ok(dev(base + '/resume', { revision: 2 }));
    await q(
      "update cafe_ops.hub_schedules set next_run=now()-interval '1 minute' where id=$1",
      made.schedule,
    );
    await Promise.all([worker.runDue(pool), worker.runDue(pool)]);
    assert.equal((await ok(dev(base + '/history'))).executions.length, 1);
    await worker.dispatch(pool, send);
    const s = (await ok(dev(base))).schedule;
    assert.equal(s.next_run, '2032-02-29T08:00:00.000Z');
    await ok(dev(base + '/cancel', { revision: s.revision }));
    console.log(
      'PASS schedule preview/confirm, pause/resume, timezone and month-end, competing workers, history and cancel',
    );
    const channels = require('../server/hub/channels');
    assert(channels.allowedEndpoint('https://fcm.googleapis.com/sample'));
    assert(!channels.allowedEndpoint('https://example.test/sample'));
    await ok(auth('/preferences', { push: true, sms: true }));
    await ok(owner('campaign', { ...campaign, sms: true, push: true }));
    let sent = 0;
    for (const k of ['push', 'sms'])
      await Promise.all(
        [1, 2].map(() =>
          channels.next(pool, k, async () => {
            sent++;
            return 'accepted';
          }),
        ),
      );
    assert.equal(sent, 2);
    await ok(auth('/preferences', {}));
    await ok(owner('campaign', { ...campaign, sms: true }));
    await channels.next(pool, 'sms', async () => {
      sent++;
    });
    assert.equal(sent, 2);
    console.log('PASS channel opt-in and withdrawal, concurrent notification workers');
    const { fingerprint } = require('../server/plans/store');
    await q(
      `update cafe_ops.dp_providers set success=now(),settings=settings||'{"enabled":true}',verified=$1 where id='2fast'`,
      fingerprint('2fast', { auth: 'Bearer' }),
    );
    await q(
      `insert into cafe_ops.dp_sources(provider,network,code,category,volume,validity,quote,available,metadata,basis,verified_at) values('2fast',1,'900','SME','1GB','30 Days',20000,true,'{}','quote',now());insert into cafe_ops.dp_catalogue(id,name,approved,active,web,api) values(1500000000,'1GB',true,true,26000,24000);insert into cafe_ops.dp_routes select 1500000000,sid from cafe_ops.dp_sources;`,
    );
    const data = { kind: 'data', recipients: [{ phone: n, network: 'mtn', plan: 1500000000 }] };
    const dv = await ok(dev('/bulk/preview', data));
    assert.equal(dv.total, 24000);
    await ok(dev('/bulk/' + dv.batch + '/confirm', { confirm: true, total: 24000 }));
    await worker.dispatch(pool, async (w) => {
      assert.equal(w.snapshot.code, '900');
      return { state: 'delivered', actual: 20000 };
    });
    assert.equal((await ok(dev('/bulk/' + dv.batch))).counts.successful, 1);
    assert.equal((await one('select state from cafe_ops.dp_checks')).state, 'delivered');
    const ds = { ...schedule, kind: 'data', recipient: data.recipients[0] };
    const book = async (path, b) => {
      const rev = await ok(auth(path, b));
      return ok(auth(path, { ...b, confirmation: rev.confirmation, confirm: true, pin: '1234' }));
    };
    const created = await book('/schedules', ds);
    const ep = '/schedules/' + created.schedule;
    await book(ep + '/update', { ...ds, revision: 1, frequency: 'weekly' });
    const due = () =>
      q("update cafe_ops.hub_schedules set next_run=now()-interval '1 minute' where id=$1", created.schedule);
    await due();
    const initial = await balance();
    await worker.runDue(pool);
    assert.equal(await balance(), initial - 260);
    await worker.dispatch(pool, async () => ({ state: 'delivered' }));
    assert.equal((await ok(customer.get('/api/hub' + ep + '/history'))).executions[0].state, 'successful');
    console.log('PASS managed data API, web PIN, scheduled data edit and channel-specific prices');
    const wed = await ok(auth('/bulk/preview', bulk));
    await ok(auth('/bulk/' + wed.batch + '/confirm', { confirm: true, total: wed.total, pin: '1234' }));
    await q(
      "update cafe_ops.hub_items set state='processing',updated=now()-interval '5 minutes' where batch=$1 and position=0",
      wed.batch,
    );
    await q("update cafe_ops.switches set enabled=false where service='airtime'");
    const before = await balance();
    delete require.cache[require.resolve('../server/hub/automation')];
    const fresh = require('../server/hub/automation');
    await fresh.tick(pool);
    const after = await balance();
    assert(after > before);
    await fresh.tick(pool);
    assert.equal(await balance(), after);
    const result = await ok(customer.get('/api/hub/bulk/' + wed.batch));
    assert.equal(result.counts.pending_verification, 1);
    assert.equal(result.counts.refunded, 1);
    await q("update cafe_ops.switches set enabled=true where service='airtime'");
    console.log('PASS module reload: stale processing held, unsent service hold returned once');
    const historyRef = result.items.find((i) => i.state === 'pending_verification').reference;
    const checkStatus = async (ref) => ({
      status: 'success',
      data: {
        status: 'Successful',
        type: 'airtime',
        reference: ref,
        network: 'MTN',
        amount: 500,
        beneficiary: n,
      },
    });
    await q('update cafe_ops.hub_items set next_check=now() where reference=$1', historyRef);
    await fresh.reconcile(pool, () => checkStatus('mismatch'));
    assert.equal(
      (await one('select state from cafe_ops.hub_items where reference=$1', historyRef)).state,
      'pending_verification',
    );
    await q('update cafe_ops.hub_items set next_check=now() where reference=$1', historyRef);
    await fresh.reconcile(pool, checkStatus);
    assert.equal(
      (await one('select state from cafe_ops.hub_items where reference=$1', historyRef)).state,
      'successful',
    );
    assert.equal(await balance(), after);
    console.log('PASS history mismatch held, matching status settled without a second debit');
    const wp = await ok(auth('/bulk/preview', bulk));
    await auth('/bulk/' + wp.batch + '/confirm', { confirm: true, total: wp.total, pin: '2222' }).expect(403);
    await q("update users set balance=0 where uid='one'");
    await auth('/bulk/' + wp.batch + '/confirm', { confirm: true, total: wp.total, pin: '1234' }).expect(402);
    console.log('PASS web PIN and insufficient balance hold');
    await due();
    await worker.runDue(pool);
    assert.equal((await ok(customer.get('/api/hub' + ep))).schedule.state, 'paused');
    assert.equal(await balance(), 0);
    await ok(auth('/auth/disconnect', { provider: 'phone', password }));
    assert(!(await ok(customer.get('/api/hub/context'))).linked.includes('phone'));
    console.log('PASS insufficient scheduled funds pause and verified method disconnect');
    app.set('trust proxy', 1);
    const setup = request.agent(app).set('X-Forwarded-For', '192.0.2.12');
    const phone = '08055555555';
    const challenge = await ok(auth('/auth/start', { purpose: 'register', provider: 'phone', phone }, setup));
    const verify = await ok(
      auth('/auth/verify', { challenge: challenge.challenge, phone, code: '123456' }, setup),
    );
    assert.equal(verify.redirect, '/register');
    const proof = (await ok(setup.get('/api/hub/context'))).verified;
    assert.equal(proof.phone, phone);
    assert(!proof.subject);
    app.post(
      '/test-only/complete',
      require('../server/hub/core').wrap(async (req) => {
        const u = { phone: req.body.phone, email: 'signup@example.test', uid: 'signup' };
        await require('../server/hub/core').atomic(pool, async (c) => {
          await c.query('insert into users(uid,phone,email) values($1,$2,$3)', [u.uid, u.phone, u.email]);
          await identity.completeRegistration(c, req, u);
        });
      }),
    );
    await setup.post('/test-only/complete').send({ phone: n }).expect(400);
    await setup.post('/test-only/complete').send({ phone }).expect(200);
    assert.equal((await one("select uid from cafe_ops.hub_identities where provider='phone'")).uid, 'signup');
    console.log('PASS registration hook binds verified number and rolls back mismatch');
    await ok(owner('group', { group: 'standard', blocked: ['bulk-airtime'] }));
    await auth('/bulk/preview', bulk).expect(403);
    assert.equal((await ok(customer.get('/api/hub/bulk/' + wed.batch))).count, 2);
    await ok(owner('group', { group: 'standard', blocked: [] }));
    await ok(owner('removeLink', { id: link.id }));
    console.log('PASS group controls retain history and disabled link deletion');
    if (process.env.BROWSER_QA) await browser();
  } finally {
    await pool.end();
    await root.query('drop database ' + db);
    await root.end();
  }
}
main().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
async function browser() {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  let b;
  try {
    app.use('/admin/assets', express.static('admin/assets'));
    app.get(
      [
        '/bulk',
        '/access',
        '/schedules',
        '/verification',
        '/inbox',
        '/community',
        '/admin/hub',
        '/docs/automation',
      ],
      (req, res) => {
        const f =
          req.path === '/admin/hub'
            ? 'admin/hub'
            : req.path === '/docs/automation'
              ? 'public/docs/automation'
              : 'public/hub';
        res.send(
          fs
            .readFileSync(f + '.html', 'utf8')
            .replace(
              '</head>',
              '<script defer src="/js/hub-locales.js"></script><script defer src="/js/hub-global.js"></script></head>',
            ),
        );
      },
    );
    app.use(express.static('public'));
    b = await require('playwright').chromium.launch({
      executablePath: process.env.CHROME_PATH,
      args: ['--no-sandbox', '--disable-gpu'],
    });
    const p = await b.newPage({ extraHTTPHeaders: { owner: 'yes', actor: 'two' } });
    p.setDefaultTimeout(4000);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route('**/*', (r) =>
      r
        .request()
        .url()
        .startsWith(base + '/')
        ? r.continue()
        : r.abort(),
    );
    const check = async (name) => {
      const diff = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert(diff < 2, name + ' overflow ' + diff);
      assert.deepEqual(errors, []);
      assert.equal(
        (await p.locator('#hubAlert').count()) ? await p.locator('#hubAlert').innerText() : '',
        '',
        name,
      );
    };
    for (const width of [360, 1280]) {
      await p.setViewportSize({ width, height: 860 });
      for (const route of [
        '/bulk',
        '/access',
        '/schedules',
        '/verification',
        '/inbox',
        '/community',
        '/docs/automation',
        '/admin/hub',
      ]) {
        await p.goto(base + route);
        await p.waitForSelector('.hcLang', { state: 'attached' });
        if (route === '/admin/hub') {
          await p.waitForSelector('#controlTabs button');
          for (let i = 0; i < 6; i++) {
            await p.locator('#controlTabs button').nth(i).click();
            await check(route + i);
          }
        } else if (route !== '/docs/automation')
          await p.waitForFunction(() => !document.querySelector('#hubPage').textContent.includes('Loading…'));
        await check(route);
      }
    }
    console.log('PASS isolated browser, 6 owner tabs, 6 customer pages and developer guide at 360 and 1280');
  } finally {
    await b?.close();
    server.close();
  }
}
