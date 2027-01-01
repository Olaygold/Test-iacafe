const settlementCentre=require('../../server/settlement/store');

// /API/controllers/epins.js

const { badRequest, payReq, conflict } = require('../utils/errors');
const { createOrder, updateStatus, refund } = require('./_createOrder');
const responders = require('../utils/responders');
const a247 = require('../utils/provider_247');
const crypto = require('crypto');
const { parseProviderError } = require('../utils/provider_errors');

const isTruthy = (v) => /^(true|1|yes|on)$/i.test(String(v ?? '').trim());

// 2.5% discount for dev API (override via env: EPINS_DISCOUNT_PCT=2.5)
const EPINS_DISCOUNT_PERCENT = Number(process.env.EPINS_DISCOUNT_PCT ?? 2.5);
const EPINS_DISCOUNT_FACTOR = EPINS_DISCOUNT_PERCENT / 100;

// ✅ Hardcoded card name — always sent to provider on every request
const DEFAULT_CARD_NAME = 'IA CAFE';

// Allowed denominations
const DENOMS_ALLOWED = [100, 200, 500, 1000];

// Supported networks
const NETWORKS = new Set(['mtn', 'airtel', 'glo', '9mobile']);

// Network mapping for flexible matching
const NETWORK_MAP = {
  'mtn': 'mtn',
  'mtn-ng': 'mtn',
  'airtel': 'airtel',
  'airtel-ng': 'airtel',
  'glo': 'glo',
  'glo-ng': 'glo',
  '9mobile': '9mobile',
  'etisalat': '9mobile',
  '9mobile-ng': '9mobile',
  // Numeric IDs
  '1': 'mtn',
  '2': 'glo',
  '3': '9mobile',
  '4': 'airtel'
};

// 247 network ids
const NETWORK_IDS_247 = { mtn: 1, glo: 2, '9mobile': 3, airtel: 4 };

// 247 plan_type ids (includes ₦1000)
const PLAN_TYPES_247 = {
  mtn:      { 100: 1010, 200: 1011, 500: 1012, 1000: 1013 },
  glo:      { 100: 1020, 200: 1021, 500: 1022, 1000: 1023 },
  '9mobile':{ 100: 1030, 200: 1031, 500: 1032, 1000: 1033 },
  airtel:   { 100: 1040, 200: 1041, 500: 1042, 1000: 1043 }
};

// Provider-safe request_id so two users can't collide upstream
function makeProviderRequestId(uid, clientReqId, maxLen = 40) {
  const safeUid = String(uid).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'u';
  const safeClient = String(clientReqId).replace(/[^a-zA-Z0-9]/g, '');
  const hash = crypto.createHash('sha1')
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

function mapPlanType(sid, denom, planTypeInput) {
  const val = Number(planTypeInput);
  if (Number.isFinite(val) && val > 0) return val;
  return PLAN_TYPES_247[sid]?.[denom] || null;
}

function parseProviderPins(resp) {
  const pinsArr = String(resp?.pin || '').split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const serialsArr = String(resp?.serial || '').split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const out = [];
  for (let i = 0; i < pinsArr.length; i++) {
    out.push({
      pin: pinsArr[i],
      serial: serialsArr[i] || serialsArr[serialsArr.length - 1] || ''
    });
  }
  return out;
}

/**
 * Helper to get input from multiple sources
 */
function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) {
    return req.input;
  }
  return {
    ...req.query,
    ...req.params,
    ...req.body
  };
}

/**
 * Normalize network/service_id to standard format
 */
function normalizeNetwork(value) {
  if (!value) return null;
  const v = String(value).toLowerCase().trim();
  if (NETWORK_MAP[v]) return NETWORK_MAP[v];
  if (NETWORKS.has(v)) return v;
  return null;
}

