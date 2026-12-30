'use strict';
const { badRequest, payReq, conflict } = require('../utils/errors');
const { createOrder } = require('./_createOrder');
const responders = require('../utils/responders');
const air = require('../../lib/airDelivery');
// ─────────────────────────────────────────────────────────────────────────────
// PROVIDER SWITCH
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULT_PROVIDER = (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').toLowerCase().trim();

const PROVIDERS = {
  VTU2: 'VTU 2',
  AMAKSUB: 'VTU 3',
};

const isTruthy = (v) => /^(true|1|yes|on)$/i.test(String(v ?? '').trim());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normalizePhone(p) {
  if (!p) return '';
  let s = String(p).replace(/\s+/g, '');
  if (s.startsWith('+234')) s = '0' + s.slice(4);
  if (s.startsWith('234') && s.length >= 13) s = '0' + s.slice(3);
  return s;
}

function isPhoneValid(p) {
  return /^0[789][01]\d{8}$/.test(p);
}
function matchesNetwork(phone, sid) {
  const map = { mtn: ['0'], airtel: ['0'], glo: ['0'], '9mobile': ['0'] };
  return (map[sid] || []).some((pref) => phone.startsWith(pref));
}

function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) return req.input;
  return { ...req.query, ...req.params, ...req.body };
}

function normalizeNetwork(value) {
  if (!value) return null;
  const v = String(value).toLowerCase().trim();
  const numericMap = { 1: 'mtn', 2: 'airtel', 3: 'glo', 4: '9mobile' };
  if (numericMap[v]) return numericMap[v];
  const nameMap = {
    mtn: 'mtn',
    'mtn-ng': 'mtn',
    airtel: 'airtel',
    'airtel-ng': 'airtel',
    glo: 'glo',
    'glo-ng': 'glo',
    '9mobile': '9mobile',
    etisalat: '9mobile',
    '9mobile-ng': '9mobile',
  };
  return nameMap[v] || null;
}

function selectProvider(amount) {
  switch (DEFAULT_PROVIDER) {
    case 'amaksub':
      return PROVIDERS.AMAKSUB;
    case 'vtu2':
      return PROVIDERS.VTU2;
    case 'split':
    default:
      return PROVIDERS.VTU2;
  }
}

