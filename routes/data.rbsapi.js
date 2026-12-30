// routes/data.rbsapi.js
// 247api Data – secure debit-first flow
// - Auth via session
// - Validates PIN (if set)
// - Debits first + creates tx as PROCESSING
// - Calls provider with request-id
// - Classifies outcome: SUCCESS | FAILED | PROCESSING
//   • SUCCESS: provider success
//   • FAILED: provider failed OR HTTP 4xx OR ambiguous 2xx that looks like failure
//   • PROCESSING: provider says pending/processing/queued OR 5xx/network
// - Immediate refund on FAILED
// - Keep PROCESSING on network/5xx; watchdog auto-refunds after TTL
// - Minimal provider logging; no provider response body stored
// - Safe across multi-instances via row locks + SKIP LOCKED watchdog

require('dotenv').config();
const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const fetch = require('node-fetch'); // npm i node-fetch@2
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { types } = require('pg');
const { pool } = require('../db');

// Parse NUMERIC -> float
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));

// ---------- CONFIG ----------
const A247_BASE = process.env.A247_BASE || 'https://247api.com.ng';
const A247_API_KEY = process.env.A247_API_KEY || process.env.API_247_API_KEY || '';
const A247_TIMEOUT_MS = parseInt(process.env.A247_TIMEOUT_MS || '', 10) || (8 * 60 * 1000); // 8 min
const A247_MIN_RETRY_GAP_MS = parseInt(process.env.A247_MIN_RETRY_GAP_MS || '', 10) || (60 * 1000); // 1 min
const A247_PROVIDER_CODE = 'A247'; // provider tag used in transactions

if (!A247_API_KEY) {
  console.warn('⚠️ 247api: A247_API_KEY not set — purchases will fail.');
}

// ---------- MIDDLEWARE ----------
function ensureAuth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });
  next();
}

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

