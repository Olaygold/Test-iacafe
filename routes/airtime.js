
'use strict';
const express  = require('express');
const router   = express.Router();
const fetch    = require('node-fetch');
const { pool } = require('../db');

// ─── v5.0: Import referral transaction recorder ───────────────────────────────
// This updates the referred user's transaction count
// and checks if they have hit 10 transactions + ₦1000 spend
// If yes → referral is marked as qualified → referrer gets ₦120 after 3 days
const { recordReferralTransaction } = require('../server');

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
  VTU1    : 'VTU 1',
  VTU2    : 'VTU 2',
  AMAKSUB : 'VTU 3'
};

const NETWORK_IDS_247 = {
  'mtn': 1, 'airtel': 4, 'glo': 2, '9mobile': 3
};

const NETWORK_IDS_AMAKSUB = {
  'mtn': '1', 'airtel': '2', 'glo': '3', '9mobile': '4'
};

const AMAKSUB_DISCOUNT_FACTOR = 0.025;
const LEGACY_DISCOUNT_FACTOR  = 0.02;

// ─── Errors that mean provider DEFINITELY did not send airtime ────────────────
const SAFE_FALLBACK_HTTP_CODES = new Set([400, 401, 403, 404, 422, 429]);

// ─── Helpers ──────────────────────────────────────────────────────────────────
function getDiscountFactor() {
  return DEFAULT_PROVIDER === 'amaksub' ? AMAKSUB_DISCOUNT_FACTOR : LEGACY_DISCOUNT_FACTOR;
}

function getDiscountLabel() {
  return DEFAULT_PROVIDER === 'amaksub' ? '2.5%' : '2%';
}

