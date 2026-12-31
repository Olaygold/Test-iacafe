
// API/index.js
const express = require('express');
const router  = express.Router();

// Middleware
const { createUniversalHandler } = require('./middleware/universalParser');
const auth    = require('./middleware/auth');
const limiter = require('./middleware/ratelimit');

// Controllers
const meta        = require('./controllers/meta');
const wallet      = require('./controllers/wallet');
const providers   = require('./controllers/providers');
const verify      = require('./controllers/verify_customer');
const orders      = require('./controllers/orders');
const airtime     = require('./controllers/airtime');
const dataCtrl    = require('./controllers/data');
const electricity = require('./controllers/electricity');
const cable       = require('./controllers/cable');
const betting     = require('./controllers/betting');
const epins       = require('./controllers/epins');
const budgetData  = require('./controllers/budget_data');
const smm         = require('./controllers/smm');
const a2c         = require('./controllers/a2c');         // ← NEW

// ============================================
// STEP 1: Parse all request formats FIRST
// ============================================
router.use(createUniversalHandler());

// ============================================
// STEP 2: Rate limiting (uses req.input.api_key)
// ============================================
router.use(limiter({
  windowMs: 60_000,
  limit: parseInt(process.env.DEVAPI_RPM || '60', 10)
}));

// ============================================
// STEP 3: Debug endpoint (no auth)
// ============================================
// Do not echo caller credentials in debug responses.
// META ROUTES
// ============================================
router.all('/ping',   meta.ping);
router.all('/whoami', auth, meta.whoami);

// ============================================
// WALLET
// ============================================
router.all('/wallet',               auth, wallet.get);
router.all('/balance',              auth, wallet.get);
router.all('/wallet/transactions',  auth, wallet.transactions);
router.all('/wallet/summary',       auth, wallet.summary);

// ============================================
// PROVIDERS & VARIATIONS
// ============================================
router.all('/providers',  auth, providers.list);
router.all('/variations', auth, providers.variations);

// ============================================
// VERIFY CUSTOMER
// ============================================
router.all('/verify-customer', auth, verify.verify);
router.all('/verify',          auth, verify.verify);

// ============================================
// VTU PURCHASES
// ============================================
router.all('/airtime',     auth, airtime.create);
router.all('/data',        auth, dataCtrl.create);
router.all('/electricity', auth, electricity.create);
router.all('/cable',       auth, cable.create);
router.all('/tv',          auth, cable.create);
router.all('/betting',     auth, betting.create);
router.use('/bulk',auth,require('../server/dispatch').apiBulk);
router.use('/schedules',auth,require('../server/dispatch').apiSchedule);
router.use('/batches',auth,require('../server/dispatch').api);
router.use('/exam-pins',auth,require('../routes/exampins').developer);
router.all('/epins',       auth, epins.create);

// ============================================
// ORDERS & REQUERY
// ============================================
router.all('/orders/:request_id', auth, orders.getByRequestId);
router.all('/order',              auth, orders.getByRequestId);
router.all('/requery',            auth, orders.requery);
router.all('/status',             auth, orders.requery);

// ============================================
// BUDGET DATA
// ============================================
router.all('/budget-data/plans', auth, budgetData.plans);
router.all('/budget-data',       auth, budgetData.create);

// ============================================
// SMM PANEL
// ============================================
router.all('/smm/services',        auth, smm.services);
router.all('/smm/order',           auth, smm.order);
router.all('/smm/orders',          auth, smm.myOrders);
router.all('/smm/status/:id',      auth, smm.statusOne);
router.all('/smm/status',          auth, smm.statusBulk);
router.all('/smm/refill',          auth, smm.refill);
router.all('/smm/refill-status',   auth, smm.refillStatus);
router.all('/smm/cancel',          auth, smm.cancel);

// ============================================
// AIRTIME TO CASH (A2C)
// ============================================
router.all('/a2c/config',          a2c.config);           // no auth — public pricing info
router.all('/a2c/check-session',   auth, a2c.checkSession);
router.all('/a2c/request-otp',     auth, a2c.requestOTP);
router.all('/a2c/verify-otp',      auth, a2c.verifyOTP);
router.all('/a2c/transfer',        auth, a2c.transfer);
router.all('/a2c/recent',          auth, a2c.recent);

// ============================================
// 404 Handler
// ============================================
router.use((req, res) => {
  res.status(404).json({
    success: false,
    error: {
      code:    'not_found',
      message: 'Endpoint not found'
    },
    path:   req.path,
    method: req.method,
    available_endpoints: [
      // Meta
      '/ping', '/whoami',

      // Wallet
      '/wallet', '/balance',
      '/wallet/transactions', '/wallet/summary',

      // Providers
      '/providers', '/variations',

      // Verify
      '/verify-customer', '/verify',

      // VTU
      '/airtime', '/data', '/electricity',
      '/cable', '/tv', '/betting', '/epins', '/exam-pins/products','/exam-pins/purchase','/exam-pins/orders/:id',

      // Orders
      '/orders/:request_id', '/requery', '/status',

      // Budget Data
      '/budget-data/plans', '/budget-data', '/bulk','/bulk/quote','/bulk/:id','/bulk/:id/cancel','/schedules','/schedules/quote','/schedules/:id','/schedules/:id/cancel','/batches','/batches/quote','/batches/:id','/batches/:id/cancel',

      // SMM
      '/smm/services', '/smm/order', '/smm/orders',
      '/smm/status/:id', '/smm/status',
      '/smm/refill', '/smm/refill-status', '/smm/cancel',

      // Airtime to Cash
      '/a2c/config', '/a2c/check-session',
      '/a2c/request-otp', '/a2c/verify-otp',
      '/a2c/transfer', '/a2c/recent'
    ]
  });
});

module.exports = router;