exports.create = async (req, res) => {
  try {
    // ✅ Use getInput() to support all request formats
    const input = getInput(req);

    // Debug log
    if (process.env.DEBUG_API === 'true') {
      console.log('[ePINs] Request Method:', req.method);
      console.log('[ePINs] Content-Type:', req.headers['content-type']);
      console.log('[ePINs] req.input:', req.input);
      console.log('[ePINs] req.query:', req.query);
      console.log('[ePINs] req.body:', req.body);
      console.log('[ePINs] Merged input:', input);
    }

    // ✅ Extract parameters with fallback names
    const {
      request_id,
      requestId,          // Alternative camelCase
      ref,                // Alternative short name
      service_id,
      serviceId,          // Alternative camelCase
      network,            // Alternative name
      network_id,         // Alternative name
      value,
      denomination,       // Alternative name
      denom,              // Alternative short name
      amount,             // Alternative name (for single pin)
      quantity,
      qty,                // Alternative short name
      count,              // Alternative name
      plan_type,
      planType,           // Alternative camelCase
      plan,               // Alternative short name
      card_name,
      cardName,           // Alternative camelCase
      name                // Alternative short name
    } = input;

    // Use fallbacks for each parameter
    const reqId = request_id || requestId || ref;
    const networkValue = service_id || serviceId || network || network_id;
    const valueInput = value || denomination || denom || amount;
    const qtyInput = quantity || qty || count;
    const planTypeInput = plan_type || planType || plan;

    // ✅ ALWAYS use "IA CAFE" as card_name — ignore whatever user sends
    const cardNameInput = DEFAULT_CARD_NAME; // 'IA CAFE'

    // Validate required fields
    const missing = [];
    if (!reqId) missing.push('request_id');
    if (!networkValue) missing.push('service_id (or network)');
    if (!valueInput) missing.push('value (denomination)');
    if (!qtyInput) missing.push('quantity');

    if (missing.length > 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'missing_fields',
          message: `Required: ${missing.join(', ')}`
        },
        received: {
          request_id: reqId || null,
          service_id: networkValue || null,
          value: valueInput || null,
          quantity: qtyInput || null
        },
        hint: 'Send parameters via: query string (?key=value), JSON body, or form-data',
        example: {
          query: '/epins?request_id=abc123&service_id=mtn&value=100&quantity=5',
          json: '{"request_id":"abc123","service_id":"mtn","value":100,"quantity":5}'
        },
        alternative_names: {
          service_id: ['network', 'network_id'],
          value: ['denomination', 'denom', 'amount'],
          quantity: ['qty', 'count'],
          plan_type: ['planType', 'plan'],
          card_name: ['cardName', 'name']
        }
      });
    }

    const uid = req.api?.uid || req.user?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'unauthorized',
          message: 'No user in request'
        }
      });
    }

    // ✅ Normalize network using helper function
    const sid = normalizeNetwork(networkValue);
    if (!sid) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_service',
          message: 'Invalid service_id/network'
        },
        received: networkValue,
        valid_values: ['mtn', 'airtel', 'glo', '9mobile'],
        numeric_ids: { '1': 'mtn', '2': 'glo', '3': '9mobile', '4': 'airtel' },
        hint: 'Service ID is case-insensitive'
      });
    }

    // Validate denomination
    const denomValue = Number(valueInput);
    if (!DENOMS_ALLOWED.includes(denomValue)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_value',
          message: `Invalid denomination value`
        },
        received: valueInput,
        valid_values: DENOMS_ALLOWED,
        hint: `value must be one of: ${DENOMS_ALLOWED.join(', ')}`
      });
    }

    // Validate quantity
    const qtyValue = Number(qtyInput);
    if (Number.isNaN(qtyValue) || qtyValue < 1 || qtyValue > 200 || !Number.isInteger(qtyValue)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_quantity',
          message: 'Invalid quantity'
        },
        received: qtyInput,
        hint: 'quantity must be a whole number between 1 and 200'
      });
    }

    // Get network and plan type IDs
    const networkId = NETWORK_IDS_247[sid];
    const planTypeId = mapPlanType(sid, denomValue, planTypeInput);

    if (!networkId || !planTypeId) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_plan_type',
          message: `Invalid plan_type for ${sid.toUpperCase()} ₦${denomValue}`
        },
        received: {
          network: sid,
          value: denomValue,
          plan_type: planTypeInput || 'auto'
        },
        hint: 'plan_type is usually auto-detected from network and value. Only specify if you need a specific plan.'
      });
    }

    const price = denomValue * qtyValue;

    // Provider-safe id for upstream 'request-id'
    const providerRequestId = makeProviderRequestId(uid, reqId);

    // 1) Create internal order (debit-first)
    const r = await createOrder({
      uid,
      category: 'epins',
      product_name: 'ePINs',
      service_id: sid,
      request_id: reqId,
      baseAmount: price,
      customer_id: null,
      discountPercent: req.rates.api_recharge/100,
      meta_data: {
        denomination: denomValue,
        quantity: qtyValue,
        provider: 'VTU 2',
        provider_request_id: providerRequestId,
        plan_type: planTypeId,
        card_name: cardNameInput,  // ✅ Always 'IA CAFE'
        discount_percent: req.rates.api_recharge
      }
    });

    if (r.duplicate) return conflict(res);
    if (r.insuff) return payReq(res, 'insufficient_funds', 'Insufficient wallet balance');

    // 2) Ensure 247 API key exists
    const apiKey = String(
      process.env.A247_API_KEY || process.env.API_247_API_KEY || ''
    ).trim();

    if (!apiKey) {
      await refund(uid, reqId, 'provider_not_configured', {
        provider: '247api'
      });
      return res.status(401).json({
        success: false,
        error: {
          code: 'unauthorized',
          message: 'Invalid or missing 247 provider API key',
          provider_status: 401
        },
        order_id: r.order_id,
        request_id: reqId
      });
    }

    // 3) Call 247 API — ALWAYS call provider, ALWAYS send card_name as 'IA CAFE'
    let provResp;
    try {
      provResp = await a247.rechargeCard({
        network: networkId,
        plan_type: planTypeId,
        quantity: qtyValue,
        card_name: cardNameInput,  // ✅ Always 'IA CAFE'
        request_id: providerRequestId
      });
    } catch (e) {
      console.error('[ePINs] Provider API error:', e.message);
      const pe = parseProviderError(e);
      if(settlementCentre.active())return settlementCentre.pending(res,reqId);
      await refund(uid, reqId, 'provider_error', {
        provider: 'VTU2',
        provider_request_id: providerRequestId,
        provider_error_code: pe.code,
        provider_error_message: pe.displayMessage,
        provider_http_status: pe.httpStatus
      });
      return res.status(pe.httpStatus || 422).json({
        success: false,
        error: {
          code: pe.code || 'provider_error',
          message: pe.displayMessage,
          provider_status: pe.httpStatus || 422
        },
        order_id: r.order_id,
        request_id: reqId
      });
    }

    // 4) Interpret provider response
    const statusStr = String(
      provResp?.status || provResp?.Status || ''
    ).toLowerCase();

    if (statusStr !== 'success') {
      const msg =
        provResp?.message ||
        provResp?.msg ||
        provResp?.error ||
        'Provider declined';

      if(settlementCentre.active())return settlementCentre.pending(res,reqId);
      await refund(uid, reqId, 'provider_failed', {
        provider: '247api',
        provider_request_id: providerRequestId,
        provider_response: provResp
      });
      return res.status(422).json({
        success: false,
        error: {
          code: 'provider_failed',
          message: String(msg),
          provider_status: statusStr || null
        },
        order_id: r.order_id,
        request_id: reqId
      });
    }

    if(settlementCentre.active()){
      const entries=parseProviderPins(provResp);
      if(entries.length!==Number(qtyValue)||new Set(entries.map(x=>x.pin)).size!==entries.length||entries.some(x=>!x.serial)||new Set(entries.map(x=>x.serial)).size!==entries.length||(provResp['request-id']&&provResp['request-id']!==providerRequestId))return settlementCentre.pending(res,reqId);
    }
    // 5) Success – finalize order
    await updateStatus(uid, reqId, 'completed-api', {
      provider: '247api',
      provider_request_id: providerRequestId,
      provider_response: provResp
    });

    const pins = parseProviderPins(provResp);
    const load_pin = provResp?.load_pin || '';
    const check_balance = provResp?.check_balance || '';

    return res.json(
      responders.completed('ePINs', sid.toUpperCase(), {
        order_id: r.order_id,
        network: sid.toUpperCase(),
        value: denomValue,
        quantity: qtyValue,
        total_amount: price.toFixed(2),
        amount_charged: r.amount_charged.toFixed(2),
        discount: r.discount.toFixed(2),
        initial_balance: r.balance_before.toFixed(2),
        final_balance: r.balance_after.toFixed(2),
        request_id: reqId,
        card_name: cardNameInput,  // ✅ Always 'IA CAFE' in response
        pins,
        load_pin,
        check_balance
      })
    );

  } catch (e) {
    console.error('epins.create', e);
    return res.status(500).json({
      success: false,
      error: {
        code: 'server_error',
        message: 'Server error'
      }
    });
  }
};
