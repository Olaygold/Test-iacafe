
// routes/data.247api.js
// Multi-provider Data – session user flow

require('dotenv').config();
const centre = require('../server/settlement/store');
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
const { recordReferralTransaction } = require('../server');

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

function classifyResponse(json, httpStatus) {
  const s       = (json?.status      || json?.data?.status   || '').toString().trim().toLowerCase();
  const msg     = (json?.message     || json?.msg            || json?.data?.message || '').toString().trim().toLowerCase();
  const codeNum = Number(json?.code);

  if([102,202,408,409,429].includes(codeNum)||[202,408,409,429].includes(httpStatus)||/server error|timed? out|pending|processing|timeout|try again|not found|duplicate|already|laplace/i.test([s,msg,json?.Status,json?.api_response,json?.response,json?.data?.status].join(' ')))return 'PROCESSING';
  if (httpStatus >= 400 && httpStatus < 500) return 'FAILED';
  if (httpStatus >= 500 && httpStatus < 600) return 'PROCESSING';

  if (Number.isFinite(codeNum)) {
    if (codeNum >= 200 && codeNum < 300)    return 'SUCCESS';
    if (codeNum === 102 || codeNum === 202) return 'PROCESSING';
    if (codeNum >= 400 && codeNum < 500)    return 'FAILED';
    if (codeNum >= 500)                     return 'PROCESSING';
  }

  if (/\b(success(ful)?|completed|approved|delivered|done|ok)\b/.test(s))                       return 'SUCCESS';
  if (/\b(success(ful)?|completed|approved|delivered|done)\b/.test(msg))                         return 'SUCCESS';
  if (/\b(pending|processing|queued|in[-_\s]?progress|initiated|await|verif)\b/.test(s))        return 'PROCESSING';
  if (/(pending|process(ing)?|queue|in[-_\s]?progress|await|verif)/.test(msg))                  return 'PROCESSING';
  if (/\b(fail(ed|ure)?|error|declined|rejected|cancel(led)?|invalid)\b/.test(s))               return 'FAILED';
  if (/(fail|error|declin|reject|invalid|not\s*found|insufficient|expired|mismatch)/.test(msg)) return 'FAILED';
  if (httpStatus >= 200 && httpStatus < 300) return 'PROCESSING';

  return 'PROCESSING';
}

