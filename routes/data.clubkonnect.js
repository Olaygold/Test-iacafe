// routes/data.clubkonnect.js
const express = require('express');
const router = express.Router();
const fetch = require('node-fetch'); // npm i node-fetch@2
const { pool } = require('../db');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const qs = require('querystring');

// ENV
const CK_USER_ID = process.env.CLUBKONNECT_USER_ID;
const CK_API_KEY = process.env.CLUBKONNECT_API_KEY;
const CK_BASE = 'https://www.nellobytesystems.com';

const ck = require('../lib/ck');
router.use(['/plans', '/buy'], (req, res, next) =>
  ck.ready() ? next() : require('../lib/unavailable')(req, res),
);
// Limits
const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

// Auth
function auth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });
  next();
}

// Helpers
const isNgMobile = (s) => typeof s === 'string' && /^0\d{10}$/.test(s.trim());
const now = () => new Date().toISOString();
const safeNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// ========== SQL: plans table structure expected ==========
/*
CREATE TABLE IF NOT EXISTS clubkonnect_data_plans (
  id BIGSERIAL PRIMARY KEY,
  network_code TEXT NOT NULL,           -- '01' MTN, '02' Glo, '03' 9mobile, '04' Airtel
  plan_code TEXT NOT NULL,              -- DataPlan value to send to API (e.g. '1000.0', '500.01')
  name TEXT NOT NULL,                   -- Display name (e.g. '1 GB - 30 days (SME)')
  validity TEXT,                        -- Optional text e.g. '30 days'
  category TEXT,                        -- Optional e.g. 'SME', 'Awoof', 'Direct'
  provider_price NUMERIC(14,2) NOT NULL,
  sell_price NUMERIC(14,2),             -- Your price (if NULL, charge provider_price)
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_refreshed TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (network_code, plan_code)
);
CREATE INDEX IF NOT EXISTS idx_ck_plans_net ON clubkonnect_data_plans (network_code);
*/

