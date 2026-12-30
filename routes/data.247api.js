const catalogue=require('../server/plans/orders');

// routes/data.247api.js
// Multi-provider Data – session user flow

require('dotenv').config();
const express   = require('express');
const router    = express.Router();
const rateLimit = require('express-rate-limit');
const bcrypt    = require('bcrypt');
const crypto    = require('crypto');
const { types } = require('pg');
const { pool }  = require('../db');
const { getProvider, mapNetwork, isProviderConfigured } = require('../API/utils/provider_registry');

// ─── v5.0: Import referral transaction recorder ───────────────────────────────
// Called after every confirmed successful data purchase
// Updates referred user's transaction count toward the 10-transaction target
// If they hit 10 transactions + ₦1000 total spend → referral qualifies
// Referrer gets ₦120 credited automatically after 3 days
const recordReferralTransaction = (...args) => require('../server').recordReferralTransaction(...args);

types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));

// ─── CONFIG ───────────────────────────────────────────────────────────────────
const DATA_TIMEOUT_MS       = parseInt(process.env.A247_TIMEOUT_MS       || '', 10) || (25 * 1000);
const DATA_MIN_RETRY_GAP_MS = parseInt(process.env.A247_MIN_RETRY_GAP_MS || '', 10) || (60 * 1000);