// ═══════════════════════════════════════════════════════
//  GET /api/data/plans?network_id=1
// ═══════════════════════════════════════════════════════
router.get('/plans', ensureAuth, limiter, async (req, res) => {
  try {
    const networkId = req.query.network_id ? Number(req.query.network_id) : null;
    const params    = [];
    const conds     = ['active = TRUE'];

    if (Number.isFinite(networkId)) {
      params.push(networkId);
      conds.push(`network_id = $${params.length}`);
    }

    const { rows } = await pool.query(
      `SELECT id, network_id, name, user_price, network_name, data_type, validity, provider
         FROM api247_data_plans
        WHERE ${conds.join(' AND ')}
        ORDER BY network_id ASC, user_price ASC, name ASC`,
      params
    );

    res.json({
      success: true,
      data: rows.map(r => ({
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
//  POST /api/data/purchase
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
    if (!Number.isFinite(planId) || planId < 1) {
      return res.status(400).json({
        success: false,
        msg    : 'Invalid data_plan. Use the id from GET /api/data/plans'
      });
    }
    if (!rawPhone) {
      return res.status(400).json({ success: false, msg: 'Phone is required' });
    }

    const phone = toProviderPhone(rawPhone);
    if (phone.length < 11 || phone.length > 14) {
      return res.status(422).json({ success: false, msg: 'Invalid phone format' });
    }

    const request_id = clientReqId || makeRequestId(uid);

    // ══════════════════════════════════════════════════════
    //  PHASE 1: Validate + PIN + Debit + Create TX
    // ══════════════════════════════════════════════════════
    const client = await pool.connect();
    let txId=null, settlementKey=null;
    let amount           = 0;
    let productName      = '';
    let providerName     = '';
    let providerPlanCode = '';
    let netId            = 0;

    try {
      await client.query('BEGIN');

      // Lock user row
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
          status    : dupCheck.rows[0].status
        });
      }

      // Look up plan
      const planRes = await client.query(
        `SELECT id, name, user_price, network_id, data_plan, provider, to_jsonb(api247_data_plans)->>'volume' volume,to_jsonb(api247_data_plans)->>'provider_price' provider_price
           FROM api247_data_plans
          WHERE id=$1 AND active=TRUE
          LIMIT 1`,
        [planId]
      );
      if (!planRes.rows.length) throw new Error('Plan not found or inactive');

      const plan       = planRes.rows[0];
      providerName     = plan.provider;
      if(centre.owns(providerName)&&!centre.eligiblePlan(plan)){
        await client.query('ROLLBACK');client.release();return res.status(409).json({success:false,msg:'Plan awaiting provider verification. No debit made.'});
      }
      providerPlanCode = plan.data_plan;
      netId            = plan.network_id;
      amount           = safeMoney(plan.user_price);
      productName      = plan.name;

      // Validate provider is registered
      const provider = getProvider(providerName);
      if (!provider) {
        throw new Error(`Provider "${providerName}" not registered. Contact admin.`);
      }

      // Balance check
      const balance_before = safeMoney(user.balance);
      if (balance_before < amount) throw new Error('Insufficient balance');
      const balance_after = safeMoney(balance_before - amount);

      // Host-approved giveaway only: claim the request in the same transaction as the debit.
      if (res.locals.authorizeGiftV2 && !(await res.locals.authorizeGiftV2(client, amount, plan))) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(409).json({ success: false, message: 'Request or price changed. Refresh the giveaway.' });
      }

      // Insert TX as PROCESSING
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
          request_id, uid, amount,
          balance_before, balance_after,
          phone, productName,
          String(providerPlanCode), phone,
          providerName
        ]
      );
      txId = ins.rows[0].id;

      // Debit wallet
      await client.query(
        'UPDATE public.users SET balance=$1 WHERE uid=$2',
        [balance_after, uid]
      );

      if(centre.owns(providerName)) {
        if(!isProviderConfigured(providerName))throw Error('Provider unavailable');
        settlementKey=(await centre.bind(client,{source:'web',plan,id:txId,uid,client:request_id,ref:request_id,amount,phone,before:balance_before,after:balance_after})).origin_id;
      }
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
    let {providerJson,httpStatus,providerMsg,finalStatus} = await purchaseDataPhase({providerName,netId,phone,providerPlanCode,request_id,bypass,txId});

    // ══════════════════════════════════════════════════════
    //  The pilot never writes a final result from a purchase response.
    if(centre.owns(providerName)) {
      await centre.sent(pool,'web',settlementKey,centre.hint(providerJson)).catch(()=>console.error('[Settlement] pending dispatch journal'));
      return res.json({success:true,msg:'Delivery is being verified.',request_id,status:'PROCESSING'});
    }
    if(centre.active()&&finalStatus==='FAILED')finalStatus='PROCESSING';
    //  PHASE 3: Finalize Transaction
    // ══════════════════════════════════════════════════════
    const client2 = await pool.connect();
    try {
      await client2.query('BEGIN');

      const txRowRes = await client2.query(
        `SELECT id, uid, amount,status FROM public.transactions WHERE id=$1 AND uid=$2 AND request_id=$3 AND type='data' FOR UPDATE`,
        [txId,uid,request_id]
      );
      const txRow = txRowRes.rows[0];
      if(txRow&&txRow.status!=='PROCESSING'){await client2.query('ROLLBACK');return res.status(409).json({success:false,msg:'Order state changed. Check history.',request_id})}
      if (!txRow) {
        await client2.query('ROLLBACK');
        return res.status(500).json({ success: false, msg: 'Transaction missing' });
      }

      // ── FAILED → refund user ──────────────────────────
      if (finalStatus === 'FAILED') {
        const ures   = await client2.query(
          'SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE', [uid]
        );
        const curBal = safeMoney(ures.rows[0]?.balance || 0);
        const newBal = safeMoney(curBal + safeMoney(txRow.amount));

        await client2.query(
          'UPDATE public.users SET balance=$1 WHERE uid=$2',
          [newBal, uid]
        );
        await client2.query(
          `UPDATE public.transactions
              SET status='FAILED', message=$2, balance_after=$3, updated_at=now()
            WHERE id=$1 AND uid=$4 AND request_id=$5 AND type='data'`,
          [txId, providerMsg || 'Failed', newBal,uid,request_id]
        );

        await client2.query('COMMIT');
        return res.status(400).json({
          success   : false,
          msg       : providerMsg || 'Transaction failed',
          request_id,
          status    : 'FAILED'
        });
      }

      // ── SUCCESS → mark complete + record referral ─────
      if (finalStatus === 'SUCCESS') {
        await client2.query(
          `UPDATE public.transactions
              SET status='SUCCESS', message=$2, updated_at=now()
            WHERE id=$1 AND uid=$3 AND request_id=$4 AND type='data'`,
          [txId, providerMsg || 'Success',uid,request_id]
        );

        await client2.query('COMMIT');

        // ── v5.0 NEW: Record referral transaction ─────────
        // Runs AFTER commit so the purchase is already safe
        // even if referral recording fails for any reason
        // amount = the plan price (what was deducted from wallet)
        try {
          await recordReferralTransaction(uid, amount);
        } catch (refErr) {
          console.error(
            '[Referral] Data purchase recordReferralTransaction error (non-fatal):',
            refErr.message
          );
        }

        return res.json({
          success   : true,
          msg       : providerMsg || 'Data purchase successful',
          request_id,
          status    : 'SUCCESS'
        });
      }

      // ── PROCESSING → keep pending, no refund ──────────
      await client2.query(
        `UPDATE public.transactions
            SET status='PROCESSING', message=$2, updated_at=now()
          WHERE id=$1 AND uid=$3 AND request_id=$4 AND type='data'`,
        [txId, centre.active()?'Awaiting verification':providerMsg || 'Processing',uid,request_id]
      );

      await client2.query('COMMIT');
      return res.json({
        success   : true,
        msg       : centre.active()?'Awaiting verification':providerMsg || 'Your order is being processed. Check status shortly.',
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
      msg    : err.message || 'Server error'
    });
  }
});

// ═══════════════════════════════════════════════════════
//  Verification is handled by server/settlement/worker.

// Share the exact provider call, mapping, timeout and classifier. No wallet work here.
async function purchaseDataPhase({providerName,netId,phone,providerPlanCode,request_id,bypass,txId,funded=false}){
    let timedOut=false;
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
      phone = toProviderPhone(phone);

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
        timedOut=true;
        if(!funded)console.warn(
          `[Data 247] TIMEOUT | request_id=${request_id} | ` +
          `provider=${providerName} | txId=${txId}`
        );
        finalStatus = 'PROCESSING';
        providerMsg =
          `Provider took longer than ${Math.round(DATA_TIMEOUT_MS / 1000)}s to respond. ` +
          `Order will be verified manually.`;
      } else {
        // Normal error — 4xx = FAILED, everything else = PROCESSING
        finalStatus = (httpStatus >= 400 && httpStatus < 500) ? 'FAILED' : 'PROCESSING';
        if(!funded)console.error(
          `[Data 247] Provider error | request_id=${request_id} | ` +
          `provider=${providerName} | http=${httpStatus} | msg="${providerMsg}"`
        );
      }
    }

  return {providerJson,httpStatus,providerMsg,finalStatus,timedOut};
}
router.purchaseDataPhase = purchaseDataPhase;
router.giftGuardV2 = true;
module.exports = router;