function selectProvider(amount) {
  switch (DEFAULT_PROVIDER) {
    case 'amaksub': return PROVIDERS.AMAKSUB;
    case 'vtu1':    return PROVIDERS.VTU1;
    case 'vtu2':    return PROVIDERS.VTU2;
    case 'split':
    default:        return amount < 100 ? PROVIDERS.VTU1 : PROVIDERS.VTU2;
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
function mapVtu1Status(msg) {
  const t = (msg || '').toLowerCase();
  if (t.includes('completed')) return 'success';
  if (t.includes('processing')) return 'pending';
  if (t.includes('refunded'))   return 'refunded';
  return 'failed';
}

function mapVtu2Status(status) {
  const s = (status || '').toLowerCase();
  if (s === 'success')                        return 'success';
  if (s === 'pending' || s === 'processing')  return 'pending';
  if (s === 'refunded')                       return 'refunded';
  return 'failed';
}

function mapAmaksubStatus(resp) {
  const status = (resp?.status || '').toLowerCase();
  if (status === 'success')                            return 'success';
  if (status === 'pending' || status === 'processing') return 'pending';
  if (status === 'refunded')                           return 'refunded';
  if (status === 'failed' || status === 'error')       return 'failed';

  const msg = (resp?.message || '').toLowerCase();
  if (msg.includes('gifted') || msg.includes('success')) return 'success';
  if (msg.includes('fail') || msg.includes('error') || msg.includes('insufficient')) return 'failed';

  return 'failed';
}

function mapStatusForProvider(provider, event) {
  if (provider === PROVIDERS.AMAKSUB) return mapAmaksubStatus(event);
  if (provider === PROVIDERS.VTU2 || provider === PROVIDERS.VTU1) {
    if (event?.status) return mapVtu2Status(event.status);
    return mapVtu1Status(event?.message || event?.data?.status || '');
  }
  const s = (event?.message || event?.data?.status || event?.status || '').toLowerCase();
  if (s.includes('success') || s.includes('completed') || s.includes('gifted')) return 'success';
  if (s.includes('refund'))  return 'refunded';
  if (s.includes('pending') || s.includes('processing')) return 'pending';
  return 'failed';
}

// ─── Provider callers ─────────────────────────────────────────────────────────
async function callVtu1Api(request_id, phone, service_id, amount, funded) {
  const response = await fetch('https://vtu.ng/wp-json/api/v2/airtime', {
    ...(funded ? {redirect:'error',timeout:45000} : {}),
    method : 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.VTU_TOKEN}`,
      'Content-Type' : 'application/json'
    },
    body: JSON.stringify({ request_id, phone, service_id, amount })
  });

  const data = await response.json().catch(() => ({}));
  return {
    provider : PROVIDERS.VTU1,
    ...(funded ? {http:response.status} : {}),
    raw      : data,
    code     : data?.code || 'error',
    message  : data?.message || 'VTU 1 error',
    status   : mapVtu1Status(data?.message || ''),
    order_id : data?.data?.order_id || null,
    data     : data?.data || {}
  };
}

async function callVtu2Api(request_id, phone, service_id, amount, funded) {
  const networkId = NETWORK_IDS_247[service_id];
  const response  = await fetch('https://247api.com.ng/api/airtime', {
    ...(funded ? {redirect:'error',timeout:45000} : {}),
    method : 'POST',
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
  const isSuccess = data?.status === 'success';

  return {
    provider : PROVIDERS.VTU2,
    ...(funded ? {http:response.status} : {}),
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

async function callAmaksubApi(request_id, phone, service_id, amount, funded) {
  const AMAKSUB_BASE        = (process.env.AMAKSUB_BASE || '').replace(/\/+$/, '');
  const AMAKSUB_CONTRACT_ID = (process.env.AMAKSUB_CONTRACT_ID || '').trim();
  if (!AMAKSUB_CONTRACT_ID) throw new Error('AMAKSUB_CONTRACT_ID not set');

  const networkId = NETWORK_IDS_AMAKSUB[service_id];

  const response = await fetch(`${AMAKSUB_BASE}/functions/v1/vend-airtime`, {
    ...(funded ? {redirect:'error',timeout:45000} : {}),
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
    ...(funded ? {http:response.status} : {}),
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
function purchaseChain(request_id, phone, service_id, amount, funded) {
  return [
    {
      name   : PROVIDERS.AMAKSUB,
      call   : () => callAmaksubApi(request_id, phone, service_id, amount, funded),
      credKey: 'AMAKSUB_CONTRACT_ID'
    },
    {
      name   : PROVIDERS.VTU2,
      call   : () => callVtu2Api(request_id, phone, service_id, amount, funded),
      credKey: 'A247_API_KEY'
    },
    {
      name   : PROVIDERS.VTU1,
      call   : () => callVtu1Api(request_id, phone, service_id, amount, funded),
      credKey: 'VTU_TOKEN'
    }
  ];

 }
// Shared purchase phase for customer checkout and prepaid giveaways. Only a
// server-side caller can supply the journal. Never derive it from req.body.
function configuredChain(request_id,phone,service_id,amount,funded){
  return purchaseChain(request_id,phone,service_id,amount,funded).filter(({name,credKey})=>{
    if(DEFAULT_PROVIDER!=='amaksub' && name!==selectProvider(amount)) return false;
    if(!String(process.env[credKey]||'').trim())return false;
    if(funded && name===PROVIDERS.AMAKSUB){
      try {const u=new URL(process.env.AMAKSUB_BASE);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash;}catch{return false;}
    }
    return true;
  });
}
function purchasePrice(amount,rate=getDiscountFactor()*100){
  const discount=Math.round(amount*rate)/100;
  return {discount,amount_charged:Number((amount-discount).toFixed(2))};
}
async function purchaseAirtimePhase(request_id, phone, service_id, amount, journal) {
  const chain=configuredChain(request_id,normalizePhone(phone),service_id,amount,!!journal);
  const errors=[],triedProviders=[];
  const reply=(result,stoppedReason)=>({result,triedProviders,errors,stoppedReason});
  const single=DEFAULT_PROVIDER!=='amaksub';
  if(!chain.length){if(single||journal)throw Object.assign(Error('Provider unavailable'),{code:'NOT_CONFIGURED'});return reply(null,'all_failed');}
  // A recovered attempt resumes at its committed provider, not the first one.
  const start=journal?chain.findIndex(r=>r.name===journal.provider):0;
  if(start<0)throw Object.assign(Error('Provider unavailable'),{code:'NOT_CONFIGURED'});
  for(let i=start;i<chain.length;i++){
    const {name,call}=chain[i];
    if(journal && i>start && !await journal.reserveNext(name))return reply(null,'owner_changed');
    triedProviders.push(name);
    if(!journal&&!single&&i>0&&await alreadySucceeded(request_id)){
      return reply({status:'success',provider:name,message:'Resolved via webhook',order_id:request_id,data:{}},'webhook_resolved');
    }
    let result,error;
    try{result=await call();}catch(e){error=e;}
    if(!journal && require('../server/settlement/store').active() && result && /server error|timeout|timed out|network error|try again|unavailable|maintenance|laplace|processing|pending/i.test([result.raw?.status,result.raw?.Status,result.raw?.data?.status,result.raw?.response,result.raw?.api_response,result.raw?.message,result.raw?.data?.response].join(' ')))return reply({...result,status:'pending',ambiguous:true},'uncertain');
    if(!journal && single){if(error)throw error;return reply(result,result.status);}
    if(!journal)await logProviderAttempt(request_id,name,error?'error':result.status,error?error.message:result.message,error?error.body||null:result.raw);
    // A failure to persist a result must never be mistaken for a failed purchase.
    const disposition=journal?await journal.record(name,result,error):null;
    if(journal && !disposition)return reply(null,'owner_changed');
    if(error){
      const safe=error.isSafe===true||SAFE_FALLBACK_HTTP_CODES.has(error.httpStatus)||['ENOTFOUND','EAI_AGAIN','ECONNREFUSED'].includes(error.code)&&!!journal;
      errors.push({provider:name,reason:error.message,httpStatus:error.httpStatus,safe,ambiguous:!safe});
      if(safe&&(journal?disposition.again:!require('../server/settlement/store').active()))continue;
      return reply({status:'pending',provider:name,message:'Provider did not confirm delivery',order_id:request_id,data:{},ambiguous:true},'ambiguous');
    }
    if(result.status==='success'||result.status==='pending')return reply(result,result.status);
    errors.push({provider:name,reason:result.message,safe:true});
    if(journal&&!disposition.again)return reply(result,'recorded');
  }
  return reply(null,'all_failed');
}

// ─── Config endpoint ──────────────────────────────────────────────────────────
router.get('/config', (req, res) => {
  const isAmaksub = DEFAULT_PROVIDER === 'amaksub';
  res.json({
    code: 'success',
    data: {
      active_provider : isAmaksub ? 'amaksub' : 'legacy',
      discount_percent: req.rates.web_airtime,
      discount_label  : req.rates.web_airtime+'%',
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

    phone = normalizePhone(phone);
    if (!PHONE_RX.test(phone) || phone.length !== 11) {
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
    const central=require('../server/settlement/services');
    const primaryProvider = selectProvider(amount);
    const managed=DEFAULT_PROVIDER!=='amaksub'&&!res.locals.authorizeGiftV2&&central.selected('web','airtime',primaryProvider);
    let intent;
    const {discount,amount_charged}=purchasePrice(amount,req.rates.web_airtime);
    if(req.body.quoted_rate!=null && Number(req.body.quoted_rate)!==req.rates.web_airtime)return res.status(409).json({message:'Airtime rate changed. Refresh first.'});

    if (DEFAULT_PROVIDER !== 'amaksub') {
      if (!String(process.env[primaryProvider === PROVIDERS.VTU1 ? 'VTU_TOKEN' : 'A247_API_KEY'] || '').trim()) {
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

      const ures = await client.query(
        'SELECT balance FROM users WHERE uid=$1 FOR UPDATE', [uid]
      );
      if (!ures.rowCount) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(404).json({ code: 'rest_forbidden', message: 'User not found' });
      }

      balance_before = Number(ures.rows[0].balance || 0);
      if (balance_before < amount_charged) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(402).json({ code: 'insufficient_funds', message: 'Insufficient balance' });
      }

      // Host-approved giveaway only: claim the request in the same transaction as the debit.
      if (res.locals.authorizeGiftV2 && !(await res.locals.authorizeGiftV2(client, amount_charged))) {
        await client.query('ROLLBACK');
        client.release();
        return res.status(409).json({ success: false, message: 'Request or price changed. Refresh the giveaway.' });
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
      if(managed){
        await client.query(`update transactions set extra=jsonb_build_object('tried_providers',jsonb_build_array(provider)) where uid=$1 and request_id=$2 and type='airtime'`,[uid,request_id]);
        intent=await central.reserve(client,{source:'web',service:'airtime',vendor:primaryProvider,uid,client:request_id,ref:request_id,customer:phone,serviceId:service_id,gross:amount,debit:amount_charged});
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      client.release();
      throw e;
    }
    client.release();

    if(intent){
      await central.send('web',intent.origin_id,async()=> (await purchaseAirtimePhase(request_id,phone,service_id,amount)).result?.raw);
      return res.status(202).json({success:true,code:'pending',message:'Delivery is being verified.',data:{request_id,amount,amount_charged,status:'pending',provider:primaryProvider}});
    }
    // ── Safe refund helper ────────────────────────────────────────────────
    async function safeRefund(reason, extra = {}) {
      const c=require('../server/settlement/store');
      return c.tx(pool,async db=>{
        const result=await db.query("select * from transactions where uid=$1 and request_id=$2 and type='airtime' for update",[uid,request_id]);const row=result.rows[0];
        if(result.rowCount!==1||!c.open(row.status)||!(amount_charged>0)||Math.round(Number(row.amount_charged)*100)!==Math.round(amount_charged*100)||Math.round((Number(row.balance_before)-Number(row.balance_after))*100)!==Math.round(amount_charged*100))return false;
        const paid=await db.query('update users set balance=balance+$1 where uid=$2',[amount_charged,uid]);if(paid.rowCount!==1)throw Error('Missing wallet');
        await db.query("update transactions set status='failed',message=$1,extra=$2,balance_after=balance_before where id=$3 and uid=$4 and request_id=$5 and type='airtime'",[reason,JSON.stringify(extra),row.id,uid,request_id]);return true;
      });
    }
    const waitForReview=()=>res.status(202).json({code:'processing',message:'Awaiting verification',data:{request_id,status:'pending'}});

    // ══════════════════════════════════════════════════════════════════════
    // PATH A: Amaksub fallback chain
    // ══════════════════════════════════════════════════════════════════════
    if (DEFAULT_PROVIDER === 'amaksub') {
      const { result, triedProviders, errors, stoppedReason } =
        await purchaseAirtimePhase(request_id, phone, service_id, amount);

      const actualProvider =
        result?.provider ||
        triedProviders[triedProviders.length - 1] ||
        primaryProvider;

      // ── All clearly failed → safe to refund ───────────────────────────
      if (!result) {
        if(require('../server/settlement/store').active()){
          await pool.query(`update transactions set provider=$1,extra=$2 where uid=$3 and request_id=$4 and type='airtime' and status='pending'`,[actualProvider,{tried_providers:triedProviders},uid,request_id]);return waitForReview();
        }
        if(!await safeRefund(
          'All providers failed — auto refunded',
          { tried_providers: triedProviders, errors }
        ))return waitForReview();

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
      await pool.query(
        `UPDATE transactions
           SET status    = $1,
               order_id  = COALESCE(order_id, $2),
               message   = $3,
               reference = COALESCE(reference, $4),
               extra     = $5,
               provider  = $6
         WHERE request_id = $7 AND uid=$8 AND type='airtime' AND status IN ('pending','processing')`,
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
          request_id,uid
        ]
      );

      // ── v5.0 NEW: Record referral transaction on SUCCESS ───────────────
      // Only counts real successful airtime purchases
      // Wrapped in try/catch so referral errors never affect the purchase
      if (finalStatus === 'success') {
        try {
          await recordReferralTransaction(uid, amount_charged);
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
    // PATH B: Single provider (vtu1 / vtu2 / split)
    // ══════════════════════════════════════════════════════════════════════
    let apiResult;
    try {
      apiResult=(await purchaseAirtimePhase(request_id,phone,service_id,amount)).result;
    } catch (err) {
      console.error(`[${primaryProvider}] Failed:`, err.message);
      return waitForReview();
    }
    if(!apiResult)return waitForReview();
    const finalStatus = apiResult.status || 'pending';
    if(finalStatus==='failed'){if(require('../server/settlement/store').active()||!await safeRefund('Provider failed',{raw:apiResult.raw}))return waitForReview();return res.status(422).json({code:'failed',message:'Provider failed. Wallet refunded.',data:{request_id}})}
    const order_id    = apiResult.order_id;

    await pool.query(
      `UPDATE transactions
         SET status    = $1,
             order_id  = $2,
             message   = $3,
             reference = COALESCE(reference,$4),
             extra     = $5,
             provider  = $6
       WHERE request_id = $7 AND uid=$8 AND type='airtime' AND status IN ('pending','processing')`,
      [
        finalStatus, order_id, apiResult.message,
        request_id, JSON.stringify(apiResult.raw),
        primaryProvider, request_id,uid
      ]
    );



    // ── v5.0 NEW: Record referral transaction on SUCCESS (Path B) ─────────
    // Same as Path A — only on confirmed success
    if (apiResult.code === 'success') {
      try {
        await recordReferralTransaction(uid, amount_charged);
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
    console.error('[Airtime] Route error:', err);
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

// ─── Webhook ──────────────────────────────────────────────────────────────────
// v5.0 NEW: Also records referral transaction when
// webhook confirms a previously pending purchase as success
router.post('/webhook', express.json(), async (req, res) => {
  try {
    // This legacy notice has no receipt authentication. It must not move money in the centre.
    if(require('../server/settlement/store').active())return res.status(202).json({success:true,message:'Reconcile using verified receipt'});
    const event = req.body || {};

    const request_id = event?.data?.request_id || event?.['request-id'] || event?.request_id || event?.reference;
    const order_id   = event?.data?.order_id   || event?.order_id;

    if (!request_id && !order_id) {
      return res.status(400).json({ ok: false, msg: 'missing identifiers' });
    }

    const q = request_id
      ? 'SELECT uid, status, amount_charged, provider FROM transactions WHERE type=\'airtime\' AND request_id=$1 LIMIT 1'
      : 'SELECT uid, status, amount_charged, provider FROM transactions WHERE type=\'airtime\' AND order_id=$1 LIMIT 1';

    const { rows } = await pool.query(q, [request_id || order_id]);
    if (!rows.length) return res.json({ ok: true });

    const { uid, status: currentStatus, amount_charged, provider } = rows[0];

    // Do not downgrade a success
    if (currentStatus === 'success') {
      console.log(`[Webhook] Skipping — already success: ${request_id || order_id}`);
      return res.json({ ok: true });
    }

    const mapped = mapStatusForProvider(provider || '', event);
    console.log(`[Webhook] ${provider} | ${request_id || order_id} → ${mapped}`);

    await pool.query(
      `UPDATE transactions
         SET status=$1, message=$2, extra=$3
       WHERE type='airtime' AND ${request_id ? 'request_id' : 'order_id'}=$4`,
      [
        mapped,
        event?.message || event?.response || mapped,
        JSON.stringify(event),
        request_id || order_id
      ]
    );

    // ── v5.0 NEW: If webhook confirms success, record referral transaction ─
    // This covers cases where purchase was pending at first
    // and only confirmed later via webhook
    if (mapped === 'success') {
      try {
        await recordReferralTransaction(uid, amount_charged);
      } catch (refErr) {
        console.error('[Referral] Webhook recordReferralTransaction error (non-fatal):', refErr.message);
      }
    }

    // Refund if webhook says refunded
    if (mapped === 'refunded') {
      await pool.query(
        'UPDATE users SET balance = balance + $1 WHERE uid=$2',
        [amount_charged, uid]
      );
      console.log(`[Webhook] Refunded ₦${amount_charged} → uid=${uid}`);
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[Airtime webhook]', err);
    res.status(500).json({ ok: false });
  }
});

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

// Internal exports only. No new public API and no second wallet debit.
router.fundedRoutes = amount => configuredChain(null,null,null,amount,true).map(r=>r.name);
router.purchaseAirtimePhase=purchaseAirtimePhase;
router.purchasePrice=purchasePrice;
router.minAmountFor=minAmountFor;
router.giftGuardV2=true;
module.exports=router;