// ---------- HELPERS ----------
function makeRequestId(uid) {
  return `A247-${uid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}
function safeMoney(n) {
  const x = Number(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
}
function normalizeDigits(s) {
  return String(s || '').replace(/\D+/g, '');
}
function toProviderPhone(raw) {
  const d = normalizeDigits(raw);
  if (d.startsWith('234') && d.length >= 13 && d.length <= 14) return d; // 234 + 10/11
  if (d.length === 11 && d.startsWith('0')) return d; // 070..., 090...
  if (d.length === 10) return '0' + d;
  // Fallback to original digits
  return d;
}
function isHttpHardFail(status) {
  return status >= 400 && status < 500;
}
function classify247(json, httpStatus) {
  // Robust classification:
  // - Treat explicit body "failed/error/invalid" as FAILED (even on 200)
  // - Only treat PROCESSING if body says pending/processing/queued OR on 5xx/network errors
  // - 4xx => FAILED
  const s = (json?.status || json?.data?.status || '').toString().trim().toLowerCase();
  const msg = (json?.message || json?.msg || json?.data?.message || '').toString().trim().toLowerCase();
  const codeNum = Number(json?.code);

  // 4xx => hard fail
  if (isHttpHardFail(httpStatus)) return 'FAILED';
  // 5xx => uncertain; keep processing (watchdog will refund on TTL)
  if (httpStatus >= 500 && httpStatus < 600) return 'PROCESSING';

  // If provider includes a numeric code we can use it
  if (Number.isFinite(codeNum)) {
    if (codeNum >= 200 && codeNum < 300) return 'SUCCESS';
    if (codeNum === 102 || codeNum === 202) return 'PROCESSING';
    if (codeNum >= 400 && codeNum < 500) return 'FAILED';
    if (codeNum >= 500) return 'PROCESSING';
  }

  // Success signals
  const successVals = new Set(['success', 'successful', 'ok', 'completed', 'done']);
  if (successVals.has(s) || /\bsuccess(ful|)\b/.test(msg)) return 'SUCCESS';

  // Pending/processing signals
  const pendingVals = new Set(['pending', 'processing', 'queued', 'in-progress', 'in_progress', 'initiated']);
  if (pendingVals.has(s) || /(pending|process(ing)?|queue|in[-_\s]?progress|await|verif)/.test(msg)) {
    return 'PROCESSING';
  }

  // Explicit fail/error signals in 2xx bodies
  const failVals = new Set(['failed', 'failure', 'error', 'declined', 'rejected', 'cancelled', 'canceled']);
  if (failVals.has(s) || /(fail|error|declin|reject|invalid|not\s*found|insufficient|expired|mismatch)/.test(msg)) {
    return 'FAILED';
  }

  // Unknown 2xx with no pending keywords => safer to FAIL (so user isn’t stuck)
  if (httpStatus >= 200 && httpStatus < 300) return 'FAILED';

  // Default (e.g., network error branch sets this later): PROCESSING
  return 'PROCESSING';
}

// ---------- PLANS ----------
// GET /api/247/plans?network_id=1
router.get('/plans', ensureAuth, limiter, async (req, res) => {
  try {
    const networkId = req.query.network_id ? Number(req.query.network_id) : null;
    const params = [];
    const conds = ['active = TRUE'];
    if (Number.isFinite(networkId)) {
      params.push(networkId);
      conds.push(`network_id = $${params.length}`);
    }
    const where = `WHERE ${conds.join(' AND ')}`;

    const { rows } = await pool.query(
      `SELECT id, network_id, data_plan, name, user_price, network_name, data_type, validity
       FROM api247_data_plans
       ${where}
       ORDER BY network_id ASC, user_price ASC, name ASC`,
      params
    );

    res.json({ success: true, data: rows });
  } catch (e) {
    console.error('A247 plans error:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ---------- PURCHASE ----------
// Body: { network:number, data_plan:number, phone:string, pin?:string, bypass?:boolean, requestId?:string }
// Only use price from DB (no markup here)
router.post('/purchase', ensureAuth, limiter, async (req, res) => {
  const uid = req.session.user.uid;

  try {
    const network = Number(req.body?.network);
    const data_plan = Number(req.body?.data_plan);
    const rawPhone = String(req.body?.phone || '').trim();
    const pin = req.body?.pin == null ? null : String(req.body.pin);
    const bypass = Boolean(req.body?.bypass);
    const clientReqId = req.body?.requestId || req.body?.['request-id'] || null;

    if (!Number.isFinite(network)) {
      return res.status(400).json({ success: false, msg: 'Invalid network' });
    }
    if (!Number.isFinite(data_plan)) {
      return res.status(400).json({ success: false, msg: 'Invalid data_plan' });
    }
    if (!rawPhone) {
      return res.status(400).json({ success: false, msg: 'Phone is required' });
    }

    const phone = toProviderPhone(rawPhone);
    if (phone.length < 11 || phone.length > 14) {
      return res.status(422).json({ success: false, msg: 'Invalid phone format' });
    }

    const client = await pool.connect();
    let txId = null;
    const request_id = clientReqId || makeRequestId(uid);
    let amount = 0;
    let productName = '';

    try {
      // PHASE 1: validate + PIN + balance + insert tx + debit
      await client.query('BEGIN');

      const ures = await client.query(
        'SELECT uid, balance, pin, is_locked FROM public.users WHERE uid=$1 FOR UPDATE',
        [uid]
      );
      if (!ures.rows.length) throw new Error('User not found');
      const user = ures.rows[0];
      if (user.is_locked) throw new Error('Account is locked');

      // PIN check only if user has one set
      if (user.pin) {
        if (!pin) throw new Error('Transaction PIN required');
        const ok = await bcrypt.compare(String(pin), user.pin);
        if (!ok) throw new Error('Invalid PIN');
      }

      // Fetch plan (only use price from DB)
      const planRes = await client.query(
        `SELECT name, user_price, network_id, data_plan FROM api247_data_plans
         WHERE network_id=$1 AND data_plan=$2 AND active=TRUE
         LIMIT 1`,
        [network, data_plan]
      );
      if (!planRes.rows.length) throw new Error('Plan not found or inactive');
      const plan = planRes.rows[0];

      amount = safeMoney(plan.user_price);
      productName = `${plan.name}`;

      const balance_before = safeMoney(ures.rows[0].balance);
      if (balance_before < amount) throw new Error('Insufficient balance');
      const balance_after = safeMoney(balance_before - amount);

      // Insert transaction as PROCESSING
      const ins = await client.query(
        `INSERT INTO public.transactions
           (request_id, transaction_ref, uid, type, status,
            amount, fee, balance_before, balance_after,
            phone, product, service_id, customer_id,
            message, provider, created_at, updated_at)
         VALUES
           ($1,$1,$2,'data','PROCESSING',
            $3,0,$4,$5,
            $6,$7,$8,$9,
            'Initialized',$10,now(),now())
         RETURNING id`,
        [
          request_id,
          uid,
          amount,
          balance_before,
          balance_after,
          phone,
          productName,
          plan.data_plan, // service_id stores provider data_plan id
          phone,          // customer_id mirrors phone
          A247_PROVIDER_CODE,
        ]
      );
      txId = ins.rows[0].id;

      // Debit user
      await client.query('UPDATE public.users SET balance=$1 WHERE uid=$2', [balance_after, uid]);

      await client.query('COMMIT');
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch {}
      throw e;
    } finally {
      client.release();
    }

    // PHASE 2: Provider call
    let providerJson = null;
    let httpStatus = 0;
    let providerMsg = 'OK';
    let finalStatus = 'PROCESSING';

    try {
      const resp = await fetch(`${A247_BASE}/api/data`, {
        method: 'POST',
        headers: {
          Authorization: `Token ${A247_API_KEY}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          network,
          phone,
          bypass,
          'request-id': request_id,
          data_plan,
        }),
        timeout: 20000,
      });

      httpStatus = resp.status;
      providerJson = await resp.json().catch(() => ({}));
      providerMsg =
        providerJson?.message ||
        providerJson?.msg ||
        providerJson?.status ||
        (resp.ok ? 'OK' : `HTTP ${httpStatus}`);

      finalStatus = classify247(providerJson, httpStatus);
    } catch (e) {
      providerMsg = 'Network error';
      finalStatus = 'PROCESSING';
    }

    // PHASE 3: finalize outcome
    const client2 = await pool.connect();
    try {
      await client2.query('BEGIN');

      // Lock tx
      const txRowRes = await client2.query(
        'SELECT id, uid, amount FROM public.transactions WHERE id=$1 FOR UPDATE',
        [txId]
      );
      const txRow = txRowRes.rows[0];
      if (!txRow) {
        await client2.query('ROLLBACK');
        return res.status(500).json({ success: false, msg: 'Transaction missing after insert' });
      }

      // FAILED (clear provider 4xx or explicit failure)
      if (finalStatus === 'FAILED') {
        const ures = await client2.query('SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE', [uid]);
        const curBal = safeMoney(ures.rows[0]?.balance || 0);
        // Refund the exact recorded amount from the tx row
        const amt = safeMoney(txRow.amount);
        const newBal = safeMoney(curBal + amt);

        await client2.query('UPDATE public.users SET balance=$1 WHERE uid=$2', [newBal, uid]);
        await client2.query(
          `UPDATE public.transactions
             SET status='FAILED',
                 message=$2,
                 balance_after=$3,
                 updated_at=now()
           WHERE id=$1`,
          [txId, providerMsg || 'Failed', newBal]
        );

        await client2.query('COMMIT');
        return res.status(400).json({
          success: false,
          msg: providerMsg || 'Failed',
          request_id,
          status: 'FAILED',
        });
      }

      // SUCCESS
      if (finalStatus === 'SUCCESS') {
        await client2.query(
          `UPDATE public.transactions
             SET status='SUCCESS',
                 message=$2,
                 updated_at=now()
           WHERE id=$1`,
          [txId, providerMsg || 'Success']
        );

        await client2.query('COMMIT');
        return res.json({
          success: true,
          msg: providerMsg || 'Success',
          request_id,
          status: 'SUCCESS',
        });
      }

      // PROCESSING
      await client2.query(
        `UPDATE public.transactions
           SET status='PROCESSING',
               message=$2,
               updated_at=now()
         WHERE id=$1`,
        [txId, providerMsg || 'Processing']
      );

      await client2.query('COMMIT');
      return res.json({
        success: true,
        msg: providerMsg || 'Processing',
        request_id,
        status: 'PROCESSING',
      });
    } catch (e) {
      try { await client2.query('ROLLBACK'); } catch {}
      console.error('A247 finalize error:', e.message);
      return res.status(500).json({ success: false, msg: 'Server error' });
    } finally {
      client2.release();
    }
  } catch (err) {
    console.error('A247 purchase error:', err.message);
    return res.status(500).json({ success: false, msg: err.message || 'Server error' });
  }
});

