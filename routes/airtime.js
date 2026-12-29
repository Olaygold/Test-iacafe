
'use strict';
const express  = require('express');
const router   = express.Router();
const fetch    = require('node-fetch');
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

const NETWORKS  = ['mtn', 'airtel', 'glo', '9mobile'];
const PHONE_RX  = /^\+?(\d){11,16}$/;

const PROVIDERS = {
  VTU2    : 'VTU 2',
  AMAKSUB : 'VTU 3'
};

const NETWORK_IDS_247 = {
  'mtn': 1, 'airtel': 4, 'glo': 2, '9mobile': 3
};

const NETWORK_IDS_AMAKSUB = {
  'mtn': '1', 'airtel': '2', 'glo': '3', '9mobile': '4'
};

// ─── Errors that mean provider DEFINITELY did not send airtime ────────────────
const SAFE_FALLBACK_HTTP_CODES = new Set([400, 401, 403, 404, 422, 429]);

// ─── Helpers ──────────────────────────────────────────────────────────────────
function selectProvider(amount) {
  switch (DEFAULT_PROVIDER) {
    case 'amaksub': return PROVIDERS.AMAKSUB;
    case 'vtu2':    return PROVIDERS.VTU2;
    case 'split':
    default:        return PROVIDERS.VTU2;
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

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ─── Status mappers ───────────────────────────────────────────────────────────
function mapVtu2Status(status) {
  const s = (status || '').toLowerCase();
  if (s === 'success')                        return 'success';
  if (s === 'pending' || s === 'processing')  return 'pending';
  return ['failed','refunded'].includes(s) ? 'failed' : 'pending';
}

function mapAmaksubStatus(resp) {
  const status = (resp?.status || '').toLowerCase();
  if (status === 'success')                            return 'success';
  if (status === 'pending' || status === 'processing') return 'pending';
  if (status === 'refunded')                           return 'refunded';
  if (status === 'failed' || status === 'error')       return 'failed';

  return 'pending';
}

async function callVtu2Api(request_id, phone, service_id, amount) {
  const networkId = NETWORK_IDS_247[service_id];
  const response  = await fetch('https://247api.com.ng/api/airtime', {
    method : 'POST', timeout: 25000,
    headers: {
      'Authorization': `Bearer ${process.env.A247_API_KEY}`,
      'Content-Type' : 'application/json'
    },
    body: JSON.stringify({
      network     : networkId,
      phone,
      amount      : String(amount),
      plan_type   : 'VTU',
      'request-id': request_id,
      bypass      : false
    })
  });

  const data      = await response.json().catch(() => ({}));
  if(!response.ok) throw Error('Unconfirmed provider response');
  const isSuccess = data?.status === 'success';

  return {
    provider : PROVIDERS.VTU2,
    raw      : data,
    code     : isSuccess ? 'success' : 'error',
    message  : data?.message || data?.response || 'VTU 2 error',
    status   : mapVtu2Status(data?.status || ''),
    order_id : data?.['request-id'] || null,
    data     : {
      order_id    : data?.['request-id'] || null,
      status      : data?.status || 'failed',
      product_name: `${data?.network || service_id.toUpperCase()} VTU Airtime`,
      service_name: data?.network || service_id.toUpperCase(),
      network     : data?.network || service_id.toUpperCase(),
      airtime_type: data?.airtime_type || 'VTU',
      old_wallet  : data?.old_wallet,
      new_wallet  : data?.new_wallet
    }
  };
}

async function callAmaksubApi(request_id, phone, service_id, amount) {
  if(require('../lib/twofast').key()){
    try{const result=await require('../API/utils/provider_amaksub').airtime({networkId:Number(NETWORK_IDS_AMAKSUB[service_id]),amount,phoneNumber:phone,reference:request_id,type:process.env.AMAKSUB_AIRTIME_TYPE||'Share & Sell'});
    const success=result?.status==='success'&&result.reference===request_id;
    return {provider:PROVIDERS.AMAKSUB,raw:{status:success?'success':'pending'},status:success?'success':'pending',message:success?'Delivered':'Checking delivery',order_id:request_id,data:{}}}catch{return {provider:PROVIDERS.AMAKSUB,status:'pending',message:'Checking delivery',order_id:request_id,data:{}}}
  }
  const AMAKSUB_BASE        = (process.env.AMAKSUB_BASE || '').replace(/\/+$/, '');
  const AMAKSUB_CONTRACT_ID = (process.env.AMAKSUB_CONTRACT_ID || '').trim();
  if (!AMAKSUB_CONTRACT_ID) throw new Error('AMAKSUB_CONTRACT_ID not set');

  const networkId = NETWORK_IDS_AMAKSUB[service_id];

  const response = await fetch(`${AMAKSUB_BASE}/functions/v1/vend-airtime`, {
    method : 'POST',
    headers: {
      'x-contract-id': AMAKSUB_CONTRACT_ID,
      'Content-Type' : 'application/json',
      'Accept'       : 'application/json',
      'User-Agent'   : 'devapi/amaksub/1.0'
    },
    body   : JSON.stringify({
      networkId  : String(networkId),
      amount     : String(amount),
      phoneNumber: String(phone),
      reference  : String(request_id)
    }),
    timeout: 25000
  });

  const text = await response.text().catch(() => '');
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }

  if (!response.ok) {
    const err      = new Error(data?.message || `HTTP ${response.status}`);
    err.httpStatus = response.status;
    err.body       = data;
    err.isSafe     = SAFE_FALLBACK_HTTP_CODES.has(response.status);
    throw err;
  }

  const mappedStatus = mapAmaksubStatus(data);

  return {
    provider : PROVIDERS.AMAKSUB,
    raw      : data,
    code     : mappedStatus === 'success' ? 'success' : 'error',
    message  : data?.message || 'Amaksub response',
    status   : mappedStatus,
    order_id : request_id,
    data     : {
      order_id    : request_id,
      status      : mappedStatus,
      product_name: `${service_id.toUpperCase()} VTU Airtime`,
      service_name: service_id.toUpperCase(),
      network     : service_id.toUpperCase(),
      airtime_type: 'VTU'
    }
  };
}

// ─── Log provider attempt ─────────────────────────────────────────────────────
async function logProviderAttempt(request_id, provider, status, message, raw) {
  try {
    await pool.query(
      `INSERT INTO airtime_provider_attempts
         (request_id, provider, status, message, raw, attempted_at)
       VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT DO NOTHING`,
      [request_id, provider, status, message, JSON.stringify(raw || {})]
    );
  } catch (e) {
    console.warn('[logProviderAttempt] Could not log:', e.message);
  }
}

// ─── Check if transaction already succeeded via webhook ───────────────────────
async function alreadySucceeded(request_id) {
  try {
    const { rows } = await pool.query(
      'SELECT status FROM transactions WHERE request_id=$1 LIMIT 1',
      [request_id]
    );
    return rows[0]?.status === 'success';
  } catch (e) {
    return false;
  }
}

// ─── Fallback chain ───────────────────────────────────────────────────────────
async function callWithFallback(request_id, phone, service_id, amount) {
  const chain = [
    {
      name   : PROVIDERS.AMAKSUB,
      call   : () => callAmaksubApi(request_id, phone, service_id, amount),
      credKey: 'AMAKSUB_CONTRACT_ID'
    },
    {
      name   : PROVIDERS.VTU2,
      call   : () => callVtu2Api(request_id, phone, service_id, amount),
      credKey: 'A247_API_KEY'
    },
  ];

  const errors         = [];
  const triedProviders = [];

  for (let i = 0; i < chain.length; i++) {
    const { name, call, credKey } = chain[i];

    if (name===PROVIDERS.AMAKSUB ? !(require('../lib/twofast').key()||require('../lib/twofast').legacy()) : !String(process.env[credKey]||'').trim()) {
      console.warn(`[Fallback] Skipping ${name} — credentials not configured`);
      errors.push({ provider: name, reason: 'credentials not configured', safe: true });
      continue;
    }

    triedProviders.push(name);
    console.log(`[Fallback] Trying ${i + 1}/${chain.length}: ${name}`);

    if (i > 0 && await alreadySucceeded(request_id)) {
      console.log(`[Fallback] ✅ Transaction already succeeded via webhook — stopping chain`);
      return {
        result: {
          status  : 'success',
          provider: name,
          message : 'Resolved via webhook',
          order_id: request_id,
          data    : {}
        },
        triedProviders,
        errors,
        stoppedReason: 'webhook_resolved'
      };
    }

    try {
      const result = await call();

      await logProviderAttempt(request_id, name, result.status, result.message, result.raw);

      if (result.status === 'success') {
        console.log(`[Fallback] ✅ Success: ${name}`);
        return { result, triedProviders, errors, stoppedReason: 'success' };
      }

      if (result.status === 'pending') {
        console.log(`[Fallback] ⏳ Pending: ${name} — stopping, waiting for webhook`);
        return { result, triedProviders, errors, stoppedReason: 'pending' };
      }

      console.warn(`[Fallback] ❌ Clear fail: ${name} `);
      errors.push({ provider: name, reason: result.message, safe: true });

    } catch (e) {
      await logProviderAttempt(request_id, name, 'error', e.message, e.body || null);

      if (e.isSafe === true || SAFE_FALLBACK_HTTP_CODES.has(e.httpStatus)) {
        console.warn(`[Fallback] ❌ Safe error ${name} (HTTP ${e.httpStatus}) — trying next`);
        errors.push({ provider: name, reason: e.message, httpStatus: e.httpStatus, safe: true });
        continue;
      }

      console.error(`[Fallback] ⚠️  AMBIGUOUS error: ${name} — STOPPING chain`);
      errors.push({
        provider  : name,
        reason    : e.message,
        httpStatus: e.httpStatus,
        safe      : false,
        ambiguous : true
      });

      return {
        result: {
          status   : 'pending',
          provider : name,
          message  : `${name} returned ambiguous response — awaiting confirmation`,
          order_id : request_id,
          data     : {},
          ambiguous: true
        },
        triedProviders,
        errors,
        stoppedReason: 'ambiguous'
      };
    }
  }

  return { result: null, triedProviders, errors, stoppedReason: 'all_failed' };
}

// ─── Config endpoint ──────────────────────────────────────────────────────────
const rates = require('../lib/rates');
const priceKey = DEFAULT_PROVIDER==='amaksub'?'airtime.web.amaksub':'airtime.web.247';
function pending(res,request_id){return res.status(202).json({code:'pending',message:'Awaiting confirmation. Check history before trying again.',data:{request_id}})}
router.get('/config', async (req,res)=>{
  const rate = await rates.get(pool,priceKey).catch(()=>null);
  if(rate===null) return require('../lib/unavailable')(req,res);
  res.set('Cache-Control','no-store');
  const isAmaksub = DEFAULT_PROVIDER === 'amaksub';
  res.json({
    code: 'success',
    data: {
      active_provider : isAmaksub ? 'amaksub' : 'legacy',
      discount_percent: rate,
      discount_label: `${rate}%`,
      min_amounts     : {
        mtn: isAmaksub ? 50 : 10, airtel: 50, glo: 50, '9mobile': 50
      },
      max_amount: 50000
    }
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
    if (!request_id || typeof request_id !== 'string' || request_id.length > 50) {
      return res.status(400).json({
        code: 'missing_fields', message: 'request_id required (max 50 chars)'
      });
    }
    if (!phone || !service_id || !amount) {
      return res.status(400).json({
        code: 'missing_fields', message: 'phone, service_id and amount required'
      });
    }

    service_id = String(service_id).toLowerCase().trim();
    if (!NETWORKS.includes(service_id)) {
      return res.status(400).json({ code: 'invalid_service', message: 'Invalid service_id' });
    }

    if(typeof phone!=='string' || !/^\+?[0-9 -]+$/.test(phone))return res.status(400).json({code:'invalid_phone',message:'Enter a Nigerian number'});
    phone = normalizePhone(phone);
    if (!/^0[789][01]\d{8}$/.test(phone) || phone.length !== 11) {
      return res.status(400).json({ code: 'invalid_service', message: 'Phone must be 11 digits' });
    }

    const rawAmount = String(amount).trim();
    if (!/^\d+(\.\d{1,2})?$/.test(rawAmount)) {
      return res.status(400).json({ code: 'invalid_amount', message: 'Invalid amount' });
    }
    amount = Math.round(parseFloat(rawAmount) * 100) / 100;

    if (amount < minAmountFor(service_id)) {
      return res.status(400).json({
        code   : 'below_minimum_amount',
        message: `Minimum for ${service_id.toUpperCase()} is ₦${minAmountFor(service_id)}`
      });
    }
    if (amount > 50000) {
      return res.status(400).json({
        code: 'above_maximum_amount', message: 'Maximum is ₦50,000'
      });
    }

    // ── Duplicate check ───────────────────────────────────────────────────
    const dup = await pool.query(
      'SELECT status FROM transactions WHERE request_id=$1 LIMIT 1',
      [request_id]
    );
    if (dup.rowCount > 0) {
      return res.status(409).json({
        code: 'duplicate_request_id', message: 'request_id already used'
      });
    }

    // ── Pricing ───────────────────────────────────────────────────────────
    const primaryProvider = selectProvider(amount);
    const rate = await rates.get(pool,priceKey);
    if(req.body.quoted_rate != null && req.body.quoted_rate !== rate) return res.status(409).json({code:'price_changed',message:'Rate changed. Refresh and confirm the new price.'});
    const discount = rates.discount(Math.round(amount*100),rate)/100;
    const amount_charged  = Number((amount - discount).toFixed(2));

    if (DEFAULT_PROVIDER !== 'amaksub' || !(require('../lib/twofast').key()||require('../lib/twofast').legacy())) {
      if (!String(process.env.A247_API_KEY || '').trim()) {
        return res.status(503).json({
          code: 'provider_unavailable', message: 'Provider not configured'
        });
      }
    }

    // ── Deduct wallet ─────────────────────────────────────────────────────
    const client = await pool.connect();
    let balance_before, balance_after;

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[request_id]);
      if ((await client.query('SELECT 1 FROM transactions WHERE request_id=$1',[request_id])).rowCount) {
        await client.query('ROLLBACK');client.release();return res.status(409).json({code:'duplicate_request_id',message:'Request already received'});
      }
      const ures = await client.query(
        'SELECT balance,pin,is_locked FROM users WHERE uid=$1 FOR UPDATE', [uid]
      );
      if (!ures.rowCount) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(404).json({ code: 'rest_forbidden', message: 'User not found' });
      }

      const user=ures.rows[0];
      if(user.is_locked||!user.pin||typeof req.body.pin!=='string'||!/^\d{4}$/.test(req.body.pin)||!await require('bcrypt').compare(req.body.pin,user.pin)){
        await client.query('ROLLBACK');client.release();return res.status(403).json({code:'pin_required',message:'Enter your transaction PIN or set one on the dashboard.'});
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
            message, provider, created_at)
         VALUES ($1,$2,'airtime','pending',$3,$4,$5,$6,$7,$8,'Airtime',$9,'Order placed',$10,NOW())`,
        [
          request_id, uid, amount, amount_charged, discount,
          balance_before, balance_after, phone, service_id, primaryProvider
        ]
      );

      await client.query('UPDATE users SET balance=$1 WHERE uid=$2', [balance_after, uid]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      client.release();
      throw e;
    }
    client.release();

    // ── Safe refund helper ────────────────────────────────────────────────
    async function safeRefund(reason, extra = {}) {
      return require('../lib/settle').settle(pool, {uid,request_id},'refunded',reason,extra);
    }

    // ══════════════════════════════════════════════════════════════════════
    // PATH A: Amaksub fallback chain
    // ══════════════════════════════════════════════════════════════════════
    if (DEFAULT_PROVIDER === 'amaksub') {
      const { result, triedProviders, errors, stoppedReason } =
        await callWithFallback(request_id, phone, service_id, amount);

      const actualProvider =
        result?.provider ||
        triedProviders[triedProviders.length - 1] ||
        primaryProvider;

      // ── All clearly failed → safe to refund ───────────────────────────
      if (!result) {
        const refunded = await safeRefund(
          'All providers failed — auto refunded',
          { tried_providers: triedProviders, errors }
        );
        if (!refunded) return pending(res,request_id);
        return res.status(422).json({
          code   : 'provider_failed',
          message: 'All providers failed. Wallet refunded.',
          data   : {
            phone, amount,
            discount       : discount.toFixed(2),
            amount_charged : amount_charged.toFixed(2),
            request_id,
            tried_providers: triedProviders,
            refunded       : true,
            ...(process.env.DEBUG_API === 'true' && { provider_errors: errors })
          }
        });
      }

      const finalStatus = result.status;
      const order_id    = result.order_id;

      // ── Update transaction record ─────────────────────────────────────
      const saved = await pool.query(
        `UPDATE transactions
           SET status    = $1,
               order_id  = COALESCE(order_id, $2),
               message   = $3,
               reference = COALESCE(reference, $4),
               extra     = $5,
               provider  = $6
         WHERE request_id = $7 AND type='airtime' AND status='pending'`,
        [
          finalStatus,
          order_id,
          result.ambiguous
            ? `${actualProvider}: ambiguous — awaiting webhook confirmation`
            : result.message,
          request_id,
          JSON.stringify({
            raw            : result.raw,
            tried_providers: triedProviders,
            stopped_reason : stoppedReason,
            fallback_errors: errors.length ? errors : undefined,
            ambiguous      : result.ambiguous || false
          }),
          actualProvider,
          request_id
        ]
      );
      if(!saved.rowCount || finalStatus!=='success') return pending(res,request_id);
      // ── v5.0 NEW: Record referral transaction on SUCCESS ───────────────
      // Only counts real successful airtime purchases
      // Wrapped in try/catch so referral errors never affect the purchase
      if (finalStatus === 'success') {
        try {
          await recordReferralTransaction(uid, amount_charged,request_id);
        } catch (refErr) {
          console.error('[Referral] recordReferralTransaction error (non-fatal):', refErr.message);
        }

        return res.json({
          code   : 'success',
          message: result.message,
          data   : {
            order_id,
            status        : 'success',
            product_name  : result.data?.product_name || 'Airtime',
            service_name  : result.data?.service_name || service_id.toUpperCase(),
            phone, amount,
            discount      : discount.toFixed(2),
            amount_charged: amount_charged.toFixed(2),
            provider      : actualProvider,
            request_id
          }
        });
      }

      // ── Pending or Ambiguous → no refund, wait for webhook ────────────
      if (finalStatus === 'pending') {
        const isAmbiguous = result.ambiguous === true;
        return res.status(202).json({
          code   : 'pending',
          message: isAmbiguous
            ? `${actualProvider} response unclear — your transaction is being verified`
            : 'Transaction is being processed',
          data   : {
            order_id,
            status        : 'pending',
            product_name  : result.data?.product_name || 'Airtime',
            service_name  : result.data?.service_name || service_id.toUpperCase(),
            phone, amount,
            discount      : discount.toFixed(2),
            amount_charged: amount_charged.toFixed(2),
            provider      : actualProvider,
            request_id,
            note          : 'Final status will be delivered via webhook'
          }
        });
      }
    }

    // ══════════════════════════════════════════════════════════════════════
    // PATH B: Single provider (vtu2 / split)
    // ══════════════════════════════════════════════════════════════════════
    let apiResult;
    try {
        apiResult = await callVtu2Api(request_id, phone, service_id, amount);
    } catch (err) {
      return pending(res,request_id);
    }

    const finalStatus = apiResult.status || 'pending';
    const order_id    = apiResult.order_id;

    if (['failed','refunded'].includes(finalStatus)) {
      if (!await safeRefund('Provider failed', {raw:apiResult.raw})) return pending(res, request_id);
      return res.status(422).json({code:'provider_failed',message:'Purchase declined. Wallet refunded.',data:{request_id,refunded:true}});
    }
    const saved = await pool.query(
      `UPDATE transactions
         SET status    = $1,
             order_id  = $2,
             message   = $3,
             reference = COALESCE(reference,$4),
             extra     = $5,
             provider  = $6
       WHERE request_id = $7 AND type='airtime' AND status='pending'`,
      [
        finalStatus, order_id, apiResult.message,
        request_id, JSON.stringify(apiResult.raw),
        primaryProvider, request_id
      ]
    );

    if (!saved.rowCount || finalStatus!=='success') return pending(res,request_id);

    // ── v5.0 NEW: Record referral transaction on SUCCESS (Path B) ─────────
    // Same as Path A — only on confirmed success
    if (apiResult.code === 'success') {
      try {
        await recordReferralTransaction(uid, amount_charged,request_id);
      } catch (refErr) {
        console.error('[Referral] recordReferralTransaction error (non-fatal):', refErr.message);
      }

      return res.json({
        code   : 'success',
        message: apiResult.message,
        data   : {
          order_id,
          status        : finalStatus,
          product_name  : apiResult.data?.product_name || 'Airtime',
          service_name  : apiResult.data?.service_name || service_id.toUpperCase(),
          phone, amount,
          discount      : discount.toFixed(2),
          amount_charged: amount_charged.toFixed(2),
          provider      : primaryProvider,
          request_id
        }
      });
    }

    return res.status(400).json({
      code   : apiResult.code,
      message: apiResult.message,
      data   : {
        order_id,
        status        : finalStatus,
        phone, amount,
        discount      : discount.toFixed(2),
        amount_charged: amount_charged.toFixed(2),
        provider      : primaryProvider,
        request_id,
        refunded      : finalStatus === 'failed'
      }
    });

  } catch (err) {
    console.error('[Airtime] Route error:', err.code||err.name);
    return res.status(500).json({ code: 'server_error', message: 'Server error' });
  }
});

// ─── Recent transactions ──────────────────────────────────────────────────────
router.get('/recent', auth, async (req, res) => {
  try {
    const { uid } = req.session.user;
    const limit   = Math.min(parseInt(req.query.limit || '5', 10), 20);
    const { rows } = await pool.query(
      `SELECT id, request_id, status, amount, amount_charged, discount,
              phone, service_id, message, provider, created_at
         FROM transactions
        WHERE uid=$1 AND type='airtime'
        ORDER BY id DESC LIMIT $2`,
      [uid, limit]
    );
    res.json({ code: 'success', data: rows });
  } catch (err) {
    console.error('[Airtime recent]', err);
    res.status(500).json({ code: 'server_error', message: 'Server error' });
  }
});
require('../lib/settle').register(router,pool,recordReferralTransaction);
// ─────────────────────────────────────────────────────────────────────────────
// SQL: Create provider attempts table (run once)
// ─────────────────────────────────────────────────────────────────────────────
// CREATE TABLE IF NOT EXISTS airtime_provider_attempts (
//   id           SERIAL PRIMARY KEY,
//   request_id   VARCHAR(100),
//   provider     VARCHAR(50),
//   status       VARCHAR(50),
//   message      TEXT,
//   raw          JSONB,
//   attempted_at TIMESTAMPTZ DEFAULT NOW()
// );

module.exports = router;
// One provider call per reserved prize. Never fall back or debit the recipient.
module.exports.sendGift=(provider,...args)=>(provider==='amaksub'?callAmaksubApi:callVtu2Api)(...args);
