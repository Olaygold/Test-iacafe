
// routes/jossyfey.user.js
// Hardened, secure, minimal integration for Jossyfey (DATA)
// - Debits immediately and creates tx as PROCESSING
// - Robust status classifier: maps ANY provider status/message to SUCCESS | FAILED | PROCESSING
// - If provider clearly FAILS -> refund immediately
// - If unclear (most cases) -> keep PROCESSING and watchdog will auto-refund after TTL
// - No provider response/body is stored in transactions (privacy/minimal logging)
// - Uses row locks + SKIP LOCKED; safe across multiple instances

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
// Auto-refund PROCESSING orders older than this (ms)
const JF_TIMEOUT_MS = parseInt(process.env.JF_TIMEOUT_MS || '', 10) || (8 * 60 * 1000); // 8 min
// Minimum gap between watchdog retries (ms)
const JF_MIN_RETRY_GAP_MS = parseInt(process.env.JF_MIN_RETRY_GAP_MS || '', 10) || (60 * 1000); // 1 min

if (!JF_API_KEY) {
  console.warn('⚠️ Jossyfey: DATAVTU_KEY is not set — purchases will fail.');
}

// ---------- AUTH ----------
function ensureAuth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });
  next();
}

// ---------- UTILITIES ----------
function makeRequestId(uid) {
  return `JD-${uid}-${Date.now()}-${crypto.randomUUID().split('-')[0]}`;
}
function normalizePhone(raw) {
  if (!raw) return '';
  return String(raw).replace(/\D+/g, '');
}
function safeMoney(n) {
  const x = Number(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
}

// Ultra-robust classifier that maps any provider status/message to our 3 states.
function classifyStatus(statusRaw, messageRaw) {
  const s = (statusRaw || '').toString().toLowerCase();
  const m = (messageRaw || '').toString().toLowerCase();
  const txt = `${s} ${m}`;

  // Quick numeric/success codes
  const okCodes = ['00', '200', '201']; // common success-ish codes
  if (okCodes.some(c => s === c || m.includes(` ${c}`) || m === c)) return 'SUCCESS';

  // Positive tokens
  const successHints = [
    'success', 'successful', 'completed', 'complete', 'done', 'delivered', 'ok', 'approved', 'credited'
  ];
  if (successHints.some(h => s.includes(h) || m.includes(h))) return 'SUCCESS';

  // Hard-fail tokens (catch many variants)
  const failHints = [
    'fail', 'failed', 'declin', 'error', 'invalid', 'insufficient', 'insuff', 'not allowed',
    'not permitted', 'not available', 'unavailable', 'timeout', 'timed out', 'reversed',
    'reverse', 'cancel', 'canceled', 'cancelled', 'blocked', 'blacklist', 'duplicate',
    'duplicate order', 'exceed', 'exceeded', 'reject', 'denied'
  ];
  if (failHints.some(h => txt.includes(h))) return 'FAILED';

  // Processing-ish tokens
  const procHints = [
    'process', 'pending', 'queue', 'queued', 'init', 'initiated', 'created',
    'accepted', 'in progress', 'on hold', 'await', 'waiting', 'request received', 'order received'
  ];
  if (procHints.some(h => txt.includes(h))) return 'PROCESSING';

  // Fallbacks:
  if (!statusRaw && !messageRaw) return 'PROCESSING';
  // If HTTP was ok and message is neutral -> PROCESSING
  return 'PROCESSING';
}

// ---------- PLANS ----------
// GET /api/jossyfey/plans?network=&type=&q=
router.get('/plans', ensureAuth, async (req, res) => {
  const { network, type, q } = req.query;
  const conds = ['jd.active = true', 'COALESCE(tf.disabled,false) = false'];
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
    const result = await pool.query(`
      SELECT jd.id, jd.network, jd.plan, jd.type, jd.service_id, jd.amount_user, jd.amount_api, jd.validity
      FROM public.josseyfey_data jd
      LEFT JOIN public.josseyfey_data_type_flags tf
        ON UPPER(tf.network) = UPPER(jd.network) AND UPPER(tf.type) = UPPER(jd.type)
      ${where}
      ORDER BY jd.network ASC, jd.type ASC, jd.amount_user ASC, jd.id ASC
    `, params);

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

  if (!service_id || !mobileNumber) {
    return res.status(400).json({ success: false, msg: 'service_id and mobileNumber are required' });
  }

  const phone = normalizePhone(mobileNumber);
  if (phone.length < 10 || phone.length > 14) {
    return res.status(400).json({ success: false, msg: 'Invalid mobile number' });
  }

  const client = await pool.connect();
  try {
    // PHASE 1: validate + debit + insert tx (no network here)
    await client.query('BEGIN');

    // Lock user
    const ures = await client.query(
      'SELECT uid, balance, pin, is_locked FROM public.users WHERE uid=$1 FOR UPDATE',
      [uid]
    );
    if (!ures.rows.length) throw new Error('User not found');
    const user = ures.rows[0];
    if (user.is_locked) throw new Error('Account is locked');

    // PIN check
    if (user.pin) {
      if (!pin) throw new Error('Transaction PIN required');
      const ok = await bcrypt.compare(String(pin), user.pin);
      if (!ok) throw new Error('Invalid PIN');
    }

    // Fetch plan
    const planRes = await client.query(`
      SELECT jd.id, jd.network, jd.plan, jd.type, jd.service_id, jd.amount_user, jd.amount_api, jd.validity
      FROM public.josseyfey_data jd
      LEFT JOIN public.josseyfey_data_type_flags tf
        ON UPPER(tf.network) = UPPER(jd.network) AND UPPER(tf.type) = UPPER(jd.type)
      WHERE UPPER(jd.service_id) = $1
        AND jd.active = true
        AND COALESCE(tf.disabled,false) = false
      LIMIT 1
    `, [service_id.toUpperCase()]);
    if (!planRes.rows.length) throw new Error('Plan not found or disabled');

    const plan = planRes.rows[0];
    const productName = `${plan.network} • ${plan.plan} (${plan.type})`;
    const amount = safeMoney(plan.amount_user);

    if (safeMoney(user.balance) < amount) throw new Error('Insufficient balance');

    const balance_before = safeMoney(user.balance);
    const balance_after = safeMoney(balance_before - amount);

    const request_id = makeRequestId(uid);

    // Insert tx as PROCESSING (no provider payload stored)
    const txInsert = await client.query(`
      INSERT INTO public.transactions
        (request_id, uid, type, status, amount, balance_before, balance_after,
         phone, product, service_id, customer_id, message, provider, created_at, updated_at)
      VALUES
        ($1,$2,'data','PROCESSING',$3,$4,$5,$6,$7,$8,$9,'Initialized','JO',now(),now())
      RETURNING id
    `, [
      request_id, uid, amount, balance_before, balance_after,
      phone, productName, plan.service_id, phone
    ]);
    const txId = txInsert.rows[0].id;

    // Debit user
    await client.query('UPDATE public.users SET balance=$1 WHERE uid=$2', [balance_after, uid]);

    await client.query('COMMIT');

    // PHASE 2: Provider call
    let providerStatus = 'PROCESSING';
    let providerMsg = 'OK';
    let providerRef = null;

    try {
      const resp = await fetch(JF_ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Token ${JF_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ serviceID: String(plan.service_id), mobileNumber: phone }),
        timeout: 20000
      });
      const text = await resp.text();
      let json = {};
      try { json = JSON.parse(text || '{}'); } catch {}

      const rawStatus = json?.status || json?.data?.status || '';
      const rawMsg = json?.message || json?.msg || rawStatus || (resp.ok ? 'OK' : `HTTP ${resp.status}`);
      providerStatus = classifyStatus(rawStatus, rawMsg);
      providerMsg = rawMsg;
      providerRef = json?.reference || json?.data?.reference || null;

      // If HTTP not OK but not clearly failed -> treat as PROCESSING; watchdog will handle timeout/refund.
      if (!resp.ok && providerStatus !== 'SUCCESS') providerStatus = 'PROCESSING';
    } catch (e) {
      providerStatus = 'PROCESSING';
      providerMsg = 'Network error';
    }

    // PHASE 3: finalize (lock rows again)
    await client.query('BEGIN');

    // Lock tx
    const txRowRes = await client.query('SELECT * FROM public.transactions WHERE id=$1 FOR UPDATE', [txId]);
    const txRow = txRowRes.rows[0];
    if (!txRow) {
      await client.query('ROLLBACK');
      return res.status(500).json({ success: false, msg: 'Transaction missing after insert' });
    }

    // Explicit FAIL -> refund now
    if (providerStatus === 'FAILED') {
      const urow = await client.query('SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE', [uid]);
      const curBal = safeMoney(urow.rows[0].balance);
      const newBal = safeMoney(curBal + amount);

      await client.query('UPDATE public.users SET balance=$1 WHERE uid=$2', [newBal, uid]);
      await client.query(`
        UPDATE public.transactions
           SET status='FAILED',
               reference=COALESCE($2, reference),
               message=$3,
               balance_after=$4,
               updated_at=now()
         WHERE id=$1
      `, [txId, providerRef, providerMsg || 'Failed', newBal]);

      await client.query('COMMIT');
      return res.status(400).json({ success: false, msg: providerMsg || 'Failed', request_id, status: 'FAILED' });
    }

    // SUCCESS
    if (providerStatus === 'SUCCESS') {
      await client.query(`
        UPDATE public.transactions
           SET status='SUCCESS',
               reference=COALESCE($2, reference),
               message=$3,
               updated_at=now()
         WHERE id=$1
      `, [txId, providerRef, providerMsg || 'Success']);

      await client.query('COMMIT');
      return res.json({ success: true, msg: providerMsg || 'Success', request_id, status: 'SUCCESS' });
    }

    // Otherwise keep PROCESSING
    await client.query(`
      UPDATE public.transactions
         SET status='PROCESSING',
             reference=COALESCE($2, reference),
             message=$3,
             updated_at=now()
       WHERE id=$1
    `, [txId, providerRef, providerMsg || 'Processing']);

    await client.query('COMMIT');
    return res.json({ success: true, msg: providerMsg || 'Processing', request_id, status: 'PROCESSING' });

  } catch (err) {
    console.error('Jossyfey purchase error:', err.message);
    try { await pool.query('ROLLBACK'); } catch {}
    return res.status(500).json({ success: false, msg: err.message || 'Server error' });
  } finally {
    // @ts-ignore
    if (typeof client.release === 'function') client.release();
  }
});

