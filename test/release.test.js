'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  express = require('express'),
  request = require('supertest');
const { config } = require('../lib/preflight');
test('environment checks reject ambiguous deployment settings', () => {
  const e = {
    DATABASE_URL: 'postgresql://example.test/qa',
    PUBLIC_ORIGIN: 'https://example.test',
    ADMIN_EMAIL: 'qa@example.test',
    ADMIN_PASSWORD_HASH: require('bcrypt').hashSync('synthetic', 10),
    EPINS_KEY: 'a'.repeat(64),
    SESSION_SECRET: 'b'.repeat(32),
    EMAIL_FROM: 'qa@example.test',
    RESEND_API_KEY: 'mock',
    JOBS_ENABLED: 'false',
    BOT_ENABLED: 'false',
    CHECKOUT_ENABLED: 'false',
    FULFILL_UPSTREAM: 'false',
  };
  assert.deepEqual(config(e), []);
  assert.ok(config({ ...e, PUBLIC_ORIGIN: 'http://test' }).includes('PUBLIC_ORIGIN'));
  assert.ok(config({ ...e, JOBS_ENABLED: 'true' }).length > 0);
});
test('production checkout hold stops every registered purchase group before queries', async () => {
  process.env.NODE_ENV = 'production';
  delete process.env.CHECKOUT_ENABLED;
  const app = express();
  let calls = 0;
  require('../lib/serviceGate')(app, {
    query: async () => {
      calls++;
      return { rows: [{ enabled: true }] };
    },
  });
  app.use((req, res) => res.sendStatus(204));
  for (const path of [
    '/api/v2/airtime',
    '/api/247/purchase',
    '/api/electricity/purchase',
    '/api/epins/purchase',
    '/exampins/purchase',
    '/api/airtime-cash/create',
    '/api/transfer/send',
    '/api/withdrawal/request',
    '/spin/buy',
    '/api/smm/order',
    '/devapi/v1/epins',
    '/api/community/host',
    '/api/tickets/purchase',
    '/api/referral/withdraw',
    '/spin/spin',
    '/api/fund/paga',
  ])
    await request(app).post(path).expect(503);
  assert.equal(calls, 0);
  await request(app).post('/api/v2/airtime/webhook').expect(204);
  await request(app).get('/api/epins/transactions').expect(204);
  process.env.CHECKOUT_ENABLED = 'true';
  await request(app).post('/spin/buy').expect(204);
});