exports.create = async (req, res) => {
  if (!isTruthy(process.env.FULFILL_UPSTREAM)) return require('../../lib/unavailable')(req, res);
  try {
    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
      console.log('[Airtime API] provider mode:', DEFAULT_PROVIDER);
    }

    const {
      request_id,
      requestId,
      ref,
      phone,
      mobile,
      number,
      mobile_number,
      service_id,
      serviceId,
      network,
      network_id,
      amount,
      amt: amtInput,
      force,
    } = input;

    const reqId = request_id || requestId || ref;
    const phoneNumber = phone || mobile || number || mobile_number;
    const networkValue = service_id || serviceId || network || network_id;
    const amountValue = amount || amtInput;

    // ── Validate required fields ───────────────────────────────────────────
    const missing = [];
    if (!reqId) missing.push('request_id');
    if (!phoneNumber) missing.push('phone');
    if (!networkValue) missing.push('service_id');
    if (!amountValue) missing.push('amount');

    if (missing.length > 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_fields', message: `Required: ${missing.join(', ')}` },
        hint: 'Send via query string, JSON body, or form-data',
        example: {
          query: '/airtime?request_id=abc&phone=08012345678&service_id=mtn&amount=100',
          json: '{"request_id":"abc","phone":"08012345678","service_id":"mtn","amount":100}',
        },
      });
    }

    const uid = req.api?.uid || req.user?.uid;
    if (!uid) return badRequest(res, 'unauthorized', 'No user in request');

    // ── Normalize network ──────────────────────────────────────────────────
    const sid = normalizeNetwork(networkValue);
    if (!sid) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_service', message: 'Invalid service_id/network' },
        received: networkValue,
        valid_values: ['mtn', 'airtel', 'glo', '9mobile', '1', '2', '3', '4'],
      });
    }

    // ── Normalize & validate phone ─────────────────────────────────────────
    const ph = normalizePhone(phoneNumber);
    if (!isPhoneValid(ph)) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_field', message: 'Invalid phone number format' },
        received_phone: phoneNumber,
        normalized_phone: ph,
        hint: 'Use format: 08012345678 or 2348012345678',
      });
    }

    if (!matchesNetwork(ph, sid)) {
      return badRequest(res, 'invalid_service', 'Service ID must match phone network prefix');
    }

    // ── Validate amount ────────────────────────────────────────────────────
    const amt = Number(amountValue);
    const minAmt = 50;

    if (typeof reqId !== 'string' || !/^[a-zA-Z0-9_-]{1,50}$/.test(reqId))
      return badRequest(res, 'invalid_reference', 'Use 1–50 letters, digits, underscores or hyphens.');
    if (!Number.isSafeInteger(amt) || amt <= 0 || !/^\d+(\.0{1,2})?$/.test(String(amountValue))) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_field', message: 'Amount must be a positive number' },
        received: amountValue,
      });
    }
    if (amt < minAmt) {
      return res.status(400).json({
        success: false,
        error: { code: 'below_minimum_amount', message: `Minimum airtime amount is ₦${minAmt}` },
        received: amt,
        minimum: minAmt,
      });
    }
    if (amt > 50000) {
      return res.status(400).json({
        success: false,
        error: { code: 'above_maximum_amount', message: 'Maximum amount is ₦50,000' },
        received: amt,
        maximum: 50000,
      });
    }

    // ── Select provider & discount ─────────────────────────────────────────
    const selectedProvider = selectProvider(amt);
    if (!air.ready(selectedProvider)) return require('../../lib/unavailable')(req, res);
    const discountPercent = await require('../../lib/rates').get(
      require('../../db').pool,
      `airtime.api.${DEFAULT_PROVIDER === 'amaksub' ? 'amaksub' : '247'}.${sid}`,
    );
    const discountFactor = discountPercent / 100;
    const providerRequestId = air.reference();

    // ── Create order (deduct wallet) ───────────────────────────────────────
    const r = await createOrder({
      uid,
      request_id: reqId,
      category: 'airtime',
      product_name: 'Airtime',
      service_id: sid,
      baseAmount: amt,
      customer_id: ph,
      discountPercent: discountFactor,
      reserve: (c) =>
        air.reserve(c, {
          uid,
          channel: 'api',
          request: reqId,
          reference: providerRequestId,
          provider: selectedProvider,
        }),
      meta_data: {
        phone: ph,
        network: sid,
        discount_percent: discountPercent,
        provider: selectedProvider,
        provider_request_id: providerRequestId,
        ...(selectedProvider === PROVIDERS.AMAKSUB && { airtime_type: air.airType(sid) }),
      },
    });

    if (r.duplicate) return conflict(res);
    if (r.insuff) return payReq(res, 'insufficient_funds', 'Insufficient wallet balance');

    // ── Base response payload ──────────────────────────────────────────────
    const responsePayload = {
      order_id: r.order_id,
      phone: ph,
      amount: amt,
      discount: r.discount.toFixed(2),
      amount_charged: r.amount_charged.toFixed(2),
      initial_balance: r.balance_before.toFixed(2),
      final_balance: r.balance_after.toFixed(2),
      provider: selectedProvider,
      request_id: reqId,
    };

    const state = await air.send(require('../../db').pool, providerRequestId).catch(() => 'pending');
    if (state === 'success')
      return res.json(responders.completed('Airtime', sid.toUpperCase(), responsePayload));
    if (state === 'refunded')
      return res
        .status(422)
        .json({
          success: false,
          status: 'refunded-api',
          request_id: reqId,
          order_id: r.order_id,
          error: { code: 'refunded', message: 'Delivery failed. Wallet credited.' },
        });
    return res
      .status(202)
      .json({ ...responders.processing('Airtime', sid.toUpperCase(), responsePayload), code: 'pending' });
  } catch (e) {
    console.error('[Airtime API] create error:', e.code || e.name);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Server error' },
    });
  }
};
