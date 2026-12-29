// Isolated PostgreSQL, fake mail transport, test sessions. Never load production credentials.
'use strict';
const assert = require('node:assert/strict'),
  request = require('supertest'),
  { Pool } = require('pg'),
  express = require('express'),
  { randomUUID, randomBytes } = require('node:crypto'),
  fs = require('fs'),
  axios = require('axios'),
  { Webhook } = require('standardwebhooks');
const host = process.env.CAFE_TEST_SOCKET;
assert(/^\/tmp\/[\w-]+$/.test(host) && process.env.NODE_ENV === 'test');
const db = 'mail_' + randomBytes(8).toString('hex'),
  opts = { host, port: 5432, user: process.env.USER, ssl: false };
const admin = new Pool({ ...opts, database: 'postgres' }),
  pool = new Pool({ ...opts, database: db });
require.cache[require.resolve('../db')] = { exports: { pool }, loaded: true };
Object.assign(process.env, {
  EMAIL_MODE: 'off',
  ADMIN_EMAIL: 'owner@example.test',
  SUPPORT_EMAIL: 'help@example.test',
  RESEND_API_KEY: 'fixture',
  RESEND_WEBHOOK_SECRET: 'whsec_' + randomBytes(32).toString('base64'),
  EMAIL_FROM: 'IA Café <mail@example.test>',
});
const sent = [];
let fail = 0;
axios.post = async (url, payload, options) => {
  assert.equal(url, 'https://api.resend.com/emails');
  assert.equal(payload.to.length, 1);
  assert(options.headers['Idempotency-Key']);
  sent.push({ payload, id: options.headers['Idempotency-Key'] });
  if (fail) throw Object.assign(Error('private provider error'), { response: { status: fail } });
  return { data: { id: randomUUID() } };
};
const mail = require('../email/email'),
  worker = require('../email/worker');
const app = express();
app.post(
  '/api/webhooks/resend',
  express.raw({ type: 'application/json' }),
  require('../email/events').handler(pool),
);
app.use(express.json(), (req, res, next) => {
  req.session = {
    admin: { role: req.get('role') || 'admin', email: 'owner@example.test', loginTime: Date.now() },
    user: { uid: 'one' },
  };
  next();
});
app.use('/api/admin/email', require('../server/email.admin'));
app.use('/api/support', require('../routes/support'));
const qa = request(app),
  base = '/api/admin/email',
  get = (path) => qa.get(base + path),
  post = (path, data = {}) =>
    qa
      .post(base + path)
      .set('X-IA-Console', '1')
      .send(data),
  sql = (s, p) => pool.query(s, p),
  one = async (s, p) => (await sql(s, p)).rows[0];
