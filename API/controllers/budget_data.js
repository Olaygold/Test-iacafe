const catalogue=require('../../server/plans/orders');

// /API/controllers/budget_data.js
//
// Budget Data API controller.
//
// ─────────────────────────────────────────────────────────────
// RESPONSE PHILOSOPHY
// ─────────────────────────────────────────────────────────────
// Every response (success, processing, failure) gives the user
// enough info to know WHAT happened and WHAT TO DO next —
// without leaking internal vendor/provider names, account
// balance issues, internal URLs/IPs, or API keys.
//
// Every error response includes:
//   - error.code        (machine-readable category)
//   - error.message     (clean user-facing message)
//   - error.details     (sanitized provider detail, if any)
//   - next_action       (what user should do: check_status, none, contact_support)
//   - data.refunded     (true/false)
//   - data.refunded_amount  (when applicable)
//   - request_id
//
// We NEVER tell users to "retry" because they reuse request_ids
// which would cause duplicate-conflict errors. Failed orders are
// already refunded — they create a NEW order with a NEW
// request_id at their own discretion.
// ─────────────────────────────────────────────────────────────
'use strict';

const crypto = require('crypto');

const { badRequest, payReq, conflict }           = require('../utils/errors');
const { createOrder, updateStatus, refund }      = require('./_createOrder');
const responders                                  = require('../utils/responders');
const {
  getProvider,
  listProviders,
  isProviderConfigured,
  mapNetwork,
} = require('../utils/provider_registry');
const { pool } = require('../../db');

// ══════════════════════════════════════════════════════════════
//  VENDOR / SENSITIVE-WORD BLACKLIST
//  Edit this list anytime to add new providers/brands you want
//  scrubbed from outgoing messages.
// ══════════════════════════════════════════════════════════════
const SANITIZE_VENDOR_NAMES = [
  // Add your specific vendor names here, e.g.:
  // 'exosupplier', 'vtpass', 'husmodata', 'simhost', 'datastation'
];

// Words that hint at YOUR account problems — must never leak
const INTERNAL_LEAK_KEYWORDS = [
  'insufficient balance', 'insufficient fund', 'insufficient funds',
  'low balance', 'low fund', 'low funds', 'low fuel',
  'wallet empty', 'top up', 'top-up', 'topup', 'recharge your',
  'no balance', 'zero balance', 'depleted', 'account balance',
  'api balance', 'reseller balance', 'merchant balance',
];

// ══════════════════════════════════════════════════════════════
//  HELPERS — INPUT
// ══════════════════════════════════════════════════════════════
function normalizeDigits(s) {
  return String(s || '').replace(/\D+/g, '');
}

function normalizePhone(raw) {
  const d = normalizeDigits(raw);
  if (d.startsWith('234') && (d.length === 13 || d.length === 14)) return d;
  if (d.length === 11 && d.startsWith('0')) return d;
  if (d.length === 10) return '0' + d;
  return d;
}

function isPhoneValid(p) {
  return /^\d{11,14}$/.test(p);
}

function maskPhone(p) {
  if (!p) return null;
  const s = String(p);
  if (s.length < 7) return s;
  return s.slice(0, 7) + '****';
}

const isTruthy = (v) => /^(true|1|yes|on)$/i.test(String(v ?? '').trim());