// ---------- WATCHDOG (AUTO TIMEOUT & REFUND) ----------
// Every 60s: refund PROCESSING JO orders older than TTL (and not recently updated)
async function watchdogJossyfey() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const stuck = await client.query(
      `SELECT id, uid, amount
         FROM public.transactions
        WHERE provider='JO'
          AND status='PROCESSING'
          AND now() - created_at > make_interval(secs => $1/1000)
          AND now() - updated_at > make_interval(secs => $2/1000)
        ORDER BY created_at ASC
        LIMIT 100
        FOR UPDATE SKIP LOCKED`,
      [JF_TIMEOUT_MS, JF_MIN_RETRY_GAP_MS]
    );

    for (const row of stuck.rows) {
      try {
        const ures = await client.query('SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE', [row.uid]);
        if (!ures.rows.length) {
          // Mark FAILED with message even if user missing
          await client.query(
            `UPDATE public.transactions
               SET status='FAILED',
                   message=COALESCE(message,'Processing') || ' • Timed out',
                   updated_at=now()
             WHERE id=$1`,
            [row.id]
          );
          continue;
        }
        const curBal = safeMoney(ures.rows[0].balance);
        const newBal = safeMoney(curBal + safeMoney(row.amount));

        await client.query('UPDATE public.users SET balance=$1 WHERE uid=$2', [newBal, row.uid]);
        await client.query(
          `UPDATE public.transactions
             SET status='FAILED',
                 message=COALESCE(message,'Processing') || ' • Timed out',
                 balance_after=$2,
                 updated_at=now()
           WHERE id=$1`,
          [row.id, newBal]
        );
      } catch (e) {
        console.warn('watchdog refund error tx', row.id, e.message);
        // leave for next run
      }
    }

    await client.query('COMMIT');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('watchdogJossyfey error:', e.message);
  } finally {
    client.release();
  }
}

// Run watchdog every 60s
setInterval(watchdogJossyfey, 60 * 1000);

module.exports = router;
