// Run only from the disposable database integration harness. Production mode, no real services.
'use strict';
const assert = require('node:assert/strict'),
  crypto = require('node:crypto'),
  net = require('node:net');
const socket = process.env.CAFE_TEST_SOCKET,
  db = process.env.CAFE_QA_DB;
assert.match(socket, /^\/tmp\/[\w-]+$/);
assert.match(db, /^qa_[a-f0-9]{12}$/);
const secret = () => crypto.randomBytes(32).toString('hex');
Object.assign(process.env, {
  NODE_ENV: 'production',
  SESSION_SECRET: secret(),
  EPINS_KEY: secret(),
  ADMIN_EMAIL: 'qa@example.test',
  ADMIN_PASSWORD_HASH: require('bcrypt').hashSync(secret(), 10),
  JOBS_ENABLED: 'false',
  BOT_ENABLED: 'false',
  CHECKOUT_ENABLED: 'false',
  FULFILL_UPSTREAM: 'false',
  PUBLIC_ORIGIN: 'https://example.test',
  RESEND_API_KEY: 'mock',
  EMAIL_FROM: 'test@example.test',
  DATABASE_URL: 'postgresql://unused.invalid/qa',
});
const pool = new (require('pg').Pool)({
  host: socket,
  user: process.env.USER,
  database: db,
  port: 5432,
  ssl: false,
});
require.cache[require.resolve('../db')] = { exports: { pool }, loaded: true };
const orig = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const target = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (
    target !== socket + '/.s.PGSQL.5432' &&
    target?.host !== '127.0.0.1' &&
    target?.path !== socket + '/.s.PGSQL.5432'
  )
    throw Error('External request disabled');
  return orig.apply(this, args);
};
(async () => {
  const { config, schema } = require('../lib/preflight');
  assert.deepEqual(config(process.env), []);
  assert.deepEqual(await schema(pool), []);
  const { app } = require('../server');
  const listener = app.listen(0, '127.0.0.1');
  await require('node:events').once(listener, 'listening');
  try {
    const local = 'http://127.0.0.1:' + listener.address().port;
    const checks = [
      ['/healthz', 200],
      ['/readyz', 200],
      ['/login', 200],
      ['/api/admin/ops/me', 401],
      ['/api/tv/purchase',503,'POST'],['/devapi/v1/cable',503,'POST'],['/devapi/v1/tv',503,'POST'],
      ['/api/epins/purchase', 503, 'POST'],
      ['/api/withdrawal/request', 503, 'POST'],
      ['/api/tickets/purchase', 503, 'POST'],
    ];
    for (const [path, status, method] of checks) {
      const response = await fetch(local + path, {
        method: method || 'GET',
        redirect: 'manual',
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(response.status, status, path);
      await response.text();
    }
  } finally {
    await new Promise((r) => listener.close(r));
    await pool.end();
  }
})().then(
  () => {
    process.stdout.write('Production rehearsal passed\n');
    process.exit(0);
  },
  (e) => {
    console.error(e.name, e.code, e.message.slice(0, 100), e.stack.split('\n').slice(1, 4).join(' '));
    process.exit(1);
  },
);
