const serviceEngine=require('../../server/settlement/services');
const settlementCentre=require('../../server/settlement/store');

'use strict';
const { badRequest, payReq, conflict } = require('../utils/errors');
const { createOrder, updateStatus, refund } = require('./_createOrder');
const responders = require('../utils/responders');
const vtu        = require('../utils/provider_vtu');
const a247       = require('../utils/provider_247');
const amaksub    = require('../utils/provider_amaksub');
const crypto     = require('crypto');
const { parseProviderError } = require('../utils/provider_errors');
const { pool }   = require('../../db');

// ─────────────────────────────────────────────────────────────────────────────
// PROVIDER SWITCH
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULT_PROVIDER = (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').toLowerCase().trim();

const PROVIDERS = {
  VTU1   : 'VTU 1',
  VTU2   : 'VTU 2',
  AMAKSUB: 'VTU 3'
};

const NETWORK_IDS_247 = {
  'mtn': 1, 'airtel': 4, 'glo': 2, '9mobile': 3
};

const NETWORK_IDS_AMAKSUB = {
  'mtn': '1', 'glo': '3', '9mobile': '4', 'airtel': '2'
};

// ─────────────────────────────────────────────────────────────────────────────
// AMAKSUB AIRTIME TYPE
// Defaults to VTU. MTN also supports BetaGist, Share & Sell, SNS.
// Others (Glo, Airtel, 9mobile): VTU, Share & Sell, SNS
// For now → force "Share & Sell" for all Amaksub airtime
// ─────────────────────────────────────────────────────────────────────────────
const AMAKSUB_AIRTIME_TYPE = process.env.AMAKSUB_AIRTIME_TYPE || 'Share & Sell';

// ─────────────────────────────────────────────────────────────────────────────
// DISCOUNT SETTINGS
// ─────────────────────────────────────────────────────────────────────────────
const AMAKSUB_DISCOUNT_PERCENT = {
  mtn: 3.0, glo: 4.0, airtel: 2.5, '9mobile': 3.5
};

const LEGACY_DISCOUNT_PERCENT = {
  mtn: 2.2, airtel: 2.5, glo: 2.5, '9mobile': 2.5
};

// ─────────────────────────────────────────────────────────────────────────────
// HTTP codes that mean provider DEFINITELY did NOT send airtime
// Safe to fallback from these
// ─────────────────────────────────────────────────────────────────────────────
const SAFE_FALLBACK_HTTP_CODES = new Set([400, 401, 403, 404, 422, 429]);

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────
const isTruthy = v => /^(true|1|yes|on)$/i.test(String(v ?? '').trim());
const sleep    = ms => new Promise(r => setTimeout(r, ms));

function normalizePhone(p) {
  if (!p) return '';
  let s = String(p).replace(/\s+/g, '');
  if (s.startsWith('+234')) s = '0' + s.slice(4);
  if (s.startsWith('234') && s.length >= 13) s = '0' + s.slice(3);
  return s;
}

function isPhoneValid(p)         { return /^\d{11,16}$/.test(p); }
function matchesNetwork(phone, sid) {
  const map = { mtn: ['0'], airtel: ['0'], glo: ['0'], '9mobile': ['0'] };
  return (map[sid] || []).some(pref => phone.startsWith(pref));
}

function makeProviderRequestId(uid, clientReqId, maxLen = 40) {
  const safeUid    = String(uid).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'u';
  const safeClient = String(clientReqId).replace(/[^a-zA-Z0-9]/g, '');
  const hash       = crypto.createHash('sha1').update(`${uid}:${clientReqId}`).digest('hex').slice(0, 10);
  let out = `${safeUid}-${safeClient}-${hash}`.toLowerCase();
  if (out.length > maxLen) {
    const keep = Math.max(8, maxLen - (safeUid.length + 1 + hash.length + 1));
    out = `${safeUid}-${safeClient.slice(0, keep)}-${hash}`.toLowerCase();
  }
  return out;
}

function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) return req.input;
  return { ...req.query, ...req.params, ...req.body };
}

