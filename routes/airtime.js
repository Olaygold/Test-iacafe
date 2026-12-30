'use strict';
const express = require('express');
const router = express.Router();

const { pool } = require('../db');

// ─── v5.0: Import referral transaction recorder ───────────────────────────────
// This updates the referred user's transaction count
// and checks if they have hit 10 transactions + ₦1000 spend
// If yes → referral is marked as qualified → referrer gets ₦120 after 3 days
const recordReferralTransaction = (...args) => require('../server').recordReferralTransaction(...args);

// ─── Auth ─────────────────────────────────────────────────────────────────────
function auth(req, res, next) {
  if (!req.session?.user) {
    return res.status(401).json({ code: 'rest_forbidden', message: 'Unauthorized' });
  }
  next();
}

// ─── Constants ────────────────────────────────────────────────────────────────
const DEFAULT_PROVIDER = (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').toLowerCase().trim();

const NETWORKS = ['mtn', 'airtel', 'glo', '9mobile'];
const PHONE_RX = /^\+?(\d){11,16}$/;

const PROVIDERS = {
  VTU2: 'VTU 2',
  AMAKSUB: 'VTU 3',
};

const air = require('../lib/airDelivery');
function selectProvider(amount) {
  switch (DEFAULT_PROVIDER) {
    case 'amaksub':
      return PROVIDERS.AMAKSUB;
    case 'vtu2':
      return PROVIDERS.VTU2;
    case 'split':
    default:
      return PROVIDERS.VTU2;
  }
}

function minAmountFor(service_id) {
  if (DEFAULT_PROVIDER === 'amaksub') return 50;
  return service_id === 'mtn' ? 10 : 50;
}

function normalizePhone(phone) {
  let p = phone.replace(/\D/g, '');
  if (p.startsWith('234') && p.length === 13) p = '0' + p.slice(3);
  return p;
}

const rates = require('../lib/rates');
const priceKey = DEFAULT_PROVIDER === 'amaksub' ? 'airtime.web.amaksub' : 'airtime.web.247';
function pending(res, request_id) {
  return res
    .status(202)
    .json({
      code: 'pending',
      message: 'Awaiting confirmation. Check history before trying again.',
      data: { request_id },
    });
}
router.get('/config', async (req, res) => {
  const rate = await rates.get(pool, priceKey).catch(() => null);
  if (rate === null) return require('../lib/unavailable')(req, res);
  res.set('Cache-Control', 'no-store');
  const isAmaksub = DEFAULT_PROVIDER === 'amaksub';
  res.json({
    code: 'success',
    data: {
      available:
        air.ready(selectProvider()) &&
        (await require('../lib/serviceGate')
          .open(pool, 'airtime')
          .catch(() => false)),
      active_provider: isAmaksub ? 'amaksub' : 'legacy',
      discount_percent: rate,
      discount_label: `${rate}%`,
      min_amounts: {
        mtn: isAmaksub ? 50 : 10,
        airtel: 50,
        glo: 50,
        '9mobile': 50,
      },
      max_amount: 50000,
    },
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v2/airtime
// ─────────────────────────────────────────────────────────────────────────────
router.post('/', auth, async (req, res) => {
  try {
    const { uid } = req.session.user;
    let { request_id, phone, service_id, amount } = req.body || {};

    // ── Validate ──────────────────────────────────────────────────────────
    if (!request_id || typeof request_id !== 'string' || !/^[a-zA-Z0-9_-]{1,50}$/.test(request_id)) {
      return res.status(400).json({
        code: 'missing_fields',
        message: 'request_id required (max 50 chars)',
      });
    }
    if (!phone || !service_id || !amount) {
      return res.status(400).json({
        code: 'missing_fields',
        message: 'phone, service_id and amount required',
      });
    }

    service_id = String(service_id).toLowerCase().trim();
    if (!NETWORKS.includes(service_id)) {
      return res.status(400).json({ code: 'invalid_service', message: 'Invalid service_id' });
    }

    if (typeof phone !== 'string' || !/^\+?[0-9 -]+$/.test(phone))
      return res.status(400).json({ code: 'invalid_phone', message: 'Enter a Nigerian number' });
    phone = normalizePhone(phone);
    if (!/^0[789][01]\d{8}$/.test(phone) || phone.length !== 11) {
      return res.status(400).json({ code: 'invalid_service', message: 'Phone must be 11 digits' });
    }

    const rawAmount = String(amount).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(rawAmount)) {
      return res.status(400).json({ code: 'invalid_amount', message: 'Invalid amount' });
    }
    amount = Math.round(parseFloat(rawAmount) * 100) / 100;

    if (!Number.isSafeInteger(amount))
      return res.status(400).json({ code: 'invalid_amount', message: 'Enter a whole naira amount.' });
    if (amount < minAmountFor(service_id)) {
      return res.status(400).json({
        code: 'below_minimum_amount',
        message: `Minimum for ${service_id.toUpperCase()} is ₦${minAmountFor(service_id)}`,
      });
    }
    if (amount > 50000) {
      return res.status(400).json({
        code: 'above_maximum_amount',
        message: 'Maximum is ₦50,000',
      });
    }

    // ── Duplicate check ───────────────────────────────────────────────────
    const dup = await pool.query('SELECT status FROM transactions WHERE request_id=$1 LIMIT 1', [request_id]);
    if (dup.rowCount > 0) {
      return res.status(409).json({
        code: 'duplicate_request_id',
        message: 'request_id already used',
      });
    }

    // ── Pricing ───────────────────────────────────────────────────────────
    const primaryProvider = selectProvider(amount);
    const rate = await rates.get(pool, priceKey);
    if (req.body.quoted_rate != null && req.body.quoted_rate !== rate)
      return res
        .status(409)
        .json({ code: 'price_changed', message: 'Rate changed. Refresh and confirm the new price.' });
    const discount = rates.discount(Math.round(amount * 100), rate) / 100;
    const amount_charged = Number((amount - discount).toFixed(2));

    if (!air.ready(primaryProvider) || amount_charged <= 0) return require('../lib/unavailable')(req, res);
    const reference = air.reference();
    // ── Deduct wallet ─────────────────────────────────────────────────────
    const client = await pool.connect();
    let balance_before, balance_after;

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [request_id]);
      if ((await client.query('SELECT 1 FROM transactions WHERE request_id=$1', [request_id])).rowCount) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(409).json({ code: 'duplicate_request_id', message: 'Request already received' });
      }
      const lockedRate = await client.query('select value from cafe_ops.rates where key=$1 for share', [
        priceKey,
      ]);
      if (Number(lockedRate.rows[0]?.value) !== rate) {
        await client.query('ROLLBACK');
        client.release();
        return res
          .status(409)
          .json({ code: 'price_changed', message: 'Rate changed. Reload to confirm the new price.' });
      }
      const ures = await client.query('SELECT balance,pin,is_locked FROM users WHERE uid=$1 FOR UPDATE', [
        uid,
      ]);
      if (!ures.rowCount) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(404).json({ code: 'rest_forbidden', message: 'User not found' });
      }

      const user = ures.rows[0];
      if (
        user.is_locked ||
        !user.pin ||
        typeof req.body.pin !== 'string' ||
        !/^\d{4}$/.test(req.body.pin) ||
        !(await require('bcrypt').compare(req.body.pin, user.pin))
      ) {
        await client.query('ROLLBACK');
        client.release();
        return res
          .status(403)
          .json({ code: 'pin_required', message: 'Enter your transaction PIN or set one on the dashboard.' });
      }
      balance_before = Number(user.balance || 0);
      if (balance_before < amount_charged) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(402).json({ code: 'insufficient_funds', message: 'Insufficient balance' });
      }

      balance_after = Number((balance_before - amount_charged).toFixed(2));

      await client.query(
        `INSERT INTO transactions
           (request_id, uid, type, status, amount, amount_charged, discount,
            balance_before, balance_after, phone, product, service_id,
            message, provider, transaction_ref, created_at)
         VALUES ($1,$2,'airtime','pending',$3,$4,$5,$6,$7,$8,'Airtime',$9,'Order placed',$10,$11,NOW())`,
        [
          request_id,
          uid,
          amount,
          amount_charged,
          discount,
          balance_before,
          balance_after,
          phone,
          service_id,
          primaryProvider,
          reference,
        ],
      );

      await air.reserve(client, {
        uid,
        channel: 'web',
        request: request_id,
        reference,
        provider: primaryProvider,
      });
      await client.query('UPDATE users SET balance=$1 WHERE uid=$2', [balance_after, uid]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      client.release();
      throw e;
    }
    client.release();

    const state = await air.send(pool, reference).catch(() => 'pending');
    if (state === 'refunded')
      return res
        .status(422)
        .json({
          code: 'refunded',
          message: 'Airtime not delivered. Your wallet was credited.',
          data: { request_id, refunded: true },
        });
    if (state !== 'success') return pending(res, request_id);
    return res.json({
      code: 'success',
      message: 'Airtime delivered',
      reference: request_id,
      data: {
        order_id: reference,
        status: state,
        product_name: 'Airtime',
        service_name: service_id.toUpperCase(),
        phone,
        amount,
        discount: discount.toFixed(2),
        amount_charged: amount_charged.toFixed(2),
        provider: primaryProvider,
        request_id,
      },
    });
  } catch (e) {
    console.error('Airtime checkout deferred', e.code || e.name);
    return res.status(503).json({ code: 'unconfirmed', message: 'Check Transactions before retrying.' });
  }
});
// ─── Recent transactions ──────────────────────────────────────────────────────
router.get('/recent', auth, async (req, res) => {
  try {
    const { uid } = req.session.user;
    const limit = Math.min(parseInt(req.query.limit || '5', 10), 20);
    const { rows } = await pool.query(
      `SELECT id, request_id, status, amount, amount_charged, discount,
              phone, service_id, message, provider, created_at
         FROM transactions
        WHERE uid=$1 AND type='airtime'
        ORDER BY id DESC LIMIT $2`,
      [uid, limit],
    );
    res.json({ code: 'success', data: rows });
  } catch (err) {
    console.error('[Airtime recent]', err);
    res.status(500).json({ code: 'server_error', message: 'Server error' });
  }
});
require('../lib/settle').register(router, pool, recordReferralTransaction);
// ─────────────────────────────────────────────────────────────────────────────
module.exports = router;
module.exports.sendGift = async (provider, reference, phone, network, amount) => {
  const status = await air.contact(
    { provider: provider === 'amaksub' ? 'VTU 3' : 'VTU 2', reference, phone, network, amount },
    false,
  );
  return { status, raw: { status, 'request-id': reference } };
};