function makeProviderRequestId(uid, clientReqId, maxLen = 40) {
  const safeUid    = String(uid).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'u';
  const safeClient = String(clientReqId).replace(/[^a-zA-Z0-9]/g, '');
  const hash       = crypto
    .createHash('sha1')
    .update(`${uid}:${clientReqId}`)
    .digest('hex')
    .slice(0, 10);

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

// ══════════════════════════════════════════════════════════════
//  HELPERS — SANITIZATION
// ══════════════════════════════════════════════════════════════
function sanitizeProviderMessage(raw) {
  if (raw === null || raw === undefined) return null;

  let s = String(raw).trim();
  if (!s) return null;

  const lower = s.toLowerCase();
  for (const kw of INTERNAL_LEAK_KEYWORDS) {
    if (lower.includes(kw)) return null;
  }

  s = s.replace(/https?:\/\/\S+/gi, '');
  s = s.replace(/www\.\S+/gi, '');
  s = s.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '');
  s = s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '');
  s = s.replace(/\b(?:[0-9a-fA-F]{1,4}:){2,}[0-9a-fA-F]{1,4}\b/g, '');
  s = s.replace(/(?:[A-Za-z]:)?[\\\/](?:[\w\-\.]+[\\\/])+[\w\-\.]+/g, '');
  s = s.replace(/\b[A-Za-z0-9_-]{25,}\b/g, '');

  for (const v of SANITIZE_VENDOR_NAMES) {
    if (!v) continue;
    const re = new RegExp(`\\b${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    s = s.replace(re, '');
  }

  s = s.replace(/\b[A-Za-z0-9-]+\.(?:com|net|org|io|co|ng|africa|app)\b/gi, '');
  s = s.replace(/\b[A-Z][a-z]+(?:[A-Z][a-z]+)+\b/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[\s\-:,.;]+|[\s\-:,.;]+$/g, '');

  if (s.length > 200) s = s.slice(0, 197) + '...';
  if (s.length < 3) return null;

  return s;
}

function buildUserFacingError({ category, rawProviderMessage }) {
  const sanitized = sanitizeProviderMessage(rawProviderMessage);

  switch (category) {
    case 'service_unavailable':
      return { code: 'service_unavailable', message: 'This service is temporarily unavailable. Please try again in a few minutes.', details: null, next_action: 'none' };
    case 'phone_issue':
      return { code: 'phone_not_eligible', message: 'This phone number cannot receive this data plan.', details: sanitized, next_action: 'none' };
    case 'plan_issue':
      return { code: 'plan_unavailable', message: 'This data plan is currently unavailable. Try a different plan.', details: sanitized, next_action: 'none' };
    case 'validation':
      return { code: 'validation_error', message: sanitized || 'The provider rejected the request as invalid.', details: sanitized, next_action: 'none' };
    case 'rate_limited':
      return { code: 'rate_limited', message: 'Too many requests. Please slow down and try again shortly.', details: null, next_action: 'none' };
    case 'failed':
      return { code: 'order_failed', message: 'The provider could not complete this order.', details: sanitized, next_action: 'none' };
    case 'processing':
      return { code: 'processing', message: 'Your order is being processed. Check status shortly.', details: null, next_action: 'check_status' };
    default:
      return { code: 'unknown_error', message: 'We could not complete this order at the moment.', details: sanitized, next_action: 'none' };
  }
}

function classifyFailure({ httpStatus, providerMessage, providerCode, decisionReason }) {
  const msg = String(providerMessage || '').toLowerCase();

  if (httpStatus === 402) return 'service_unavailable';
  for (const kw of INTERNAL_LEAK_KEYWORDS) {
    if (msg.includes(kw)) return 'service_unavailable';
  }
  if (/\b(low\s*fuel|insufficient|wallet|topup|top-up|top up)\b/.test(msg)) return 'service_unavailable';
  if (httpStatus === 401 || httpStatus === 403) return 'service_unavailable';
  if (httpStatus === 429) return 'rate_limited';
  if (/\b(phone|msisdn|number|recipient|barred|invalid\s*number|wrong\s*number|not\s*registered)\b/.test(msg)) return 'phone_issue';
  if (/\b(plan|bundle|sku|product|out\s*of\s*stock|not\s*available|unavailable|discontinued|expired)\b/.test(msg)) return 'plan_issue';
  if (httpStatus === 400 || httpStatus === 422) return 'validation';
  if (decisionReason && decisionReason.includes('failed')) return 'failed';
  return 'failed';
}

// ══════════════════════════════════════════════════════════════
//  HELPERS — UPSTREAM ERROR EXTRACTION
// ══════════════════════════════════════════════════════════════
function extractProviderError(e) {
  let body = e?.body;
  let providerCode = null;
  let providerMessage = null;

  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { /* keep raw */ }
  }

  if (body && typeof body === 'object') {
    providerCode = body?.error?.code || body?.code || body?.error_code || null;
    providerMessage = body?.error?.message || body?.message || body?.msg || null;
  }

  if (!providerMessage && typeof e?.message === 'string') {
    providerMessage = e.message;
  }

  return { providerCode, providerMessage };
}

function mapUpstreamHttp(status) {
  const s = Number(status);
  switch (s) {
    case 400: return { http: 400, action: 'refund',     category: 'validation' };
    case 401: return { http: 503, action: 'refund',     category: 'service_unavailable' };
    case 402: return { http: 503, action: 'refund',     category: 'service_unavailable' };
    case 403: return { http: 503, action: 'refund',     category: 'service_unavailable' };
    case 404: return { http: 404, action: 'refund',     category: 'failed' };
    case 408: return { http: 202, action: 'processing', category: 'processing' };
    case 422: return { http: 422, action: 'refund',     category: 'validation' };
    case 429: return { http: 429, action: 'refund',     category: 'rate_limited' };
    default:
      if (s >= 500) return { http: 202, action: 'processing', category: 'processing' };
      if (s >= 400) return { http: 400, action: 'refund',     category: 'failed' };
      return              { http: 202, action: 'processing', category: 'processing' };
  }
}

// ══════════════════════════════════════════════════════════════
//  decideUpstream
// ══════════════════════════════════════════════════════════════
function decideUpstream(json, httpStatus) {
  httpStatus = Number(httpStatus) || 200;

  const decision=require('../../lib/dataOutcome')(json,httpStatus);
  return {decision,reason:'provider_status',message:String(json?.message||json?.status||decision)};
}

// ══════════════════════════════════════════════════════════════
//  CONSTANTS
// ══════════════════════════════════════════════════════════════
const serviceIdByNetwork   = { 1: 'mtn-budget', 2: 'glo-budget', 3: '9mobile-budget', 4: 'airtel-budget' };
const serviceNameByNetwork = { 1: 'MTN',        2: 'Glo',        3: '9mobile',         4: 'Airtel'        };

// ══════════════════════════════════════════════════════════════
//  RESPONSE BUILDERS
// ══════════════════════════════════════════════════════════════
function buildSuccessData(r, plan, ph, service_name, request_id) {
  return {
    order_id        : r.order_id,
    phone           : maskPhone(ph),
    data_plan       : plan.id,
    plan_name       : plan.name,
    network         : service_name,
    price           : Number(r.amount).toFixed(2),
    discount        : Number(r.discount).toFixed(2),
    amount_charged  : Number(r.amount_charged).toFixed(2),
    initial_balance : Number(r.balance_before).toFixed(2),
    final_balance   : Number(r.balance_after).toFixed(2),
    request_id,
  };
}

function buildFailedData(r, plan, ph, service_name, refunded = true) {
  return {
    order_id        : r.order_id,
    phone           : maskPhone(ph),
    data_plan       : plan?.id,
    plan_name       : plan?.name,
    network         : service_name,
    refunded,
    refunded_amount : refunded ? Number(r.amount_charged).toFixed(2) : '0.00',
  };
}

// ══════════════════════════════════════════════════════════════
//  GET /budget-data/providers
// ══════════════════════════════════════════════════════════════
exports.providers = async (req, res) => {
  try {
    const list = listProviders().map(name => {
      const p = getProvider(name);
      return {
        provider    : p.name,
        displayName : p.displayName,
        configured  : isProviderConfigured(name),
      };
    });
    return res.json({ success: true, providers: list });
  } catch (e) {
    console.error('[Budget Data] providers error:', e);
    return res.status(500).json({
      success : false,
      error   : { code: 'server_error', message: 'Server error' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
//  GET /budget-data/plans
// ══════════════════════════════════════════════════════════════
exports.plans = async (req, res) => {
  try {
    const input          = getInput(req);
    const networkId      = Number(input.network_id || input.network) || 1;
    const providerFilter = (input.provider || '').trim();

    if (!Number.isFinite(networkId) || networkId < 1 || networkId > 4) {
      return badRequest(res, 'invalid_field', 'Invalid network_id (1=MTN, 2=Glo, 3=9mobile, 4=Airtel)');
    }

    if (providerFilter && !getProvider(providerFilter)) {
      return badRequest(res, 'invalid_provider',
        `Unknown provider "${providerFilter}". Available: ${listProviders().join(', ')}`);
    }

    let query, params;
    if (providerFilter) {
      query = `
        SELECT id, network_id, data_plan, name,
               api_user_price, validity, data_type, network_name, provider${catalogue.extra()}
          FROM ${catalogue.relation()} t
         WHERE active = TRUE AND network_id = $1 AND provider = $2
         ORDER BY api_user_price ASC, name ASC`;
      params = [networkId, providerFilter];
    } else {
      query = `
        SELECT id, network_id, data_plan, name,
               api_user_price, validity, data_type, network_name, provider${catalogue.extra()}
          FROM ${catalogue.relation()} t
         WHERE active = TRUE AND network_id = $1
         ORDER BY provider ASC, api_user_price ASC, name ASC`;
      params = [networkId];
    }

    const plans=await pool.query(query,params);
    const rows=plans.rows.filter(catalogue.valid).filter(p=>isProviderConfigured(p.provider)&&Number(p.api_user_price)>0&&Number(p.api_user_price)<=200000);

    return res.json({
      success      : true,
      network_id   : networkId,
      network_name : serviceNameByNetwork[networkId] || 'Unknown',
      provider     : providerFilter || 'all',
      count        : rows.length,
      data         : rows.map(r => ({
        data_plan      : r.id,
        network_id     : r.network_id,
        name           : r.name,
        api_user_price : Number(r.api_user_price),
        validity       : r.validity,
        data_type      : r.data_type,
        network_name   : r.network_name,
        provider       : r.provider,
      })),
    });
  } catch (e) {
    console.error('[Budget Data] plans error:', e);
    return res.status(500).json({
      success : false,
      error   : { code: 'server_error', message: 'Server error' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
//  POST /budget-data
// ══════════════════════════════════════════════════════════════
exports.create = async (req, res) => {
  if(!isTruthy(process.env.FULFILL_UPSTREAM))return require('../../lib/unavailable')(req,res);
  try {
    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
      console.log('[Budget Data] Method:', req.method);

    }

    const { request_id, phone, bypass, force, bypass_validation } = input;
    const planId     = Number(input.data_plan || input.plan_id);
    const bypassFlag = bypass || bypass_validation;

    const missing = [];
    if (typeof request_id!=='string'||!request_id.trim()||request_id.length>128) missing.push('request_id');
    if (!phone)                                 missing.push('phone');
    if (!Number.isSafeInteger(planId) || planId < 1 || planId>2147483647) missing.push('data_plan');

    if (missing.length > 0) {
      return res.status(400).json({
        success : false,
        status  : 'rejected',
        error   : { code: 'missing_fields', message: `Required fields missing: ${missing.join(', ')}` },
        received : {
          request_id : request_id || null,
          phone      : phone ? maskPhone(normalizePhone(phone)) : null,
          data_plan  : input.data_plan || null,
        },
        hint        : 'Use GET /budget-data/plans to see available plans',
        next_action : 'none',
      });
    }

    const uid = req.user?.uid || req.api?.uid;
    if (!uid) {
      return res.status(401).json({
        success     : false,
        status      : 'rejected',
        error       : { code: 'unauthorized', message: 'Authentication required' },
        next_action : 'none',
      });
    }

    const ph = normalizePhone(phone);
    if (!isPhoneValid(ph)) {
      return res.status(400).json({
        success        : false,
        status         : 'rejected',
        error          : { code: 'invalid_field', message: 'Invalid phone number format' },
        received_phone : maskPhone(phone),
        hint           : 'Use format: 08012345678 or 2348012345678 (11–14 digits)',
        next_action    : 'none',
      });
    }

    const plan=await catalogue.lookup(pool,planId);
    if(!plan){
      return res.status(400).json({
        success     : false,
        status      : 'rejected',
        error       : { code: 'invalid_plan', message: 'Plan not found or inactive' },
        received    : { data_plan: planId },
        hint        : 'Use GET /budget-data/plans to see available plans',
        next_action : 'none',
      });
    }

    let managed;
    const providerName     = plan.provider;
    const providerPlanCode = plan.data_plan;
    const netId            = plan.network_id;

    const provider = getProvider(providerName);
    if (!provider || !isProviderConfigured(providerName)) {
      console.error(`[Budget Data] Provider "${providerName}" not in registry`);
      return res.status(503).json({
        success     : false,
        status      : 'rejected',
        error       : { code: 'service_unavailable', message: 'This service is temporarily unavailable. Please try again later.' },
        request_id,
        next_action : 'none',
      });
    }

    const amt = Number(plan.api_user_price);
    if(plan.managed&&((input.network_id!=null&&Number(input.network_id)!==netId)||(input.quoted_price!=null&&Number(input.quoted_price)!==amt)))return badRequest(res,'plan_changed','Refresh plans before submitting an order.');
    if (!Number.isFinite(amt) || amt <= 0) return badRequest(res, 'invalid_pricing', 'Plan price not available');
    if (amt > 200000)                      return badRequest(res, 'invalid_pricing', 'Plan price exceeds maximum allowed');

    const service_id        = serviceIdByNetwork[netId]   || 'mtn-budget';
    const service_name      = serviceNameByNetwork[netId] || 'MTN';
    const providerNetworkId = mapNetwork(providerName, netId);
    const providerRequestId = plan.managed?catalogue.ref():makeProviderRequestId(uid, request_id);

    const r = await createOrder({
      uid,
      category     : 'data',
      product_name : `Budget Data (${service_name})`,
      service_id,
      request_id,
      baseAmount   : amt,
      discountPercent:plan.managed?0:undefined,
      reserve:plan.managed?async(c,amount)=>{managed=await catalogue.reserve(c,{id:plan.id,channel:'api',uid,request:request_id,reference:providerRequestId,amount:Math.round(amount*100),provider:providerName,code:providerPlanCode,network:netId,phone:ph,bypass:Boolean(bypassFlag)})}:undefined,
      customer_id  : ph,
      meta_data    : {
        phone               : ph,
        network             : service_name.toLowerCase(),
        network_id          : netId,
        provider_network_id : providerNetworkId,
        plan_id             : plan.id,
        data_plan           : providerPlanCode,
        plan_name           : plan.name,
        provider            : providerName,
        provider_request_id : providerRequestId,
      },
    });

    if (r.duplicate) return conflict(res);
    if (r.insuff)    return payReq(res);

    const successData = buildSuccessData(r, plan, ph, service_name, request_id);

    if(managed){const result=await catalogue.send(managed);const ok=await catalogue.finish(pool,{uid,request:request_id,channel:'api',snapshot:managed},result);
     if(ok&&result.state==='delivered')return res.json({success:true,status:'completed',message:'Data delivered successfully.',request_id,data:successData,next_action:'none'});
     if(ok&&result.state==='refunded')return res.status(422).json({success:false,status:'failed',request_id,message:'Verified refund credited.',data:buildFailedData(r,plan,ph,service_name,true),next_action:'none'});
     return res.status(202).json({success:true,status:'processing',request_id,data:successData,message:'Check status. Do not resend.',next_action:'check_status'})}
    if (!isProviderConfigured(providerName)) {
      await refund(uid, request_id, 'provider_not_configured', { provider: providerName });
      return res.status(503).json({
        success     : false,
        status      : 'failed',
        message     : 'This service is temporarily unavailable. Your wallet has been refunded.',
        error       : { code: 'service_unavailable' },
        data        : buildFailedData(r, plan, ph, service_name, true),
        next_action : 'none',
        request_id,
      });
    }

    let upstream;
    let upstreamHttpStatus = 200;

    try {
      upstream = await provider.buyData({
        network    : providerNetworkId,
        phone      : ph,
        data_plan  : providerPlanCode,
        request_id : providerRequestId,
        bypass     : Boolean(bypassFlag),
      });

      if (process.env.DEBUG_API === 'true') {
        console.log(`[Budget Data] Upstream raw response:`, JSON.stringify(upstream, null, 2));
      }
    } catch (upstreamErr) {
      let errStatus = Number(
        upstreamErr?.status ||
        upstreamErr?.statusCode ||
        upstreamErr?.response?.status ||
        0
      );

      if (!errStatus || errStatus === 0) {
        const nodeCode = upstreamErr?.code || '';
        if      (nodeCode === 'ECONNREFUSED') errStatus = 503;
        else if (nodeCode === 'ETIMEDOUT')    errStatus = 408;
        else if (nodeCode === 'ENOTFOUND')    errStatus = 503;
        else if (nodeCode === 'ECONNRESET')   errStatus = 503;
        else                                  errStatus = 500;
      }
      upstreamHttpStatus = errStatus;

      const mapping = mapUpstreamHttp(upstreamHttpStatus);
      const { providerCode, providerMessage } = extractProviderError(upstreamErr);

      console.error(
        `[Budget Data] Upstream error | request_id=${request_id} | ` +
        `http=${upstreamHttpStatus} | code=${providerCode} | msg="${providerMessage}" | ` +
        `isTimeout=${!!upstreamErr?.isTimeout} | isNetwork=${!!upstreamErr?.isNetwork} | ` +
        `shouldRefund=${upstreamErr?.shouldRefund}`
      );

      const internalMeta = {
        provider               : providerName,
        provider_request_id    : providerRequestId,
        provider_error_code    : providerCode,
        provider_error_message : providerMessage,
        http_status            : upstreamHttpStatus,
        is_timeout             : !!upstreamErr?.isTimeout,
        is_network             : !!upstreamErr?.isNetwork,
      };

      // ── HARD OVERRIDE: if provider util says shouldRefund=false,
      //    NEVER refund. Order may have actually been placed upstream.
      //    Leave in processing for admin manual verification.
      const providerSaysNoRefund = upstreamErr?.isUpstream === true &&
                                   upstreamErr?.shouldRefund === false;

      if (providerSaysNoRefund) {
        await updateStatus(uid, request_id, 'processing-api', {
          ...internalMeta,
          note: upstreamErr?.isTimeout
            ? 'Upstream timeout — awaiting manual verification'
            : 'Upstream network/server error — awaiting manual verification',
        });

        return res.status(202).json({
          success     : true,
          status      : 'processing',
          message     : upstreamErr?.isTimeout
            ? 'Provider is taking longer than usual. Your order is being verified.'
            : 'Your order is being verified. Check status in a few minutes.',
          data        : successData,
          next_action : 'check_status',
          request_id,
        });
      }

      if (mapping.action === 'refund') {
        const category = classifyFailure({
          httpStatus      : upstreamHttpStatus,
          providerMessage,
          providerCode,
          decisionReason  : 'upstream_http_error',
        });

        const userErr = buildUserFacingError({
          category,
          rawProviderMessage : providerMessage,
        });

        await refund(uid, request_id, `upstream_${category}`, internalMeta);

        return res.status(mapping.http).json({
          success     : false,
          status      : 'failed',
          message     : userErr.message,
          error       : { code: userErr.code, details: userErr.details },
          data        : buildFailedData(r, plan, ph, service_name, true),
          next_action : userErr.next_action,
          request_id,
        });
      }

      await updateStatus(uid, request_id, 'processing-api', internalMeta);

      return res.status(202).json({
        success     : true,
        status      : 'processing',
        message     : 'Your order is being verified. Check status in a few minutes.',
        data        : successData,
        next_action : 'check_status',
        request_id,
      });
    }

    const { decision, reason, message: providerMsg } = decideUpstream(upstream, upstreamHttpStatus);

    console.log(
      `[Budget Data] Decision | request_id=${request_id} | decision=${decision} | ` +
      `reason=${reason} | msg="${providerMsg}"`
    );

    const internalMeta = {
      provider            : providerName,
      provider_request_id : providerRequestId,
      provider_response   : upstream,
      reason_code         : reason,
      provider_message    : providerMsg,
    };

    if (decision === 'SUCCESS') {
      await updateStatus(uid, request_id, 'completed-api', internalMeta);
      return res.status(200).json({
        success     : true,
        status      : 'completed',
        message     : 'Data delivered successfully.',
        data        : successData,
        next_action : 'none',
        request_id,
      });
    }

    if (decision === 'FAILED') {
      const category = classifyFailure({
        httpStatus      : upstreamHttpStatus,
        providerMessage : providerMsg,
        providerCode    : null,
        decisionReason  : reason,
      });

      const userErr = buildUserFacingError({
        category,
        rawProviderMessage : providerMsg,
      });

      await refund(uid, request_id, `upstream_${category}`, internalMeta);

      return res.status(422).json({
        success     : false,
        status      : 'failed',
        message     : userErr.message,
        error       : { code: userErr.code, details: userErr.details },
        data        : buildFailedData(r, plan, ph, service_name, true),
        next_action : userErr.next_action,
        request_id,
      });
    }

    await updateStatus(uid, request_id, 'processing-api', internalMeta);

    return res.status(202).json({
      success     : true,
      status      : 'processing',
      message     : 'Your order is being processed. Check status in a few minutes.',
      data        : successData,
      next_action : 'check_status',
      request_id,
    });

  } catch (e) {
    if(e.publicStatus)return res.status(409).json({success:false,status:'rejected',message:'Refresh plans.'});console.error('[Budget Data] Unhandled error in create:',e.code||e.name);
    return res.status(500).json({
      success     : false,
      status      : 'error',
      message     : 'An unexpected error occurred. Please contact support if this persists.',
      error       : { code: 'server_error' },
      next_action : 'contact_support',
    });
  }
};