async function event(type, provider, id = randomUUID(), good = true) {
  const raw = JSON.stringify({ type: 'email.' + type, data: { email_id: provider } }),
    date = new Date(),
    sig = new Webhook(process.env.RESEND_WEBHOOK_SECRET).sign(id, date, raw);
  return qa
    .post('/api/webhooks/resend')
    .set({
      'Content-Type': 'application/json',
      'svix-id': id,
      'svix-timestamp': String(Math.floor(date.getTime() / 1000)),
      'svix-signature': good ? sig : 'invalid',
    })
    .send(raw);
}
async function run() {
  await admin.query('create database ' + db);
  for (const name of ['001_operations', '011_mail', '011_mail'])
    await sql(fs.readFileSync('migrations/' + name + '.sql', 'utf8'));
  await sql(
    `create table users(uid text,full_name text,email text,is_locked boolean default false,is_dummy boolean default false);insert into users(uid,full_name,email) values('one','Kemi Musa','kemi@example.test'),('two','Alex B','alex@example.test'),('three','Test','KEMI@example.test');`,
  );
  await get('/summary').set('role', 'staff').expect(403);
  await qa
    .post(base + '/settings')
    .send({})
    .expect(403);
  await post('/test').expect(502);
  assert.equal(sent.length, 0);
  process.env.EMAIL_MODE = 'test';
  await post('/test', { to: 'other@example.test' }).expect(200);
  assert.deepEqual(sent.at(-1).payload.to, ['owner@example.test']);
  const m = {
    category: 'receipt',
    to: 'kemi@example.test',
    subject: 'private subject',
    html: '<p>private body</p>',
    attachments: [{ filename: 'test.pdf', content: Buffer.from('%PDF-fixture') }],
  };
  await assert.rejects(mail.sendEmail(m));
  assert.equal(sent.length, 1);
  console.log('PASS owner access, header, disabled and owner-test mode');
  process.env.EMAIL_MODE = 'live';
  const r = await mail.sendEmail(m);
  assert.equal(sent.at(-1).payload.attachments[0].content, Buffer.from('%PDF-fixture').toString('base64'));
  assert.equal((await event('delivered', r.id, 'x', false)).status, 400);
  for (const [t, k] of [
    ['delivered', 'a'],
    ['delivered', 'a'],
    ['sent', 'b'],
  ])
    assert.equal((await event(t, r.id, k)).status, 204);
  assert.equal(
    (await one('select state from cafe_ops.mail_log where id=$1', [r.logId])).state,
    'delivered',
  );
  assert.equal((await one('select count(*)::int n from cafe_ops.mail_events')).n, 2);
  for (const t of ['bounced', 'complained', 'delivery_delayed', 'failed', 'suppressed']) {
    const x = await mail.sendEmail({ ...m, category: 'ticket' });
    await event(t, x.id);
    assert.equal(
      (await one('select state from cafe_ops.mail_log where id=$1', [x.logId])).state,
      t === 'delivery_delayed' ? 'delayed' : t,
    );
  }
  await qa
    .post('/api/support/contact')
    .send({
      uid: 'fake',
      email: 'kemi@example.test',
      name: 'Kemi',
      subject: 'Refund',
      message: '<b>text</b>',
    })
    .expect(200);
  assert(sent.at(-1).payload.html.includes('&lt;b&gt;'));
  assert(!sent.at(-1).payload.html.includes('fake'));
  assert.equal(sent.at(-1).payload.reply_to, 'kemi@example.test');
  console.log('PASS attachments, signed events, replay, order, delivery issues, support routing');
  const set = { transactional: false, welcome: true, campaigns: true, revision: 1 };
  await post('/settings', set).expect(200);
  await post('/settings', set).expect(409);
  await assert.rejects(mail.sendEmail(m));
  await post('/settings', { ...set, transactional: true, revision: 2 }).expect(200);
  await mail.welcome({ full_name: 'Kemi', email: m.to });
  assert.equal(sent.at(-1).payload.tags[0].value, 'welcome');
  const campaign = {
    subject: 'Notice',
    body: 'Hello customers',
    nonce: randomUUID(),
    recipientsType: 'all',
    confirmAll: 'SEND ALL',
  };
  await post('/send', campaign).expect(409);
  await worker.tick(pool);
  await post('/send', campaign).expect(200);
  await post('/send', campaign).expect(200);
  assert.equal((await one('select count(*)::int n from cafe_ops.mail_queue')).n, 2);
  const old = sent.length;
  await Promise.all([worker.tick(pool), worker.tick(pool), worker.tick(pool)]);
  assert.equal(sent.length - old, 2);
  assert.equal(new Set(sent.slice(old).map((s) => s.payload.to[0])).size, 2);
  const later = { ...campaign, nonce: randomUUID(), schedule: new Date(Date.now() + 600000).toISOString() };
  await post('/send', later).expect(200);
  assert(!(await worker.tick(pool)));
  await qa
    .delete(base + '/campaigns/' + later.nonce)
    .set('x-ia-console', '1')
    .expect(200);
  const custom = { ...campaign, nonce: randomUUID(), recipientsType: 'custom', emails: m.to };
  await post('/send', custom).expect(200);
  fail = 429;
  await worker.tick(pool);
  const key = sent.at(-1).id;
  await sql("update cafe_ops.mail_queue set due=now() where state='queued'");
  fail = 0;
  await worker.tick(pool);
  assert.equal(sent.at(-1).id, key);
  fail = 503;
  await post('/send', { ...custom, nonce: randomUUID() }).expect(200);
  await worker.tick(pool);
  assert.equal(await worker.tick(pool), false);
  fail = 0;
  console.log(
    'PASS controls, stale revisions, deduplication, concurrent queue, cancellation, 429 retry and unknown hold',
  );
  const csv = await get('/activity.csv').expect(200);
  assert(csv.text.includes('bounced'));
  assert(!/private subject|private body|kemi@example|PDF-fixture|private provider/.test(csv.text));
  const filtered = await get('/activity?state=delivered&category=receipt');
  assert.equal(filtered.body.items.length, 1);
  assert((await one('select count(*)::int n from cafe_ops.audit')).n >= 6);
  console.log('PASS filtered activity, masked CSV and operator audits');
  if (process.env.BROWSER_QA) await browserCheck();
}
async function browserCheck() {
  app.use('/admin/assets', express.static('admin/assets'));
  app.get('/admin/emails', (_, res) => res.sendFile(require('path').resolve('admin/emails.html')));
  app.use(express.static('public'));
  const server = app.listen(0, '127.0.0.1'),
    browser = await require('playwright').chromium.launch({
      executablePath: process.env.CHROME_PATH,
      args: ['--no-sandbox'],
    });
  const p = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.setDefaultTimeout(5000);
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    await p.route('**/*', (r) =>
      r
        .request()
        .url()
        .startsWith(origin + '/')
        ? r.continue()
        : r.abort(),
    );
    await p.goto(origin + '/admin/emails');
    await p.waitForSelector('.mrecord summary');
    for (const width of [320, 360, 390, 768, 1280, 1440]) {
      await p.setViewportSize({ width, height: 860 });
      for (const tab of ['activity', 'settings', 'compose', 'reports']) {
        await p.click(`[data-tab=${tab}]`);
        await p.waitForSelector('#' + tab);
        assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), tab + width);
        if (process.env.MAIL_SHOTS && [390, 1280].includes(width))
          await p.screenshot({ path: process.env.MAIL_SHOTS + '/' + tab + width + '.jpg' });
      }
    }
    await p.click('[data-tab=compose]');
    await p.click('#scheduleCheckbox');
    await p.waitForSelector('#scheduleTime');
    await p.click('#scheduleCheckbox');
    await p.fill('#userSearch', 'Kemi');
    await p.locator('#userResults button').first().click();
    await p.fill('#subject', 'Browser test');
    await p.fill('#body', 'A notice');
    await p.click('#queueBtn');
    await p.getByRole('button', { name: 'Confirm', exact: true }).click();
    await p.waitForSelector('#mailNotice:has-text("Queued")');
    await p.click('[data-tab=activity]');
    await p.click('#seeIssues');
    await p.locator('#reportRows article').filter({ hasText: 'Bounced' }).locator('button').click();
    await p.waitForSelector('details .m-bounced');
    await p.locator('.mrecord summary').first().click();
    const file = p.waitForEvent('download');
    await p.click('#exportMail');
    assert.equal((await file).suggestedFilename(), 'ia-cafe-mail.csv');
    await p.click('#testMail');
    await p.getByRole('button', { name: 'Confirm', exact: true }).click();
    await p.waitForSelector('#mailNotice:has-text("Accepted")');
    assert.deepEqual(errors, []);
    console.log(
      'PASS 24 responsive states, browser composition, scheduling toggle, error review, CSV download and test action',
    );
  } catch (e) {
    console.error('Browser errors', errors, 'notice:', await p.locator('#mailNotice').textContent());
    throw e;
  } finally {
    await browser.close();
    server.close();
  }
}
run()
  .catch((e) => {
    console.error(
      e.message.slice(0, 260),
      e.stack
        .split('\n')
        .filter((l) => l.includes('mail.cjs'))
        .slice(0, 2),
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
    await admin.query('drop database if exists ' + db);
    await admin.end();
  });
