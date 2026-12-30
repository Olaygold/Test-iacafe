require('dotenv').config();
const express = require('express');
const { pool } = require('../db');
const { types } = require('pg');

const bcrypt = require('bcrypt');
const crypto = require('crypto');
const fetch = require('node-fetch'); // npm i node-fetch@2
const router = express.Router();

// Parse NUMERIC -> float
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));

// ---------- CONFIG ----------
const JF_ENDPOINT = 'https://jossyfeydataservices.com.ng/api/data';
const JF_API_KEY = process.env.DATAVTU_KEY || '';
if (!JF_API_KEY) {
  console.warn('⚠️ Jossyfey: DATAVTU_KEY is not set — purchases will fail.');
}

// ---------- AUTH ----------
function ensureAuth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });
  next();
}

// ---------- UTILITIES ----------
function normalizePhone(raw) {
  if (!raw) return '';
  return String(raw).replace(/\D+/g, '');
}
function safeMoney(n) {
  const x = Number(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
}

// ---------- PLANS ----------
// GET /api/jossyfey/plans?network=&type=&q=
router.use(['/plans', '/purchase'], (req, res, next) =>
  JF_API_KEY.trim() ? next() : require('../lib/unavailable')(req, res),
);
router.get('/plans', ensureAuth, async (req, res) => {
  const { network, type, q } = req.query;
  const conds = ['jd.active = true AND jd.amount_user>0', 'COALESCE(tf.disabled,false) = false'];
  const params = [];

  if (network) {
    params.push(network.trim().toUpperCase());
    conds.push(`UPPER(jd.network) = $${params.length}`);
  }
  if (type) {
    params.push(type.trim().toUpperCase());
    conds.push(`UPPER(jd.type) = $${params.length}`);
  }
  if (q) {
    params.push(`%${q.trim().toUpperCase()}%`);
    const i = params.length;
    conds.push(`(UPPER(jd.plan) ILIKE $${i} OR UPPER(jd.service_id) ILIKE $${i})`);
  }

  const where = `WHERE ${conds.join(' AND ')}`;

  try {
    const result = await pool.query(
      `
      SELECT jd.id, jd.network, jd.plan, jd.type, jd.service_id, jd.amount_user, jd.amount_api, jd.validity
      FROM public.josseyfey_data jd
      LEFT JOIN public.josseyfey_data_type_flags tf
        ON UPPER(tf.network) = UPPER(jd.network) AND UPPER(tf.type) = UPPER(jd.type)
      ${where}
      ORDER BY jd.network ASC, jd.type ASC, jd.amount_user ASC, jd.id ASC
    `,
      params,
    );

    res.json({ success: true, data: result.rows });
  } catch (err) {
    console.error('JF plans error:', err.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ---------- PURCHASE (DATA) ----------
// POST /api/jossyfey/purchase
router.post('/purchase', ensureAuth, async (req, res) => {
  const uid = req.session.user.uid;
  const { service_id, mobileNumber, pin } = req.body || {};

  if (
    typeof service_id !== 'string' ||
    !service_id ||
    !mobileNumber ||
    typeof req.body.requestId !== 'string' ||
    !/^[-a-f0-9]{36}$/i.test(req.body.requestId)
  ) {
    return res.status(400).json({ success: false, msg: 'service_id and mobileNumber are required' });
  }

  const phone = normalizePhone(mobileNumber);
  if (!/^(?:234|0)[789][01]\d{8}$/.test(phone)) {
    return res.status(400).json({ success: false, msg: 'Invalid mobile number' });
  }

  const request_id =
    'JD-' +
    crypto
      .createHash('sha256')
      .update(uid + ':' + req.body.requestId)
      .digest('hex')
      .slice(0, 32);
  let client = await pool.connect().catch(() => null);
  if (!client) return require('../lib/unavailable')(req, res);
  let reserved = false;
  try {
    // PHASE 1: validate + debit + insert tx (no network here)
    await client.query('BEGIN');

    // Lock user
    const ures = await client.query(
      'SELECT uid, balance, pin, is_locked FROM public.users WHERE uid=$1 FOR UPDATE',
      [uid],
    );
    if (!ures.rows.length) throw new Error('User not found');
    const user = ures.rows[0];
    if (user.is_locked) throw new Error('Account is locked');

    if ((await client.query('SELECT 1 FROM transactions WHERE request_id=$1', [request_id])).rowCount) {
      await client.query('ROLLBACK');
      return res
        .status(409)
        .json({ success: false, msg: 'Already received. Check transaction history.', request_id });
    }
    if (!user.pin) throw Error('Transaction PIN required');
    if (user.pin) {
      if (!pin) throw new Error('Transaction PIN required');
      const ok = await bcrypt.compare(String(pin), user.pin);
      if (!ok) throw new Error('Invalid PIN');
    }

    // Fetch plan
    const planRes = await client.query(
      `
      SELECT jd.id, jd.network, jd.plan, jd.type, jd.service_id, jd.amount_user, jd.amount_api, jd.validity
      FROM public.josseyfey_data jd
      LEFT JOIN public.josseyfey_data_type_flags tf
        ON UPPER(tf.network) = UPPER(jd.network) AND UPPER(tf.type) = UPPER(jd.type)
      WHERE UPPER(jd.service_id) = $1
        AND jd.active = true AND jd.amount_user>0
        AND COALESCE(tf.disabled,false) = false
      LIMIT 2 FOR SHARE OF jd
    `,
      [service_id.toUpperCase()],
    );
    if (planRes.rowCount !== 1) throw new Error('Plan not found or disabled');

    const plan = planRes.rows[0];
    const productName = `${plan.network} • ${plan.plan} (${plan.type})`;
    const amount = safeMoney(plan.amount_user);

    if (safeMoney(user.balance) < amount) throw new Error('Insufficient balance');

    const balance_before = safeMoney(user.balance);
    const balance_after = safeMoney(balance_before - amount);

    if (amount <= 0 || amount !== req.body.quoted_price) throw Error('Price changed. Refresh plans.');

    // Insert tx as PROCESSING (no provider payload stored)
    const txInsert = await client.query(
      `
      INSERT INTO public.transactions
        (request_id, uid, type, status, amount, amount_charged, balance_before, balance_after,
         phone, product, service_id, customer_id, message, provider, created_at, updated_at)
      VALUES
        ($1,$2,'data','PROCESSING',$3,$3,$4,$5,$6,$7,$8,$9,'Initialized','JO',now(),now())
      RETURNING id
    `,
      [request_id, uid, amount, balance_before, balance_after, phone, productName, plan.service_id, phone],
    );
    const txId = txInsert.rows[0].id;

    // Debit user
    await client.query('UPDATE public.users SET balance=$1 WHERE uid=$2', [balance_after, uid]);

    await client.query('COMMIT');

    reserved = true;
    client.release();
    client = null;
    let providerStatus = 'PROCESSING';
    let providerMsg = 'OK';
    let providerRef = null;

    try {
      const resp = await fetch(JF_ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Token ${JF_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ serviceID: String(plan.service_id), mobileNumber: phone }),
        redirect: 'error',
        timeout: 20000,
      });
      const text = await resp.text();
      let json = {};
      try {
        json = JSON.parse(text || '{}');
      } catch {}

      providerStatus = require('../lib/dataOutcome')(json, resp.status);
      providerMsg =
        providerStatus === 'SUCCESS'
          ? 'Delivered'
          : providerStatus === 'FAILED'
            ? 'Not delivered. Refunded to wallet.'
            : 'Check transaction history before trying again.';
      providerRef = json?.reference || json?.data?.reference || null;
    } catch (e) {
      providerStatus = 'PROCESSING';
      providerMsg = 'Network error';
    }

    // PHASE 3: finalize (lock rows again)
    client = await pool.connect();
    await client.query('BEGIN');

    // Lock tx
    const txRowRes = await client.query('SELECT * FROM public.transactions WHERE id=$1 FOR UPDATE', [txId]);
    const txRow = txRowRes.rows[0];
    if (!txRow) {
      await client.query('ROLLBACK');
      return res.status(500).json({ success: false, msg: 'Transaction missing after insert' });
    }

    if (txRow.status !== 'PROCESSING') throw Error('Already resolved');
    // Explicit FAIL -> refund now
    if (providerStatus === 'FAILED') {
      await require('../lib/settle').returnDebit(client, txRow, amount);
      await client.query(
        `UPDATE public.transactions SET status='REFUNDED',reference=COALESCE($2,reference),message=$3,updated_at=now() WHERE id=$1`,
        [txId, providerRef, providerMsg],
      );
      await client.query('COMMIT');
      return res.status(400).json({ success: false, msg: providerMsg, request_id, status: 'REFUNDED' });
    }
    // SUCCESS
    if (providerStatus === 'SUCCESS') {
      await client.query(
        `
        UPDATE public.transactions
           SET status='SUCCESS',
               reference=COALESCE($2, reference),
               message=$3,
               updated_at=now()
         WHERE id=$1
      `,
        [txId, providerRef, providerMsg || 'Success'],
      );

      await client.query('COMMIT');
      return res.json({ success: true, msg: providerMsg || 'Success', request_id, status: 'SUCCESS' });
    }

    // Otherwise keep PROCESSING
    await client.query(
      `
      UPDATE public.transactions
         SET status='PROCESSING',
             reference=COALESCE($2, reference),
             message=$3,
             updated_at=now()
       WHERE id=$1
    `,
      [txId, providerRef, providerMsg || 'Processing'],
    );

    await client.query('COMMIT');
    return res.status(202).json({
      success: false,
      msg: 'Delivery pending. Check transaction history before trying again.',
      request_id,
      status: 'PROCESSING',
    });
  } catch (err) {
    console.error('Premium data checkout:', err.code || err.name);
    try {
      await client.query('ROLLBACK');
    } catch {}
    if (reserved)
      return res.status(202).json({
        success: false,
        status: 'PROCESSING',
        request_id,
        msg: 'Delivery unconfirmed. Check transaction history.',
      });
    const known = [
      'Transaction PIN required',
      'Invalid PIN',
      'Plan not found or disabled',
      'Price changed. Refresh plans.',
      'Insufficient balance',
      'Account is locked',
    ].includes(err.message);
    return res
      .status(known ? 400 : 503)
      .json({ success: false, msg: known ? err.message : 'Unable to confirm. Check transaction history.' });
  } finally {
    // @ts-ignore
    if (typeof client?.release === 'function') client.release();
  }
});

// Unconfirmed deliveries require provider evidence, never age-based refunds.
module.exports = router;
