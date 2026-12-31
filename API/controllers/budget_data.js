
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
  const signals=[json?.status,json?.Status,json?.data?.status,json?.data?.Status].filter(x=>x!=null).map(x=>String(x).trim().toLowerCase());
  const caution=[json?.message,json?.msg,json?.response,json?.api_response,json?.data?.message,json?.data?.response].join(' ');
  if(!signals.length||/pending|timeout|timed out|processing|queue|duplicate|already|unknown|not found/i.test(caution)||signals.some(x=>/pending|processing|queued/.test(x))||signals.some(x=>/^(success|successful|delivered|approved|completed)$/.test(x))&&(signals.some(x=>!/^(success|successful|delivered|approved|completed|done|ok)$/.test(x))||/fail|reject|unsuccess|error|not delivered|refund/i.test(caution)||json?.error||json?.success===false||json?.data?.success===false||Number(json?.code)>=400))return {decision:'PROCESSING',reason:'verification_needed',message:'Verification pending'};
  const inner = String(json?.Status??json?.data?.status??json?.data?.Status??'').trim().toLowerCase();
  if ([102,202,408,409,429].includes(Number(json?.code)) || [202,408,409,429].includes(Number(httpStatus)) || /pending|processing|queued|duplicate|timeout/.test(inner) || (String(json?.status).toLowerCase()==='success'&&inner&&!['successful','success','completed','delivered','approved','done','ok'].includes(inner))) return {decision:'PROCESSING',reason:'provider_uncertain',message:'Verification pending'};
  httpStatus = Number(httpStatus) || 200;

  const rawStatus = String(json?.status || json?.Status || json?.data?.status || json?.data?.Status || '').trim();
  const rawMessage = String(json?.message || json?.msg || json?.Message || json?.data?.message || json?.data?.Message || json?.error?.message || '').trim();
  const rawCode = json?.code ?? json?.data?.code ?? json?.error?.code ?? null;
  const codeNum = Number(rawCode);
  const sLow = rawStatus.toLowerCase();
  const mLow = rawMessage.toLowerCase();

  if (httpStatus >= 500) return { decision: 'PROCESSING', reason: 'upstream_server_error', message: rawMessage || rawStatus || 'Provider server error' };
  if (httpStatus >= 400) return { decision: 'FAILED', reason: 'upstream_http_error', message: rawMessage || rawStatus || 'Provider rejected request' };

  const SUCCESS_STATUS = /^(success|successful|completed|delivered|approved|confirmed|done|ok|active|fulfilled|true|1)$/i;
  const FAILED_STATUS = /^(failed|failure|error|rejected|declined|invalid|cancelled|canceled|denied|blocked|expired|insufficient|false|0)$/i;
  const PROCESSING_STATUS = /^(pending|processing|process|queued|queue|in.progress|awaiting|verifying|initiated|submitted|ongoing|running|waiting)$/i;
  const SUCCESS_TEXT = /\b(delivered|successful|completed|approved|confirmed|purchased|activated|fulfilled|sent|success)\b/i;
  const FAILED_TEXT = /\b(failed|failure|error|rejected|declined|invalid|cancelled|canceled|denied|blocked|insufficient|low\s*balance|not\s*enough|wrong|bad\s*request|unauthorized|forbidden|not\s*found|mismatch|duplicate|already\s*processed|suspended|disabled|blacklisted|restricted)\b/i;
  const PROCESSING_TEXT = /\b(pending|processing|queued|in.progress|awaiting|verifying|initiated|submitted|ongoing|waiting)\b/i;

  if (SUCCESS_STATUS.test(sLow)) return { decision: 'SUCCESS', reason: 'status_success', message: rawMessage || rawStatus };
  if (FAILED_STATUS.test(sLow)) return { decision: 'FAILED', reason: 'status_failed', message: rawMessage || rawStatus };
  if (PROCESSING_STATUS.test(sLow)) return { decision: 'PROCESSING', reason: 'status_processing', message: rawMessage || rawStatus };

  if (SUCCESS_TEXT.test(mLow)) return { decision: 'SUCCESS', reason: 'message_success', message: rawMessage };
  if (FAILED_TEXT.test(mLow)) return { decision: 'FAILED', reason: 'message_failed', message: rawMessage };
  if (PROCESSING_TEXT.test(mLow)) return { decision: 'PROCESSING', reason: 'message_processing', message: rawMessage };

  if (Number.isFinite(codeNum)) {
    if (codeNum === 0) return { decision: 'FAILED', reason: 'code_zero', message: rawMessage || rawStatus };
    if (codeNum === 1) return { decision: 'SUCCESS', reason: 'code_one', message: rawMessage || rawStatus };
    if ([100, 102, 202].includes(codeNum)) return { decision: 'PROCESSING', reason: 'code_processing', message: rawMessage || rawStatus };
    if (codeNum >= 200 && codeNum < 300) return { decision: 'SUCCESS', reason: 'code_success', message: rawMessage || rawStatus };
    if (codeNum >= 400 && codeNum < 500) return { decision: 'FAILED', reason: 'code_client_error', message: rawMessage || rawStatus };
    if (codeNum >= 500) return { decision: 'PROCESSING', reason: 'code_server_error', message: rawMessage || rawStatus };
  }

  if (json?.success === true || json?.data?.success === true) return { decision: 'SUCCESS', reason: 'bool_success', message: rawMessage || rawStatus };
  if (json?.success === false || json?.data?.success === false) return { decision: 'FAILED', reason: 'bool_failed', message: rawMessage || rawStatus };

  console.warn('[Budget Data] decideUpstream uncertain — defaulting to PROCESSING', { httpStatus, rawStatus, rawMessage, rawCode });
  return { decision: 'PROCESSING', reason: 'uncertain', message: rawMessage || rawStatus || '' };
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
               api_user_price, validity, data_type, network_name, provider
          FROM api247_data_plans
         WHERE active = TRUE AND network_id = $1 AND provider = $2
         ORDER BY api_user_price ASC, name ASC`;
      params = [networkId, providerFilter];
    } else {
      query = `
        SELECT id, network_id, data_plan, name,
               api_user_price, validity, data_type, network_name, provider
          FROM api247_data_plans
         WHERE active = TRUE AND network_id = $1
         ORDER BY provider ASC, api_user_price ASC, name ASC`;
      params = [networkId];
    }

    const { rows } = await pool.query(query, params);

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
  try {
    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
      console.log('[Budget Data] Method:', req.method);
      console.log('[Budget Data] Merged input:', JSON.stringify(input, null, 2));
    }

    const { request_id, phone, bypass, force, bypass_validation } = input;
    const planId     = Number(input.data_plan || input.plan_id);
    const bypassFlag = bypass || bypass_validation;

    const missing = [];
    if (!request_id)                            missing.push('request_id');
    if (!phone)                                 missing.push('phone');
    if (!Number.isFinite(planId) || planId < 1) missing.push('data_plan');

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

    const planRes = await pool.query(
      `SELECT id, network_id, data_plan, name, api_user_price, provider_price, provider
         FROM api247_data_plans
        WHERE active = TRUE AND id = $1
        LIMIT 1`,
      [planId]
    );

    if (!planRes.rows.length) {
      return res.status(400).json({
        success     : false,
        status      : 'rejected',
        error       : { code: 'invalid_plan', message: 'Plan not found or inactive' },
        received    : { data_plan: planId },
        hint        : 'Use GET /budget-data/plans to see available plans',
        next_action : 'none',
      });
    }

    const plan             = planRes.rows[0];
    const providerName     = plan.provider;
    const providerPlanCode = plan.data_plan;
    const netId            = plan.network_id;

    const provider = getProvider(providerName);
    if (!provider) {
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
    if (!Number.isFinite(amt) || amt <= 0) return badRequest(res, 'invalid_pricing', 'Plan price not available');
    if (amt > 200000)                      return badRequest(res, 'invalid_pricing', 'Plan price exceeds maximum allowed');

    const service_id        = serviceIdByNetwork[netId]   || 'mtn-budget';
    const service_name      = serviceNameByNetwork[netId] || 'MTN';
    const providerNetworkId = mapNetwork(providerName, netId);
    const providerRequestId = makeProviderRequestId(uid, request_id);

    const r = await createOrder({
      uid,
      category     : 'data',
      product_name : `Budget Data (${service_name})`,
      service_id,
      request_id,
      baseAmount   : amt,
      customer_id  : ph,
      meta_data    : {
        phone               : ph,
        network             : service_name.toLowerCase(),
        network_id          : netId,
        provider_network_id : providerNetworkId,
        plan_id             : plan.id,
        data_plan           : providerPlanCode,
        plan_name           : plan.name,
        dispatch_cost       : plan.provider_price,
        provider            : providerName,
        provider_request_id : providerRequestId,
      },
    });

    if (r.duplicate) return conflict(res);
    if (r.insuff)    return payReq(res);

    const successData = buildSuccessData(r, plan, ph, service_name, request_id);

    const fulfillUpstream = isTruthy(process.env.FULFILL_UPSTREAM) || isTruthy(force);

    if (!fulfillUpstream) {
      await updateStatus(uid, request_id, 'processing-api', {
        provider : providerName,
        note     : 'upstream disabled — manual fulfillment required',
      });
      return res.status(202).json({
        success     : true,
        status      : 'processing',
        message     : 'Your order has been received and is being processed.',
        data        : successData,
        next_action : 'check_status',
        request_id,
      });
    }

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
      upstream = await require('../../server/dispatch/attempt').run('api','data',providerRequestId,providerName,()=>provider.buyData({
        network    : providerNetworkId,
        phone      : ph,
        data_plan  : providerPlanCode,
        request_id : providerRequestId,
        bypass     : Boolean(bypassFlag),
      }),plan.provider_price,service_name.toLowerCase());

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
      const providerSaysNoRefund = ![400,401,403,422].includes(upstreamHttpStatus)||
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

    const direct=require('../../server/dispatch/direct')(upstream,providerRequestId,ph);
    const { decision, reason, message: providerMsg } = providerName==='VTU 4'?decideUpstream(upstream, upstreamHttpStatus):{decision:({pending:'PROCESSING',success:'SUCCESS',failed:'FAILED'})[direct],reason:'direct_'+direct,message:upstream?.message||direct};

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
    console.error('[Budget Data] Unhandled error in create:', e);
    return res.status(500).json({
      success     : false,
      status      : 'error',
      message     : 'An unexpected error occurred. Please contact support if this persists.',
      error       : { code: 'server_error' },
      next_action : 'contact_support',
    });
  }
};
