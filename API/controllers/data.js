const serviceEngine=require('../../server/settlement/services');
const settlementCentre=require('../../server/settlement/store');

// /API/controllers/data.js
const { badRequest, payReq, conflict } = require('../utils/errors');
const { createOrder, updateStatus, refund } = require('./_createOrder');
const responders = require('../utils/responders');
const vtu = require('../utils/provider_vtu');
const crypto = require('crypto');
const { parseProviderError } = require('../utils/provider_errors');

// Supported networks
const NETWORKS = new Set(['mtn', 'airtel', 'glo', '9mobile', 'smile']);

// Network mapping for flexible matching
const NETWORK_MAP = {
  'mtn': 'mtn',
  'mtn-ng': 'mtn',
  'mtn-data': 'mtn',
  'airtel': 'airtel',
  'airtel-ng': 'airtel',
  'airtel-data': 'airtel',
  'glo': 'glo',
  'glo-ng': 'glo',
  'glo-data': 'glo',
  '9mobile': '9mobile',
  'etisalat': '9mobile',
  '9mobile-ng': '9mobile',
  'smile': 'smile',
  'smile-ng': 'smile',
  // Numeric IDs
  '1': 'mtn',
  '2': 'glo',
  '3': '9mobile',
  '4': 'airtel',
  '5': 'smile'
};

function normalizePhone(p) {
  if (!p) return '';
  let s = String(p).replace(/\s+/g, '');
  if (s.startsWith('+234')) s = '0' + s.slice(4);
  if (s.startsWith('234') && s.length >= 13) s = '0' + s.slice(3);
  return s;
}

const isTruthy = (v) => /^(true|1|yes|on)$/i.test(String(v ?? '').trim());

function makeProviderRequestId(uid, clientReqId, maxLen = 40) {
  const safeUid = String(uid).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'u';
  const safeClient = String(clientReqId).replace(/[^a-zA-Z0-9]/g, '');
  const hash = crypto.createHash('sha1').update(`${uid}:${clientReqId}`).digest('hex').slice(0, 10);
  let out = `${safeUid}-${safeClient}-${hash}`.toLowerCase();
  if (out.length > maxLen) {
    const keep = Math.max(8, maxLen - (safeUid.length + 1 + hash.length + 1));
    out = `${safeUid}-${safeClient.slice(0, keep)}-${hash}`.toLowerCase();
  }
  return out;
}