// ---------- WATCHDOG (AUTO TIMEOUT & REFUND) ----------
/*
 // ---------- WATCHDOG (AUTO TIMEOUT & REFUND) ----------
 // Every 60s: refund PROCESSING A247 orders older than TTL (and not recently updated)
 async function watchdogA247() {
   const client = await pool.connect();
   try {
     await client.query('BEGIN');

     const stuck = await client.query(
       `SELECT id, uid, amount
          FROM public.transactions
         WHERE provider=$1
           AND status='PROCESSING'
           AND now() - created_at > make_interval(secs => $2/1000)
           AND now() - updated_at > make_interval(secs => $3/1000)
         ORDER BY created_at ASC
         LIMIT 100
         FOR UPDATE SKIP LOCKED`,
       [A247_PROVIDER_CODE, A247_TIMEOUT_MS, A247_MIN_RETRY_GAP_MS]
     );

     for (const row of stuck.rows) {
       try {
         // Refund
         const ures = await client.query('SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE', [row.uid]);
         if (!ures.rows.length) {
           // Mark failed even if user missing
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
         console.warn('A247 watchdog refund error tx', row.id, e.message);
         // leave for next run
       }
     }

     await client.query('COMMIT');
   } catch (e) {
     try { await client.query('ROLLBACK'); } catch {}
     console.error('watchdogA247 error:', e.message);
   } finally {
     client.release();
   }
 }

 // Run watchdog every 60s
 setInterval(watchdogA247, 3600* 1000);
*/

module.exports = router;