function normalizeNetwork(value) {
  if (!value) return null;
  const v          = String(value).toLowerCase().trim();
  const numericMap = { '1': 'mtn', '2': 'airtel', '3': 'glo', '4': '9mobile' };
  if (numericMap[v]) return numericMap[v];
  const nameMap = {
    'mtn': 'mtn', 'mtn-ng': 'mtn',
    'airtel': 'airtel', 'airtel-ng': 'airtel',
    'glo': 'glo', 'glo-ng': 'glo',
    '9mobile': '9mobile', 'etisalat': '9mobile', '9mobile-ng': '9mobile'
  };
  return nameMap[v] || null;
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

function getDiscountPercent(sid) {
  if (DEFAULT_PROVIDER === 'amaksub') return AMAKSUB_DISCOUNT_PERCENT[sid] ?? 3.0;
  return LEGACY_DISCOUNT_PERCENT[sid] ?? 2.5;
}

// ─────────────────────────────────────────────────────────────────────────────
// STATUS PICKERS
// ─────────────────────────────────────────────────────────────────────────────
function pickStatusFromVTU(resp) {
  const parts = [
    resp?.status, resp?.message, resp?.msg,
    resp?.data?.status, resp?.data?.Status, resp?.data?.message
  ].filter(Boolean).map(s => String(s).toLowerCase());

  if (parts.some(s => /delivered|success|completed|approved|successful/.test(s))) return 'success';
  if (parts.some(s => /fail|error|declin|reject|cancel/.test(s)))                 return 'failed';
  if (parts.some(s => /pending|process|queue|in[-_\s]?progress/.test(s)))         return 'pending';
  return 'pending';
}

function pickStatusFrom247(resp) {
  const status = String(resp?.status || '').toLowerCase();
  if (status === 'success')                        return 'success';
  if (status === 'failed' || status === 'error')   return 'failed';
  if (status === 'pending' || status === 'processing') return 'pending';
  const msg = String(resp?.message || resp?.response || '').toLowerCase();
  if (msg.includes('success'))                     return 'success';
  if (msg.includes('fail') || msg.includes('error')) return 'failed';
  return 'pending';
}

function pickStatusFromAmaksub(resp) {
  const status = String(resp?.status || '').toLowerCase();
  if (status === 'success')                        return 'success';
  if (status === 'failed' || status === 'error')   return 'failed';
  if (status === 'pending' || status === 'processing') return 'pending';
  const msg = String(resp?.message || '').toLowerCase();
  if (msg.includes('gifted') || msg.includes('success'))         return 'success';
  if (msg.includes('fail') || msg.includes('error') || msg.includes('insufficient')) return 'failed';
  return 'pending';
}

// ─────────────────────────────────────────────────────────────────────────────
// LOG PROVIDER ATTEMPT
// Full audit trail — every attempt logged to DB
// ─────────────────────────────────────────────────────────────────────────────
async function logProviderAttempt(request_id, provider, status, message, raw) {
  try {
    await pool.query(
      `INSERT INTO airtime_provider_attempts
         (request_id, provider, status, message, raw, attempted_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT DO NOTHING`,
      [request_id, provider, status, message, JSON.stringify(raw || {})]
    );
  } catch (e) {
    // Table may not exist yet — non-fatal
    console.warn('[logProviderAttempt] Could not log:', e.message);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CHECK IF TRANSACTION ALREADY SUCCEEDED
// Protects against double credit when webhook arrives fast
// ─────────────────────────────────────────────────────────────────────────────
async function alreadySucceeded(request_id) {
  try {
    const { rows } = await pool.query(
      `SELECT status FROM api_transactions WHERE request_id = $1 LIMIT 1`,
      [request_id]
    );
    const s = String(rows[0]?.status || '').toLowerCase();
    return s === 'completed-api' || s === 'success';
  } catch (e) {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// PROVIDER CALLERS
// ─────────────────────────────────────────────────────────────────────────────
async function callVTU1(providerRequestId, phone, serviceId, amount) {
  console.log(`[${PROVIDERS.VTU1}] phone=${phone}, network=${serviceId}, amount=${amount}`);
  const response = await vtu.airtime({
    request_id: providerRequestId, phone, service_id: serviceId, amount
  });
  console.log(`[${PROVIDERS.VTU1}] Response:`, JSON.stringify(response));
  return {
    provider : PROVIDERS.VTU1,
    raw      : response,
    status   : pickStatusFromVTU(response),
    message  : response?.message || response?.msg || 'VTU 1 response',
    order_id : response?.data?.order_id || null
  };
}

async function callVTU2(providerRequestId, phone, serviceId, amount) {
  console.log(`[${PROVIDERS.VTU2}] phone=${phone}, network=${serviceId}, amount=${amount}`);
  const networkId = NETWORK_IDS_247[serviceId];
  const response  = await a247.airtime({
    network      : networkId,
    phone,
    amount       : String(amount),
    plan_type    : 'VTU',
    'request-id' : providerRequestId,
    bypass       : false
  });
  console.log(`[${PROVIDERS.VTU2}] Response:`, JSON.stringify(response));
  return {
    provider : PROVIDERS.VTU2,
    raw      : response,
    status   : pickStatusFrom247(response),
    message  : response?.message || response?.response || 'VTU 2 response',
    order_id : response?.['request-id'] || null
  };
}

async function callAmaksubProvider(providerRequestId, phone, serviceId, amount) {
  const networkId = NETWORK_IDS_AMAKSUB[serviceId];
  const airtimeType = AMAKSUB_AIRTIME_TYPE; // "Share & Sell" for now

  const payload = {
    networkId,
    amount     : String(amount),
    phoneNumber: phone,
    reference  : providerRequestId,
    type       : airtimeType
  };

  console.log(`[${PROVIDERS.AMAKSUB}] phone=${phone}, network=${serviceId}, amount=${amount}, type=${airtimeType}`);
  console.log(`[${PROVIDERS.AMAKSUB}] Request payload:`, JSON.stringify(payload));

  const response = await amaksub.airtime(payload);

  console.log(`[${PROVIDERS.AMAKSUB}] Response:`, JSON.stringify(response));

  const status = pickStatusFromAmaksub(response);
  return {
    provider : PROVIDERS.AMAKSUB,
    raw      : response,
    status,
    message  : response?.message || 'Amaksub response',
    order_id : providerRequestId
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// VTU 1 REQUERY (only VTU1 has requery endpoint)
// ─────────────────────────────────────────────────────────────────────────────
async function requeryVTU1(providerRequestId, tries = 3, baseDelay = 700) {
    if(settlementCentre.active())return {status:'pending',raw:null};
  for (let i = 0; i < tries; i++) {
    await sleep(baseDelay * Math.pow(2, i));
    try {
      const rq     = await vtu.requery(providerRequestId);
      const status = pickStatusFromVTU(rq);
      if (status === 'success' || status === 'failed') return { status, raw: rq };
    } catch (e) {
      console.error(`[VTU 1] Requery attempt ${i + 1} failed:`, e.message);
    }
  }
  return { status: 'pending', raw: null };
}

// ─────────────────────────────────────────────────────────────────────────────
// SAFE FALLBACK CHAIN
//
// KEY RULE — only fallback when 100% sure previous provider did NOT send airtime
//
// AMBIGUOUS → STOP (do NOT fallback):
//   - Provider timed out
//   - 5xx server error
//   - Network/connection error
//   - Any unclear response
//
// SAFE TO FALLBACK:
//   - Provider returned clear 'failed' in response body
//   - Provider returned 400/401/403/404/422/429 HTTP code
//     (means provider rejected BEFORE processing)
// ─────────────────────────────────────────────────────────────────────────────
async function callWithFallback(providerRequestId, phone, sid, amt) {
  const chain = [
    {
      name   : PROVIDERS.AMAKSUB,
      call   : () => callAmaksubProvider(providerRequestId, phone, sid, amt)
    },
    {
      name   : PROVIDERS.VTU2,
      call   : () => callVTU2(providerRequestId, phone, sid, amt)
    },
    {
      name   : PROVIDERS.VTU1,
      call   : () => callVTU1(providerRequestId, phone, sid, amt)
    }
  ];

  const errors         = [];
  const triedProviders = [];

  for (let i = 0; i < chain.length; i++) {
    const { name, call } = chain[i];

    triedProviders.push(name);
    console.log(`[Fallback] Trying ${i + 1}/${chain.length}: ${name}`);

    // ── Before calling next provider, check if webhook already resolved ───
    if (i > 0 && await alreadySucceeded(providerRequestId)) {
      console.log(`[Fallback] ✅ Already succeeded via webhook — stopping`);
      return {
        result: {
          status   : 'success',
          provider : name,
          message  : 'Resolved via webhook',
          order_id : providerRequestId,
          raw      : null,
          ambiguous: false
        },
        triedProviders,
        errors,
        stoppedReason: 'webhook_resolved'
      };
    }

    try {
      let result = await call();
      if(settlementCentre.active()&&/server error|timeout|timed out|network error|try again|unavailable|maintenance|laplace|processing|pending/i.test([result.raw?.status,result.raw?.Status,result.raw?.data?.status,result.raw?.response,result.raw?.api_response,result.raw?.message,result.raw?.data?.response].join(' ')))return {result:{...result,status:'pending',ambiguous:true},triedProviders,errors,stoppedReason:'uncertain'};

      // Log every attempt
      await logProviderAttempt(providerRequestId, name, result.status, result.message, result.raw);

      // ── VTU 1 pending → requery ────────────────────────────────────────
      if (result.status === 'pending' && name === PROVIDERS.VTU1) {
        const rq = await requeryVTU1(providerRequestId, 3, 700);
        if (rq.status !== 'pending') {
          result.status = rq.status;
          if (rq.raw) result.raw = rq.raw;
        }
      }

      // ── Success → stop ────────────────────────────────────────────────
      if (result.status === 'success') {
        console.log(`[Fallback] ✅ Success: ${name}`);
        return { result, triedProviders, errors, stoppedReason: 'success' };
      }

      // ── Pending → STOP — do NOT fallback ─────────────────────────────
      // Provider accepted request — airtime may be on the way
      if (result.status === 'pending') {
        console.log(`[Fallback] ⏳ Pending: ${name} — stopping, waiting for update`);
        return { result, triedProviders, errors, stoppedReason: 'pending' };
      }

      // ── Clear fail → safe to try next ────────────────────────────────
      console.warn(`[Fallback] ❌ Clear fail: ${name} — ${result.message}`);
      errors.push({ provider: name, reason: result.message, safe: true });

    } catch (e) {
      const pe = parseProviderError(e);

      await logProviderAttempt(
        providerRequestId, name, 'error', e.message, e.body || null
      );

      // ── Safe HTTP error (4xx) → try next ─────────────────────────────
      if (!settlementCentre.active()&&SAFE_FALLBACK_HTTP_CODES.has(e.httpStatus || pe.httpStatus)) {
        console.warn(`[Fallback] ❌ Safe error: ${name} HTTP ${e.httpStatus || pe.httpStatus} — trying next`);
        errors.push({
          provider  : name,
          reason    : pe.displayMessage || e.message,
          httpStatus: e.httpStatus || pe.httpStatus,
          safe      : true
        });
        continue;
      }

      // ── Ambiguous error (timeout / 5xx / network) → STOP ─────────────
      // We do NOT know if provider sent airtime — must NOT fallback
      console.error(`[Fallback] ⚠️  AMBIGUOUS: ${name} (${e.message}) — STOPPING chain`);
      errors.push({
        provider  : name,
        reason    : pe.displayMessage || e.message,
        httpStatus: e.httpStatus || pe.httpStatus,
        safe      : false,
        ambiguous : true
      });

      return {
        result: {
          status   : 'pending',     // treat as pending — wait for webhook
          provider : name,
          message  : `${name} returned ambiguous response — awaiting confirmation`,
          order_id : providerRequestId,
          raw      : null,
          ambiguous: true           // flag so we can note it in DB
        },
        triedProviders,
        errors,
        stoppedReason: 'ambiguous'
      };
    }
  }

  // All providers clearly failed
  console.error('[Fallback] ☠️  All providers failed');
  return { result: null, triedProviders, errors, stoppedReason: 'all_failed' };
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN CONTROLLER
// ─────────────────────────────────────────────────────────────────────────────
exports.create = async (req, res) => {
  try {
    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
      console.log('[Airtime API] input:', input);
      console.log('[Airtime API] provider mode:', DEFAULT_PROVIDER);
      console.log('[Airtime API] amaksub airtime type:', AMAKSUB_AIRTIME_TYPE);
    }

    const {
      request_id, requestId, ref,
      phone, mobile, number, mobile_number,
      service_id, serviceId, network, network_id,
      amount, amt: amtInput,
      force
    } = input;

    const reqId        = request_id || requestId || ref;
    const phoneNumber  = phone || mobile || number || mobile_number;
    const networkValue = service_id || serviceId || network || network_id;
    const amountValue  = amount || amtInput;

    // ── Validate required fields ───────────────────────────────────────────
    const missing = [];
    if (!reqId)        missing.push('request_id');
    if (!phoneNumber)  missing.push('phone');
    if (!networkValue) missing.push('service_id');
    if (!amountValue)  missing.push('amount');

    if (missing.length > 0) {
      return res.status(400).json({
        success: false,
        error  : { code: 'missing_fields', message: `Required: ${missing.join(', ')}` },
        hint   : 'Send via query string, JSON body, or form-data',
        example: {
          query: '/airtime?request_id=abc&phone=08012345678&service_id=mtn&amount=100',
          json : '{"request_id":"abc","phone":"08012345678","service_id":"mtn","amount":100}'
        }
      });
    }

    const uid = req.api?.uid || req.user?.uid;
    if (!uid) return badRequest(res, 'unauthorized', 'No user in request');

    // ── Normalize network ──────────────────────────────────────────────────
    const sid = normalizeNetwork(networkValue);
    if (!sid) {
      return res.status(400).json({
        success     : false,
        error       : { code: 'invalid_service', message: 'Invalid service_id/network' },
        received    : networkValue,
        valid_values: ['mtn', 'airtel', 'glo', '9mobile', '1', '2', '3', '4']
      });
    }

    // ── Normalize & validate phone ─────────────────────────────────────────
    const ph = normalizePhone(phoneNumber);
    if (!isPhoneValid(ph)) {
      return res.status(400).json({
        success         : false,
        error           : { code: 'invalid_field', message: 'Invalid phone number format' },
        received_phone  : phoneNumber,
        normalized_phone: ph,
        hint            : 'Use format: 08012345678 or 2348012345678'
      });
    }

    if (!matchesNetwork(ph, sid)) {
      return badRequest(res, 'invalid_service', 'Service ID must match phone network prefix');
    }

    // ── Validate amount ────────────────────────────────────────────────────
    const amt    = Number(amountValue);
    const minAmt = 50;

    if (Number.isNaN(amt) || amt <= 0) {
      return res.status(400).json({
        success : false,
        error   : { code: 'invalid_field', message: 'Amount must be a positive number' },
        received: amountValue
      });
    }
    if (amt < minAmt) {
      return res.status(400).json({
        success : false,
        error   : { code: 'below_minimum_amount', message: `Minimum airtime amount is ₦${minAmt}` },
        received: amt,
        minimum : minAmt
      });
    }
    if (amt > 50000) {
      return res.status(400).json({
        success : false,
        error   : { code: 'above_maximum_amount', message: 'Maximum amount is ₦50,000' },
        received: amt,
        maximum : 50000
      });
    }

    // ── Select provider & discount ─────────────────────────────────────────
    const selectedProvider  = selectProvider(amt);
    const discountPercent   = req.rates['api_air_'+sid]??getDiscountPercent(sid);
    const discountFactor    = discountPercent / 100;
    const providerRequestId = makeProviderRequestId(uid, reqId);

    console.log(`[Airtime API] ₦${amt} | ${sid.toUpperCase()} | ${selectedProvider} | ${discountPercent}%`);

    // ── Create order (deduct wallet) ───────────────────────────────────────
    const r = await createOrder({
      centreService:DEFAULT_PROVIDER!=='amaksub' && !!serviceEngine.selected('api','airtime',selectedProvider),
      uid,
      request_id  : reqId,
      category    : 'airtime',
      product_name: 'Airtime',
      service_id  : sid,
      baseAmount  : amt,
      customer_id : ph,
      discountPercent: discountFactor,
      meta_data   : {
        phone               : ph,
        network             : sid,
        discount_percent    : discountPercent,
        provider            : selectedProvider,
        provider_request_id : providerRequestId,
        ...(selectedProvider === PROVIDERS.AMAKSUB && { airtime_type: AMAKSUB_AIRTIME_TYPE })
      }
    });

    if (r.duplicate) return conflict(res);
    if (r.insuff)    return payReq(res, 'insufficient_funds', 'Insufficient wallet balance');

    // ── Base response payload ──────────────────────────────────────────────
    const responsePayload = {
      order_id       : r.order_id,
      phone          : ph,
      amount         : amt,
      discount       : r.discount.toFixed(2),
      amount_charged : r.amount_charged.toFixed(2),
      initial_balance: r.balance_before.toFixed(2),
      final_balance  : r.balance_after.toFixed(2),
      provider       : selectedProvider,
      request_id     : reqId
    };

    // ── Check upstream fulfillment ─────────────────────────────────────────
    const fulfillUpstream = isTruthy(process.env.FULFILL_UPSTREAM) ||
                            isTruthy(req.query?.force) ||
                            isTruthy(force);

    if (!fulfillUpstream) {
      await updateStatus(uid, reqId, 'processing-api', {
        provider: selectedProvider,
        note    : 'upstream disabled'
      });
      return res.status(202).json(
        responders.processing('Airtime', sid.toUpperCase(), responsePayload)
      );
    }

    // ══════════════════════════════════════════════════════════════════════
    // PATH A: Amaksub fallback chain
    // ══════════════════════════════════════════════════════════════════════
    if (DEFAULT_PROVIDER === 'amaksub') {

      const { result, triedProviders, errors, stoppedReason } =
        await callWithFallback(providerRequestId, ph, sid, amt);

      const actualProvider       = result?.provider || triedProviders[triedProviders.length - 1];
      responsePayload.provider   = actualProvider;

      // ── All clearly failed → safe to refund ───────────────────────────
      if (!result) {
        if(settlementCentre.active()){await updateStatus(uid,reqId,'processing-api',{provider:actualProvider,provider_request_id:providerRequestId,fallback_chain_tried:triedProviders});return settlementCentre.pending(res,reqId);}
        await refund(uid, reqId, 'provider_failed', {
          note           : 'All providers failed',
          tried_providers: triedProviders,
          errors,
          stopped_reason : stoppedReason
        });

        return res.status(422).json({
          success: false,
          error  : {
            code   : 'provider_failed',
            message: 'All providers failed. Your funds have been refunded.'
          },
          order_id       : r.order_id,
          request_id     : reqId,
          tried_providers: triedProviders,
          ...(process.env.DEBUG_API === 'true' && { provider_errors: errors })
        });
      }

      const finalStatus = result.status;
      const isAmbiguous = result.ambiguous === true;

      // ── Success ────────────────────────────────────────────────────────
      if (finalStatus === 'success') {
        await updateStatus(uid, reqId, 'completed-api', {
          provider             : actualProvider,
          provider_request_id  : providerRequestId,
          provider_response    : result.raw,
          fallback_chain_tried : triedProviders,
          stopped_reason       : stoppedReason
        });
        return res.json(
          responders.completed('Airtime', sid.toUpperCase(), responsePayload)
        );
      }

      // ── Pending or Ambiguous → return 202, wait for webhook ───────────
      // DO NOT refund — airtime may already be on the way
      if (finalStatus === 'pending') {
        await updateStatus(uid, reqId, 'processing-api', {
          provider             : actualProvider,
          provider_request_id  : providerRequestId,
          provider_response    : result.raw,
          fallback_chain_tried : triedProviders,
          stopped_reason       : stoppedReason,
          ambiguous            : isAmbiguous
        });

        return res.status(202).json({
          ...responders.processing('Airtime', sid.toUpperCase(), responsePayload),
          // Extra context for ambiguous state
          ...(isAmbiguous && {
            note: `${actualProvider} response was unclear — your transaction is being verified. Final status via webhook.`
          })
        });
      }
    }

    // ══════════════════════════════════════════════════════════════════════
    // PATH B: Single provider (vtu1 / vtu2 / split)
    // ══════════════════════════════════════════════════════════════════════

    // ── Validate credentials ───────────────────────────────────────────────
    if (selectedProvider === PROVIDERS.VTU1 && !String(process.env.VTU_TOKEN || '').trim()) {
      await refund(uid, reqId, 'provider_not_configured', { provider: selectedProvider });
      return res.status(401).json({
        success: false,
        error  : { code: 'unauthorized', message: 'Missing VTU 1 API key' },
        order_id: r.order_id, provider: selectedProvider, request_id: reqId
      });
    }
    if (selectedProvider === PROVIDERS.VTU2 && !String(process.env.A247_API_KEY || '').trim()) {
      await refund(uid, reqId, 'provider_not_configured', { provider: selectedProvider });
      return res.status(401).json({
        success: false,
        error  : { code: 'unauthorized', message: 'Missing VTU 2 API key' },
        order_id: r.order_id, provider: selectedProvider, request_id: reqId
      });
    }

    // ── Call single provider ───────────────────────────────────────────────
    if(r.centreService)return serviceEngine.api(res,r,reqId,async()=> (selectedProvider===PROVIDERS.VTU1?await callVTU1(providerRequestId,ph,sid,amt):await callVTU2(providerRequestId,ph,sid,amt)).raw);
    let provResult;
    try {
      provResult = selectedProvider === PROVIDERS.VTU1
        ? await callVTU1(providerRequestId, ph, sid, amt)
        : await callVTU2(providerRequestId, ph, sid, amt);

      await logProviderAttempt(
        providerRequestId, selectedProvider,
        provResult.status, provResult.message, provResult.raw
      );

    } catch (e) {
      console.error(`[${selectedProvider}] Error:`, e.message);
      const pe = parseProviderError(e);

      // ── Safe 4xx error → refund ────────────────────────────────────────
      if (!settlementCentre.active()&&SAFE_FALLBACK_HTTP_CODES.has(e.httpStatus || pe.httpStatus)) {
        if(settlementCentre.active())return settlementCentre.pending(res,reqId);
        await refund(uid, reqId, 'provider_error', {
          provider            : selectedProvider,
          provider_request_id : providerRequestId,
          provider_error_code : pe.code,
          note                : 'Safe HTTP error — refunded'
        });
        return res.status(pe.httpStatus || 422).json({
          success: false,
          error  : { code: pe.code || 'provider_error', message: pe.displayMessage },
          order_id: r.order_id, provider: selectedProvider, request_id: reqId
        });
      }

      // ── Ambiguous error (timeout / 5xx) → mark pending, do NOT refund ─
      console.error(`[${selectedProvider}] AMBIGUOUS error — marking pending`);
      await updateStatus(uid, reqId, 'processing-api', {
        provider            : selectedProvider,
        provider_request_id : providerRequestId,
        note                : `Ambiguous error: ${e.message}`,
        ambiguous           : true
      });
      return res.status(202).json({
        ...responders.processing('Airtime', sid.toUpperCase(), responsePayload),
        note: `${selectedProvider} response unclear — your transaction is being verified. Final status via webhook.`
      });
    }

    // ── Handle pending: requery VTU1 only ─────────────────────────────────
    let outcome = provResult.status;
    if (outcome === 'pending' && selectedProvider === PROVIDERS.VTU1) {
      const rq = await requeryVTU1(providerRequestId, 3, 700);
      if (rq.status !== 'pending') {
        outcome = rq.status;
        if (rq.raw) provResult.raw = rq.raw;
      }
    }

    // ── Success ────────────────────────────────────────────────────────────
    if (outcome === 'success') {
      await updateStatus(uid, reqId, 'completed-api', {
        provider            : selectedProvider,
        provider_request_id : providerRequestId,
        provider_response   : provResult.raw
      });
      return res.json(
        responders.completed('Airtime', sid.toUpperCase(), responsePayload)
      );
    }

    // ── Clear fail → refund ────────────────────────────────────────────────
    if (outcome === 'failed') {
      if(settlementCentre.active())return settlementCentre.pending(res,reqId);
      await refund(uid, reqId, 'provider_failed', {
        provider            : selectedProvider,
        provider_request_id : providerRequestId,
        provider_response   : provResult.raw
      });
      return res.status(422).json({
        success: false,
        error  : { code: 'provider_failed', message: String(provResult.message || 'Provider declined') },
        order_id: r.order_id, provider: selectedProvider, request_id: reqId
      });
    }

    // ── Pending ────────────────────────────────────────────────────────────
    await updateStatus(uid, reqId, 'processing-api', {
      provider            : selectedProvider,
      provider_request_id : providerRequestId,
      provider_response   : provResult.raw
    });
    return res.status(202).json(
      responders.processing('Airtime', sid.toUpperCase(), responsePayload)
    );

  } catch (e) {
    console.error('[Airtime API] create error:', e);
    res.status(500).json({
      success: false,
      error  : { code: 'server_error', message: 'Server error' }
    });
  }
};