function pickStatusFromVTU(resp) {
  const parts = [
    resp?.status, resp?.message, resp?.msg,
    resp?.data?.status, resp?.data?.Status, resp?.data?.message
  ].filter(Boolean).map(s => String(s).toLowerCase());
  if (parts.some(s => /delivered|success|completed|approved|successful/.test(s))) return 'success';
  if (parts.some(s => /fail|error|declin|reject|cancel/.test(s))) return 'failed';
  if (parts.some(s => /pending|process|queue|in[-_\s]?progress/.test(s))) return 'pending';
  return 'pending';
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function requeryUntilFinal(providerRequestId, tries = 3, baseDelay = 700) {
    if(settlementCentre.active())return {status:'pending',raw:null};
  for (let i = 0; i < tries; i++) {
    await sleep(baseDelay * Math.pow(2, i));
    try {
      const rq = await vtu.requery(providerRequestId);
      const status = pickStatusFromVTU(rq);
      if (status === 'success' || status === 'failed') return { status, raw: rq };
    } catch (_) {}
  }
  return { status: 'pending', raw: null };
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
      console.log('[Data] Request Method:', req.method);
      console.log('[Data] Content-Type:', req.headers['content-type']);
      console.log('[Data] req.input:', req.input);
      console.log('[Data] req.query:', req.query);
      console.log('[Data] req.body:', req.body);
      console.log('[Data] Merged input:', input);
    }

    // ✅ Extract parameters with fallback names
    const {
      request_id,
      requestId,          // Alternative camelCase
      ref,                // Alternative short name
      phone,
      mobile,             // Alternative name
      number,             // Alternative name
      mobile_number,      // Alternative name
      service_id,
      serviceId,          // Alternative camelCase
      network,            // Alternative name
      network_id,         // Alternative name
      variation_id,
      variationId,        // Alternative camelCase
      plan_id,            // Alternative name
      planId,             // Alternative camelCase
      data_plan,          // Alternative name
      dataPlan,           // Alternative camelCase
      force
    } = input;

    // Use fallbacks for each parameter
    const reqId = request_id || requestId || ref;
    const phoneNumber = phone || mobile || number || mobile_number;
    const networkValue = service_id || serviceId || network || network_id;
    const varId = variation_id || variationId || plan_id || planId || data_plan || dataPlan;

    // Validate required fields
    const missing = [];
    if (!reqId) missing.push('request_id');
    if (!phoneNumber) missing.push('phone');
    if (!networkValue) missing.push('service_id (or network)');
    if (!varId) missing.push('variation_id (or plan_id)');

    if (missing.length > 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'missing_fields',
          message: `Required: ${missing.join(', ')}`
        },
        received: {
          request_id: reqId || null,
          phone: phoneNumber || null,
          service_id: networkValue || null,
          variation_id: varId || null
        },
        hint: 'Send parameters via: query string (?key=value), JSON body, or form-data',
        example: {
          query: '/data?request_id=abc123&phone=08012345678&service_id=mtn&variation_id=mtn-50mb-daily',
          json: '{"request_id":"abc123","phone":"08012345678","service_id":"mtn","variation_id":"mtn-50mb-daily"}'
        },
        alternative_names: {
          phone: ['mobile', 'number', 'mobile_number'],
          service_id: ['network', 'network_id'],
          variation_id: ['plan_id', 'data_plan']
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
        valid_values: ['mtn', 'airtel', 'glo', '9mobile', 'smile'],
        numeric_ids: { '1': 'mtn', '2': 'glo', '3': '9mobile', '4': 'airtel', '5': 'smile' },
        hint: 'Service ID is case-insensitive'
      });
    }

    const ph = normalizePhone(phoneNumber);
    if (!/^\d{11,16}$/.test(ph)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_field',
          message: 'Invalid phone number format'
        },
        received_phone: phoneNumber,
        normalized_phone: ph,
        hint: 'Use format: 08012345678 or 2348012345678'
      });
    }

    // Clean variation_id
    const cleanVariationId = String(varId).trim();
    if (!cleanVariationId) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_field',
          message: 'Variation ID cannot be empty'
        },
        hint: 'Use GET /variations?product=data&service_id=mtn to see available plans'
      });
    }

    // Fetch plan price from VTU variations
    let price = null;
    let planName = cleanVariationId;
    try {
      const j = await vtu.variationsData(sid);
      const list = j?.data || j?.variations || j || [];
      const plan = Array.isArray(list) ? list.find(v => String(v.variation_id) === String(cleanVariationId)) : null;
      if (plan) {
        price = Number(plan.price ?? plan.amount ?? plan.api_price);
        planName = plan.data_plan || plan.name || planName;
      }
    } catch (_) {}

    if (!price || Number.isNaN(price) || price <= 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_variation_id',
          message: 'Invalid variation_id or price not found'
        },
        received: cleanVariationId,
        network: sid,
        hint: 'Use GET /variations?product=data&service_id=' + sid + ' to see available plans'
      });
    }

    const providerRequestId = makeProviderRequestId(uid, reqId);

    const r = await createOrder({
      centreService:!!serviceEngine.selected('api','data','vtu'),
      uid,
      category: 'data',
      product_name: 'Data',
      service_id: sid,
      request_id: reqId,
      baseAmount: Number(price), discountPercent:req.rates.api_standard/100,
      customer_id: ph,
      variation_id: cleanVariationId,
      meta_data: {
        network: sid.toUpperCase(),
        'data-plan': planName,
        phone: ph,
        variation_id: cleanVariationId,
        provider: 'vtu',
        provider_request_id: providerRequestId
      }
    });

    if (r.duplicate) return conflict(res);
    if (r.insuff) return payReq(res);

    // ✅ Check force from multiple sources
    const forceValue = force || input.force;
    const fulfillUpstream =
      isTruthy(process.env.FULFILL_UPSTREAM) ||
      isTruthy(req.query?.force) ||
      isTruthy(forceValue);

    if (!fulfillUpstream) {
      await updateStatus(uid, reqId, 'processing-api', { provider: 'vtu', note: 'upstream disabled' });
      return res.status(202).json(responders.processing('Data', sid.toUpperCase(), {
        order_id: r.order_id,
        phone: ph,
        network: sid.toUpperCase(),
        plan: planName,
        variation_id: cleanVariationId,
        quantity: 1,
        amount: Number(price).toFixed(2),
        amount_charged: r.amount_charged.toFixed(2),
        discount: r.discount.toFixed(2),
        initial_balance: r.balance_before.toFixed(2),
        final_balance: r.balance_after.toFixed(2),
        date_created: new Date(r.created_at).toISOString().replace('T', ' ').slice(0, 19),
        date_updated: new Date().toISOString().replace('T', ' ').slice(0, 19),
        request_id: reqId
      }));
    }

    // Check provider API key
    if (!String(process.env.VTU_TOKEN || '').trim()) {
      await refund(uid, reqId, 'provider_not_configured', { provider: 'vtu' });
      return res.status(401).json({
        success: false,
        error: {
          code: 'unauthorized',
          message: 'Invalid or missing provider API key',
          provider_status: 401
        },
        order_id: r.order_id,
        request_id: reqId
      });
    }

    // Call provider
    let provResp;
    try {
      if(r.centreService)return serviceEngine.api(res,r,reqId,()=>vtu.data({
        request_id: providerRequestId,
        phone: ph,
        service_id: sid,
        variation_id: cleanVariationId
      }));
      provResp = await vtu.data({
        request_id: providerRequestId,
        phone: ph,
        service_id: sid,
        variation_id: cleanVariationId
      });
    } catch (e) {
      console.error('[Data] Provider API error:', e.message);
      const pe = parseProviderError(e);
      if(settlementCentre.active())return settlementCentre.pending(res,reqId);
      await refund(uid, reqId, 'provider_error', {
        provider: 'vtu',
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

    // Interpret response
    let outcome = pickStatusFromVTU(provResp);
    if (outcome === 'pending') {
      const rq = await requeryUntilFinal(providerRequestId, 3, 700);
      if (rq.status !== 'pending') {
        outcome = rq.status;
        if (rq.raw) provResp = rq.raw;
      }
    }

    // Handle success
    if (outcome === 'success') {
      await updateStatus(uid, reqId, 'completed-api', {
        provider: 'vtu',
        provider_request_id: providerRequestId,
        provider_response: provResp
      });
      return res.json(responders.completed('Data', sid.toUpperCase(), {
        order_id: r.order_id,
        phone: ph,
        network: sid.toUpperCase(),
        plan: planName,
        variation_id: cleanVariationId,
        amount: Number(price).toFixed(2),
        amount_charged: r.amount_charged.toFixed(2),
        discount: r.discount.toFixed(2),
        initial_balance: r.balance_before.toFixed(2),
        final_balance: r.balance_after.toFixed(2),
        request_id: reqId
      }));
    }

    // Handle failure
    if (outcome === 'failed') {
      if(settlementCentre.active())return settlementCentre.pending(res,reqId);
      await refund(uid, reqId, 'provider_failed', {
        provider: 'vtu',
        provider_request_id: providerRequestId,
        provider_response: provResp
      });
      const msg = provResp?.message || provResp?.msg || provResp?.data?.message || 'Provider declined';
      return res.status(422).json({
        success: false,
        error: {
          code: 'provider_failed',
          message: String(msg)
        },
        order_id: r.order_id,
        request_id: reqId
      });
    }

    // Handle pending
    await updateStatus(uid, reqId, 'processing-api', {
      provider: 'vtu',
      provider_request_id: providerRequestId,
      provider_response: provResp
    });
    return res.status(202).json(responders.processing('Data', sid.toUpperCase(), {
      order_id: r.order_id,
      phone: ph,
      network: sid.toUpperCase(),
      plan: planName,
      variation_id: cleanVariationId,
      amount: Number(price).toFixed(2),
      amount_charged: r.amount_charged.toFixed(2),
      discount: r.discount.toFixed(2),
      initial_balance: r.balance_before.toFixed(2),
      final_balance: r.balance_after.toFixed(2),
      request_id: reqId
    }));

  } catch (e) {
    console.error('data.create', e);
    res.status(500).json({
      success: false,
      error: {
        code: 'server_error',
        message: 'Server error'
      }
    });
  }
};