// ─── MIDDLEWARE ───────────────────────────────────────────────────────────────
function ensureAuth(req, res, next) {
  if (!req.session?.user) {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

const limiter = rateLimit({
  windowMs: 60 * 1000, max: 30,
  standardHeaders: true, legacyHeaders: false,
});

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function makeRequestId(uid) {
  return `DATA-${uid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}
function safeMoney(n) {
  const x = Number(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
}
function normalizeDigits(s) { return String(s || '').replace(/\D+/g, ''); }
function toProviderPhone(raw) {
  const d = normalizeDigits(raw);
  if (d.startsWith('234') && d.length >= 13 && d.length <= 14) return d;
  if (d.length === 11 && d.startsWith('0')) return d;
  if (d.length === 10) return '0' + d;
  return d;
}

// ─── TIMEOUT HELPER ───────────────────────────────────────────────────────────
function isTimeoutError(e, msg) {
  if (!e && !msg) return false;
  return (
    e?.code === 'ETIMEDOUT'                                        ||
    e?.code === 'ABORT_ERR'                                        ||
    e?.name === 'AbortError'                                       ||
    e?.name === 'TimeoutError'                                     ||
    e?.isTimeout === true                                          ||
    String(msg  || '').toLowerCase().includes('longer than')       ||
    String(msg  || '').toLowerCase().includes('timed out')         ||
    String(msg  || '').toLowerCase().includes('timeout')           ||
    String(e?.message || '').toLowerCase().includes('longer than') ||
    String(e?.message || '').toLowerCase().includes('timed out')   ||
    String(e?.message || '').toLowerCase().includes('timeout')
  );
}

const classifyResponse=require('../lib/dataOutcome');
// ═══════════════════════════════════════════════════════
//  GET /api/247/plans?network_id=1
// ═══════════════════════════════════════════════════════
router.get('/plans', ensureAuth, limiter, async (req, res) => {
  try {
    const networkId = req.query.network_id ? Number(req.query.network_id) : null;
    const params    = [];
    const conds     = ['active = TRUE','user_price > 0'];

    if (Number.isFinite(networkId)) {
      params.push(networkId);
      conds.push(`network_id = $${params.length}`);
    }

    const { rows } = await pool.query(
      `SELECT id, network_id, name, user_price, network_name, data_type, validity, provider${catalogue.extra()}
         FROM ${catalogue.relation()} t
        WHERE ${conds.join(' AND ')}
        ORDER BY network_id ASC, ${catalogue.enabled()?"priority,":""} user_price ASC, name ASC`,
      params
    );

    res.json({
      success: true,
      available:await require('../lib/serviceGate').open(pool,'data'),
      data: rows.filter(catalogue.valid).filter(r=>isProviderConfigured(r.provider)).map(r => ({
        data_plan   : r.id,
        network_id  : r.network_id,
        name        : r.name,
        user_price  : r.user_price,
        network_name: r.network_name,
        data_type   : r.data_type,
        validity    : r.validity,
        provider    : r.provider
      }))
    });
  } catch (e) {
    console.error('Data plans error:', e.message);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═══════════════════════════════════════════════════════
//  POST /api/247/purchase
// ═══════════════════════════════════════════════════════
router.post('/purchase', ensureAuth, limiter, async (req, res) => {
  const uid = req.session.user.uid;

  try {
    const planId      = Number(req.body?.data_plan);
    const rawPhone    = String(req.body?.phone || '').trim();
    const pin         = req.body?.pin == null ? null : String(req.body.pin);
    const bypass      = Boolean(req.body?.bypass);
    const clientReqId = req.body?.requestId || req.body?.['request-id'] || null;

    // ── Validate inputs ───────────────────────────────────
    if (!Number.isSafeInteger(planId) || planId < 1) {
      return res.status(400).json({
        success: false,
        msg    : 'Invalid data_plan. Use the id from GET /api/247/plans'
      });
    }
    if (!rawPhone) {
      return res.status(400).json({ success: false, msg: 'Phone is required' });
    }

    const phone = toProviderPhone(rawPhone);
    if (!/^(?:234|0)[789][01]\d{8}$/.test(phone)) {
      return res.status(422).json({ success: false, msg: 'Invalid phone format' });
    }

    if(clientReqId!=null && (typeof clientReqId!=='string'||!/^[a-zA-Z0-9_-]{1,50}$/.test(clientReqId)))return res.status(400).json({success:false,msg:'Invalid reference'});
    const request_id = clientReqId || makeRequestId(uid);

    // ══════════════════════════════════════════════════════
    //  PHASE 1: Validate + PIN + Debit + Create TX
    // ══════════════════════════════════════════════════════
    const client = await pool.connect();
    let txId             = null;
    let amount           = 0;
    let productName      = '';
    let providerName     = '';
    let providerPlanCode = '';
    let netId = 0, managed;

    try {
      await client.query('BEGIN');

      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[request_id]);
      // Lock user row
      const ures = await client.query(
        'SELECT uid, balance, pin, is_locked FROM public.users WHERE uid=$1 FOR UPDATE',
        [uid]
      );
      if (!ures.rows.length) throw new Error('User not found');
      const user = ures.rows[0];
      if (user.is_locked) throw new Error('Account is locked');

      // PIN check
      if(!user.pin)throw Error('Transaction PIN required');
      if (user.pin) {
        if (!pin) throw new Error('Transaction PIN required');
        const ok = await bcrypt.compare(String(pin), user.pin);
        if (!ok)  throw new Error('Invalid PIN');
      }

      // Duplicate request_id check
      const dupCheck = await client.query(
        'SELECT id, status FROM public.transactions WHERE request_id=$1 LIMIT 1',
        [request_id]
      );
      if (dupCheck.rows.length > 0) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(409).json({
          success   : false,
          msg       : 'Duplicate request ID. Check your existing order status.',
          request_id,
          status    : 'DUPLICATE'
        });
      }

      // Look up plan
      const plan=await catalogue.lookup(client,planId,true);
      if(!plan||req.legacyPlan&&(plan.provider!=='VTU 2'||String(plan.data_plan)!==String(req.legacyPlan)))throw Error('Plan not found or inactive');
      providerName     = plan.provider;
      providerPlanCode = plan.data_plan;
      netId            = plan.network_id;
      amount           = safeMoney(plan.user_price);
      productName      = plan.name;

      if(!isProviderConfigured(providerName)||amount<=0||!providerPlanCode||
        (req.body.network!=null&&Number(req.body.network)!==Number(netId))||
        (req.body.quoted_price!=null&&req.body.quoted_price!==amount))throw Error('Plan not found or inactive. Refresh plans.');
      // Validate provider is registered
      const provider = getProvider(providerName);
      if (!provider) {
        throw new Error(`Provider "${providerName}" not registered. Contact admin.`);
      }

      // Balance check
      const balance_before = safeMoney(user.balance);
      if (balance_before < amount) throw new Error('Insufficient balance');
      const balance_after = safeMoney(balance_before - amount);

      // Insert TX as PROCESSING
      const ins = await client.query(
        `INSERT INTO public.transactions
           (request_id, transaction_ref, uid, type, status,
            amount, amount_charged, fee, balance_before, balance_after,
            phone, product, service_id, customer_id,
            message, provider, created_at, updated_at)
         VALUES
           ($1,$1,$2,'data','PROCESSING',
            $3,$3,0,$4,$5,
            $6,$7,$8,$9,
            'Initialized',$10,now(),now())
         RETURNING id`,
        [
          request_id, uid, amount,
          balance_before, balance_after,
          phone, productName,
          String(providerPlanCode), phone,
          providerName
        ]
      );
      txId = ins.rows[0].id;
      if(plan.managed)managed=await catalogue.reserve(client,{id:planId,uid,request:request_id,channel:'web',reference:catalogue.ref(),amount:Math.round(amount*100),provider:providerName,code:providerPlanCode,network:netId,phone,bypass});

      // Debit wallet
      await client.query(
        'UPDATE public.users SET balance=$1 WHERE uid=$2',
        [balance_after, uid]
      );

      await client.query('COMMIT');

    } catch (e) {
      try { await client.query('ROLLBACK'); } catch {}
      client.release();

      const knownErrors = [
        'User not found', 'Account is locked',
        'Transaction PIN required', 'Invalid PIN',
        'Plan not found or inactive', 'Insufficient balance'
      ];
      const isKnown = knownErrors.some(k => e.message.includes(k))
        || e.message.startsWith('Provider');

      return res.status(isKnown ? 400 : 500).json({
        success: false,
        msg    : isKnown ? e.message : 'Server error'
      });
    }

    client.release();

    // ══════════════════════════════════════════════════════
    //  PHASE 2: Call Provider with Timeout Protection
    // ══════════════════════════════════════════════════════
    if(managed){const result=await catalogue.send(managed);const ok=await catalogue.finish(pool,{uid,request:request_id,channel:'web',amount:Math.round(amount*100),snapshot:managed},result);
      if(ok&&result.state==='delivered')return res.json({success:true,status:'SUCCESS',request_id,msg:'Data purchase successful'});
      if(ok&&result.state==='refunded')return res.status(400).json({success:false,status:'REFUNDED',request_id,msg:'Verified refund credited.'});
      return res.status(202).json({success:false,status:'PROCESSING',request_id,msg:'Order is being verified. Do not resend.'});}
    let providerJson = null;
    let httpStatus   = 0;
    let providerMsg  = 'OK';
    let finalStatus  = 'PROCESSING';

    try {
      const provider = getProvider(providerName);

      if (!provider) {
        throw new Error(`Provider "${providerName}" not in registry`);
      }
      if (!isProviderConfigured(providerName)) {
        throw new Error(`Provider "${providerName}" API key not configured`);
      }

      const providerNetworkId = mapNetwork(providerName, netId);

      // Race provider call against timeout
      let timer;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err        = new Error(
            `Provider took longer than ${Math.round(DATA_TIMEOUT_MS / 1000)}s to respond. ` +
            `Order will be verified manually.`
          );
          err.isTimeout    = true;
          err.isUpstream   = true;
          err.shouldRefund = false;
          err.code         = 'ETIMEDOUT';
          reject(err);
        }, DATA_TIMEOUT_MS);
      });

      try {
        providerJson = await Promise.race([
          provider.buyData({
            network   : providerNetworkId,
            phone     : phone,
            data_plan : providerPlanCode,
            request_id: request_id,
            bypass    : bypass
          }),
          timeoutPromise
        ]);
      } finally {
        clearTimeout(timer);
      }

      httpStatus  = 200;
      providerMsg =
        providerJson?.message ||
        providerJson?.msg     ||
        providerJson?.status  ||
        'OK';
      finalStatus = classifyResponse(providerJson, httpStatus);

    } catch (e) {
      httpStatus  = Number(e?.status || e?.statusCode || 0);
      providerMsg = e?.message || 'Provider error';

      // Timeout — NEVER fail or refund on timeout
      if (isTimeoutError(e, providerMsg)) {
        console.warn(
          `[Data 247] TIMEOUT | request_id=${request_id} | ` +
          `provider=${providerName} | txId=${txId}`
        );
        finalStatus = 'PROCESSING';
        providerMsg =
          `Provider took longer than ${Math.round(DATA_TIMEOUT_MS / 1000)}s to respond. ` +
          `Order will be verified manually.`;
      } else {
        // Normal error — 4xx = FAILED, everything else = PROCESSING
        finalStatus = [400,401,403,422].includes(httpStatus) ? 'FAILED' : 'PROCESSING';
        console.error(
          `[Data 247] Provider error | request_id=${request_id} | ` +
          `provider=${providerName} | http=${httpStatus} | msg="${providerMsg}"`
        );
      }
    }

    // ══════════════════════════════════════════════════════
    //  PHASE 3: Finalize Transaction
    // ══════════════════════════════════════════════════════
    const client2 = await pool.connect();
    try {
      await client2.query('BEGIN');

      const txRowRes = await client2.query(
        'SELECT id, uid, amount, status FROM public.transactions WHERE id=$1 FOR UPDATE',
        [txId]
      );
      const txRow = txRowRes.rows[0];
      if (!txRow) {
        await client2.query('ROLLBACK');
        return res.status(500).json({ success: false, msg: 'Transaction missing' });
      }

      if(txRow.status!=='PROCESSING'){await client2.query('ROLLBACK');return res.status(409).json({success:false,msg:'Already settled. Check history.',request_id});}
      // ── FAILED → refund user ──────────────────────────
      if (finalStatus === 'FAILED') {
        const ures   = await client2.query(
          'SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE', [uid]
        );
        if(ures.rowCount!==1)throw Error('Missing wallet');
        const curBal = safeMoney(ures.rows[0].balance);
        const newBal = safeMoney(curBal + safeMoney(txRow.amount));

        await client2.query(
          'UPDATE public.users SET balance=$1 WHERE uid=$2',
          [newBal, uid]
        );
        await client2.query(
          `UPDATE public.transactions
              SET status='FAILED', message=$2, balance_after=$3, updated_at=now()
            WHERE id=$1`,
          [txId, providerMsg || 'Failed', newBal]
        );

        await client2.query('COMMIT');
        return res.status(400).json({
          success   : false,
          msg       : 'Purchase failed. Your wallet has been refunded.',
          request_id,
          status    : 'FAILED'
        });
      }

      // ── SUCCESS → mark complete + record referral ─────
      if (finalStatus === 'SUCCESS') {
        await client2.query(
          `UPDATE public.transactions
              SET status='SUCCESS', message=$2, updated_at=now()
            WHERE id=$1`,
          [txId, providerMsg || 'Success']
        );

        await client2.query('COMMIT');

        // ── v5.0 NEW: Record referral transaction ─────────
        // Runs AFTER commit so the purchase is already safe
        // even if referral recording fails for any reason
        // amount = the plan price (what was deducted from wallet)
        try {
          await recordReferralTransaction(uid, amount,request_id);
        } catch (refErr) {
          console.error(
            '[Referral] Data purchase recordReferralTransaction error (non-fatal):',
            refErr.message
          );
        }

        return res.json({
          success   : true,
          msg       : 'Data purchase successful',
          request_id,
          status    : 'SUCCESS'
        });
      }

      // ── PROCESSING → keep pending, no refund ──────────
      await client2.query(
        `UPDATE public.transactions
            SET status='PROCESSING', message=$2, updated_at=now()
          WHERE id=$1`,
        [txId, providerMsg || 'Processing']
      );

      await client2.query('COMMIT');
      return res.status(202).json({
        success   : false,
        msg       : 'Your order is being processed. Check status shortly.',
        request_id,
        status    : 'PROCESSING'
      });

    } catch (e) {
      try { await client2.query('ROLLBACK'); } catch {}
      console.error('[Data 247] Finalize error:', e.message);

      // Even if finalize crashes — do NOT change to FAILED
      // Transaction stays PROCESSING for admin to verify
      return res.status(500).json({
        success   : false,
        msg       : 'Order is being verified. Please check status shortly.',
        request_id,
        status    : 'PROCESSING'
      });

    } finally {
      client2.release();
    }

  } catch (err) {
    console.error('[Data 247] Unhandled error:', err.message);
    return res.status(500).json({
      success: false,
      msg    : 'Check transaction history before trying again.'
    });
  }
});

// ═══════════════════════════════════════════════════════
//  WATCHDOG — checks PROCESSING orders every 60 seconds
// ═══════════════════════════════════════════════════════
async function runDataWatchdog() {
  const client = await pool.connect();
  try {
    // Find PROCESSING transactions older than retry gap
    const { rows } = await client.query(`
      SELECT id, uid, request_id, amount, provider, phone, service_id
        FROM public.transactions
       WHERE type       = 'data' ${catalogue.enabled()?`and not exists(select 1 from cafe_ops.dp_orders d where d.channel='web' and d.request=transactions.request_id::text and d.uid=transactions.uid::text)`:''}
         AND status     = 'PROCESSING'
         AND created_at < now() - (($1) * interval '1 millisecond')
         AND updated_at < now() - (($1) * interval '1 millisecond')
       LIMIT 10
       FOR UPDATE SKIP LOCKED
    `, [DATA_MIN_RETRY_GAP_MS]);

    for (const tx of rows) {
      try {
        const provider = getProvider(tx.provider);

        // Skip if provider has no status check method
        if (!provider || typeof provider.queryOrder !== 'function') {
          console.log(
            `[Watchdog] Skipping tx=${tx.id} — ` +
            `provider "${tx.provider}" has no queryOrder()`
          );
          // Touch updated_at so we don't keep hitting it
          await client.query(
            'UPDATE public.transactions SET updated_at=now() WHERE id=$1',
            [tx.id]
          );
          continue;
        }

        // Query order status from provider
        let result;
        try {
          result = await Promise.race([
            provider.queryOrder(tx.request_id),
            new Promise((_, reject) =>
              setTimeout(
                () => reject(new Error('Watchdog query timeout')),
                15_000
              )
            )
          ]);
        } catch (queryErr) {
          console.warn(
            `[Watchdog] Query failed for tx=${tx.id}: ${queryErr.message}`
          );
          await client.query(
            'UPDATE public.transactions SET updated_at=now() WHERE id=$1',
            [tx.id]
          );
          continue;
        }

        const outcome = classifyResponse(result, 200);
        console.log(
          `[Watchdog] tx=${tx.id} | request_id=${tx.request_id} | outcome=${outcome}`
        );

        // ── Watchdog SUCCESS → mark complete + record referral ──
        if (outcome === 'SUCCESS') {
          const updated=await client.query(`
            UPDATE public.transactions
               SET status='SUCCESS',
                   message='Verified successfully by watchdog',
                   updated_at=now()
             WHERE id=$1 AND status='PROCESSING'
          `, [tx.id]);
          if(!updated.rowCount)continue;

          // ── v5.0 NEW: Record referral transaction ──────────────
          // Covers data purchases that were PROCESSING at first
          // and only confirmed as SUCCESS by the watchdog later
          try {
            await recordReferralTransaction(tx.uid, tx.amount,tx.request_id);
          } catch (refErr) {
            console.error(
              '[Referral] Watchdog recordReferralTransaction error (non-fatal):',
              refErr.message
            );
          }

        // ── Watchdog FAILED → refund user ──────────────────────
        } else if (outcome === 'FAILED') {
          await client.query('BEGIN');
          const claimed=await client.query("SELECT id FROM transactions WHERE id=$1 AND status='PROCESSING' FOR UPDATE",[tx.id]);
          if(!claimed.rowCount){await client.query('ROLLBACK');continue;}
          const ures = await client.query(
            'SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE',
            [tx.uid]
          );
          const newBal = safeMoney(
            safeMoney(ures.rows[0]?.balance || 0) + safeMoney(tx.amount)
          );

          await client.query(
            'UPDATE public.users SET balance=$1 WHERE uid=$2',
            [newBal, tx.uid]
          );
          await client.query(`
            UPDATE public.transactions
               SET status='FAILED',
                   message='Failed — verified by watchdog. Refunded.',
                   balance_after=$2,
                   updated_at=now()
             WHERE id=$1
          `, [tx.id, newBal]);

          await client.query('COMMIT');

        } else {
          // Still PROCESSING — just touch updated_at
          await client.query(
            'UPDATE public.transactions SET updated_at=now() WHERE id=$1',
            [tx.id]
          );
        }

      } catch (txErr) {
        console.error(`[Watchdog] Error on tx=${tx.id}:`, txErr.message);
        try { await client.query('ROLLBACK'); } catch {}
      }
    }

  } catch (err) {
    console.error('[Watchdog] Fatal error:', err.message);
  } finally {
    client.release();
  }
}

// Start watchdog
if(require('../lib/jobs'))setInterval(runDataWatchdog, DATA_MIN_RETRY_GAP_MS).unref();
if(require('../lib/jobs'))console.log(
  `[Data 247] Watchdog started — checking every ${DATA_MIN_RETRY_GAP_MS / 1000}s`
);

module.exports = router;