// 1) Get plans by network (01-04)
router.get('/plans', auth, async (req, res) => {
  try {
    const network = String(req.query.network || '').trim();
    if (!['01', '02', '03', '04'].includes(network)) {
      return res.status(400).json({ success: false, msg: 'Invalid network code. Use 01,02,03,04' });
    }
    const { rows } = await pool.query(
      `SELECT id, network_code, plan_code, name, validity, category,
              provider_price, COALESCE(sell_price, provider_price) AS price, active
       FROM clubkonnect_data_plans
       WHERE network_code=$1 AND active=TRUE AND COALESCE(sell_price,provider_price)>0
       ORDER BY provider_price ASC, name ASC`,
      [network],
    );
    res.json({ success: true, plans: rows });
  } catch (e) {
    console.error('CK plans:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// 2) Admin: upsert a plan (for your own price/maintenance)
// POST body: { network_code, plan_code, name, provider_price, sell_price, validity?, category?, active? }
router.post(
  '/plans/upsert',
  (req, res, next) => (req.session?.admin?.role === 'admin' ? next() : res.sendStatus(403)),
  limiter,
  async (req, res) => {
    try {
      const reason = req.body?.reason;
      if (typeof reason !== 'string' || reason.trim().length < 6 || reason.length > 300)
        return res.status(400).json({ success: false, msg: 'Reason required' });
      const { network_code, plan_code, name, provider_price, sell_price, validity, category, active } =
        req.body || {};
      if (!['01', '02', '03', '04'].includes(network_code) || !plan_code || !name || !provider_price) {
        return res.status(400).json({ success: false, msg: 'Missing required fields' });
      }
      const pp = Number(provider_price);
      const sp = sell_price == null ? null : Number(sell_price);
      if (!Number.isFinite(pp) || pp <= 0) {
        return res.status(400).json({ success: false, msg: 'Invalid provider_price' });
      }
      if (sp != null && (!Number.isFinite(sp) || sp <= 0)) {
        return res.status(400).json({ success: false, msg: 'Invalid sell_price' });
      }

      const id = await require('../lib/settle').atomic(pool, async (c) => {
        const { rows } = await c.query(
          `INSERT INTO clubkonnect_data_plans
         (network_code, plan_code, name, validity, category, provider_price, sell_price, active, last_refreshed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8,TRUE), NOW())
       ON CONFLICT (network_code, plan_code)
       DO UPDATE SET
         name=EXCLUDED.name,
         validity=EXCLUDED.validity,
         category=EXCLUDED.category,
         provider_price=EXCLUDED.provider_price,
         sell_price=EXCLUDED.sell_price,
         active=COALESCE($8, clubkonnect_data_plans.active),
         last_refreshed=NOW()
       RETURNING id`,
          [network_code, plan_code, name, validity || null, category || null, pp, sp, active],
        );
        await require('../server/operations').writeLog(
          c,
          req.session.admin.email,
          'ck.plan.upsert',
          String(rows[0].id),
          reason,
          null,
          { pp, sp, active },
        );
        return rows[0].id;
      });
      res.json({ success: true, id });
    } catch (e) {
      console.error('CK upsert plan:', e.message);
      res.status(500).json({ success: false, msg: 'Server error' });
    }
  },
);

// 3) Fee meta to show on UI (from env bump + flat)
router.get('/fee-meta', auth, async (req, res) => {
  try {
    // Expose only display help (you can adjust)
    res.json({
      status: ck.ready(),
      info: {
        provider: 'ClubKonnect',
        base_url: CK_BASE,
      },
    });
  } catch (e) {
    res.json({ status: false });
  }
});

// Build ClubKonnect GET URL
function buildCKUrl(path, params) {
  const url = `${CK_BASE}${path}?${qs.stringify(params)}`;
  return url;
}

// 4) Purchase data (debit first, pending, call provider, finalize via callback/requery)
router.post('/buy', auth, limiter, async (req, res) => {
  const uid = req.session.user.uid;
  try {
    const { mobile_network, data_plan, mobile_number, pin } = req.body || {};
    if (!['01', '02', '03', '04'].includes(String(mobile_network))) {
      return res.status(400).json({ success: false, msg: 'Invalid network code' });
    }
    if (!data_plan) return res.status(400).json({ success: false, msg: 'Select a data plan' });
    if (!isNgMobile(mobile_number)) {
      return res.status(400).json({ success: false, msg: 'Enter valid 11-digit Nigerian number' });
    }
    if (typeof pin !== 'string' || !/^\d{4}$/.test(pin))
      return res.status(400).json({ success: false, msg: 'PIN required' });

    // Get plan
    const planRes = await pool.query(
      `SELECT name, provider_price, COALESCE(sell_price, provider_price) AS price
       FROM clubkonnect_data_plans
       WHERE network_code=$1 AND plan_code=$2 AND active=TRUE`,
      [mobile_network, data_plan],
    );
    if (!planRes.rows.length) {
      return res.status(400).json({ success: false, msg: 'Plan not found or inactive' });
    }
    const plan = planRes.rows[0];

    const origin = ck.callbackOrigin();
    if (!origin) return require('../lib/unavailable')(req, res);
    // PIN + balance check + reserve funds
    const client = await pool.connect();
    let committed = false;
    try {
      await client.query('BEGIN');

      const usr = await client.query(
        'SELECT balance, pin FROM users WHERE uid=$1 AND is_locked IS NOT TRUE FOR UPDATE',
        [uid],
      );
      if (!usr.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, msg: 'User not found' });
      }
      const okPin = await bcrypt.compare(pin, usr.rows[0].pin || '');
      if (!okPin) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, msg: 'Invalid PIN' });
      }

      const charge = Number(plan.price);
      const balanceBefore = Number(usr.rows[0].balance || 0);
      if (balanceBefore < charge) {
        await client.query('ROLLBACK');
        return res.status(402).json({ success: false, msg: 'Insufficient balance' });
      }
      const balanceAfter = +(balanceBefore - charge).toFixed(2);

      const { request_id, quoted_price } = req.body;
      const requestId =
        'CK_' +
        crypto
          .createHash('sha256')
          .update(uid + ':' + request_id)
          .digest('hex')
          .slice(0, 28);
      if (
        typeof request_id !== 'string' ||
        !/^[-0-9a-f]{36}$/i.test(request_id) ||
        !(charge > 0) ||
        charge !== quoted_price ||
        !(
          await client.query(
            'SELECT 1 FROM clubkonnect_data_plans WHERE network_code=$1 AND plan_code=$2 AND active AND COALESCE(sell_price,provider_price)=$3 FOR SHARE',
            [mobile_network, data_plan, charge],
          )
        ).rowCount ||
        (await client.query('SELECT 1 FROM transactions WHERE request_id=$1', [requestId])).rowCount
      ) {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, msg: 'Check order history and refresh the plan.' });
      }
      // Deduct and insert PENDING transaction
      await client.query('UPDATE users SET balance=$1 WHERE uid=$2', [balanceAfter, uid]);
      await client.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, amount_charged, provider, fee, balance_before, balance_after,
          product, phone, transaction_ref, message, created_at)
         VALUES ($1,$2,'data','pending',$3,$3,'ClubKonnect',0,$4,$5,$6,$7,$8,$9,NOW())`,
        [
          requestId,
          uid,
          charge,
          balanceBefore,
          balanceAfter,
          `${mobile_network} - ${plan.name}`,
          mobile_number,
          requestId, // provisional, will update to orderid if returned
          'Order placed',
        ],
      );

      await client.query('COMMIT');

      committed = true;
      client.release();
      // Build provider URL (GET)
      const callbackUrl = `${origin}/api/data/ck/callback`; // They will append query params
      const url = buildCKUrl('/APIDatabundleV1.asp', {
        UserID: CK_USER_ID,
        APIKey: CK_API_KEY,
        MobileNetwork: mobile_network,
        DataPlan: data_plan,
        MobileNumber: mobile_number,
        RequestID: requestId,
        CallBackURL: callbackUrl,
      });

      try {
        const response = await fetch(url, { timeout: 20000, redirect: 'error' });
        if (response.ok) {
          const data = await response.json();
          const order = String(data.orderid || '');
          if (/^\d+$/.test(order) && !data.error && (!data.requestid || String(data.requestid) === requestId))
            await pool.query(
              "UPDATE transactions SET transaction_ref=$1 WHERE request_id=$2 AND status='pending' AND transaction_ref=request_id",
              [order, requestId],
            );
        }
      } catch {
        console.warn('CK verification pending');
      }
      // Do not assume the initial reply delivered the product. Read supplier history once.
      try {
        const checked = await ck.verify(pool, { ref: requestId, uid });
        if (checked?.status_mapped === 'success')
          return res.json({ success: true, status: 'SUCCESS', request_id: requestId, msg: 'Data delivered' });
        if (checked?.status_mapped === 'refunded')
          return res
            .status(400)
            .json({
              success: false,
              status: 'REFUNDED',
              request_id: requestId,
              msg: 'Verified return credited.',
            });
      } catch {
        console.warn('CK history unconfirmed');
      }
      return res.status(202).json({
        success: false,
        status: 'pending',
        request_id: requestId,
        msg: 'Funds reserved; delivery is not yet confirmed. Check history before retrying.',
      });
    } catch (e) {
      if (!committed) await client.query('ROLLBACK');
      throw e;
    } finally {
      if (!committed) client.release();
    }
  } catch {
    return res.status(503).json({ success: false, msg: 'Check history before retrying.' });
  }
});
router.all('/callback', limiter, async (req, res) => {
  const hint = req.query.requestid || req.query.RequestID,
    order = req.query.orderid || req.query.OrderID;
  if (typeof hint !== 'string' && typeof order !== 'string') return res.sendStatus(400);
  try {
    await ck.verify(pool, hint ? { ref: hint } : { order });
    return res.sendStatus(200);
  } catch {
    return res.sendStatus(503);
  }
});
router.get('/requery', auth, limiter, async (req, res) => {
  try {
    const result = await ck.verify(pool, {
      ref: req.query.requestid,
      order: req.query.orderid,
      uid: req.session.user.uid,
    });
    if (!result) return res.sendStatus(404);
    return res.json({
      success: true,
      status: result.status_mapped,
      request_id: result.tx.request_id,
    });
  } catch {
    return res.status(503).json({ success: false, msg: 'Status unavailable. Check history later.' });
  }
});
module.exports = router;
