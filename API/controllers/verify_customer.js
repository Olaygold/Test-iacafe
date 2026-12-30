
// /API/controllers/verify_customer.js
const vtu = require('../utils/provider_vtu');
const autosync = require('../utils/provider_autosync');

const ELECTRICITY_MAP = new Map(Object.entries({
  ikeja: 'ikeja-electric',
  ikedc: 'ikeja-electric',
  eko: 'eko-electric',
  ekedc: 'eko-electric',
  abuja: 'abuja-electric',
  aedc: 'abuja-electric',
  kano: 'kano-electric',
  kedco: 'kano-electric',
  ph: 'portharcourt-electric',
  phed: 'portharcourt-electric',
  portharcourt: 'portharcourt-electric',
  ibadan: 'ibadan-electric',
  ibedc: 'ibadan-electric',
  enugu: 'enugu-electric',
  eedc: 'enugu-electric',
  benin: 'benin-electric',
  bedc: 'benin-electric',
  kaduna: 'kaduna-electric',
  kaedco: 'kaduna-electric',
  jos: 'jos-electric',
  jedc: 'jos-electric',
  yola: 'yola-electric',
  yedc: 'yola-electric',
  aba: 'aba-electric',
}));

const CABLE_MAP = new Map(Object.entries({
  dstv: 'dstv',
  'd-stv': 'dstv',
  gotv: 'gotv',
  'go-tv': 'gotv',
  startimes: 'startimes',
  'star-times': 'startimes',
  showmax: 'showmax',
  'show-max': 'showmax',
}));

const CABLE_NAMES = new Map(Object.entries({
  dstv: 'DStv',
  gotv: 'GOtv',
  startimes: 'StarTimes',
  showmax: 'Showmax',
}));

const BETTING_MAP = new Map([
  '1xBet', 'BangBet', 'Bet9ja', 'BetKing', 'BetLand', 'BetLion',
  'BetWay', 'CloudBet', 'LiveScoreBet', 'MerryBet', 'NaijaBet',
  'NairaBet', 'SupaBet',
].map((name) => [name.toLowerCase(), name]));

function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) {
    return req.input;
  }

  return { ...req.query, ...req.params, ...req.body };
}

function normalizeServiceId(value) {
  const sid = String(value).toLowerCase().trim();

  return ELECTRICITY_MAP.get(sid)
    || CABLE_MAP.get(sid)
    || BETTING_MAP.get(sid)
    || sid;
}

function getServiceType(serviceId) {
  const sid = serviceId.toLowerCase();

  if (sid.includes('electric') || ELECTRICITY_MAP.has(sid)) return 'electricity';
  if (CABLE_MAP.has(sid)) return 'cable';
  if (BETTING_MAP.has(sid)) return 'betting';

  return 'unknown';
}

function normalizeMeterType(value) {
  if (!value) return null;

  const type = String(value).toLowerCase().trim();

  if (type === 'pre-paid' || type === 'pre_paid') return 'prepaid';
  if (type === 'post-paid' || type === 'post_paid') return 'postpaid';

  return type;
}

function formatServiceName(serviceId) {
  const sid = serviceId.toLowerCase();

  if (CABLE_NAMES.has(sid)) return CABLE_NAMES.get(sid);

  if (sid.includes('electric')) {
    const area = sid.split('-')[0];
    return `${area.charAt(0).toUpperCase()}${area.slice(1)} Electric`;
  }

  return BETTING_MAP.get(sid) || serviceId;
}

// POST /verify-customer
exports.verify = async (req, res) => {
  try {
    const input = getInput(req);

    const custId =
      input.customer_id || input.customerId ||
      input.meter_number || input.meterNumber || input.meter ||
      input.smartcard || input.smart_card || input.smartCard ||
      input.iuc || input.iuc_number || input.decoder_number ||
      input.account_id || input.user_id;

    const serviceValue =
      input.service_id || input.serviceId || input.service ||
      input.provider || input.disco || input.type;

    const varId =
      input.variation_id || input.variationId ||
      input.meter_type || input.meterType || input.variation;

    if (!custId) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'missing_fields',
          message: 'customer_id is required',
        },
        hint: 'Provide the customer identifier (meter number, smartcard, account ID, etc.)',
        alternative_names: {
          electricity: ['customer_id', 'meter_number', 'meter'],
          cable: ['customer_id', 'smartcard', 'smart_card', 'iuc', 'decoder_number'],
          betting: ['customer_id', 'account_id', 'user_id'],
        },
      });
    }

    if (!serviceValue) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'missing_fields',
          message: 'service_id is required',
        },
        hint: 'Provide the service/provider to verify against',
        example: {
          electricity: 'ikeja-electric, eko-electric, abuja-electric',
          cable: 'dstv, gotv, startimes',
          betting: 'Bet9ja, BetKing, 1xBet',
        },
        alternative_names: ['service_id', 'serviceId', 'service', 'provider', 'disco'],
      });
    }

    const sid = normalizeServiceId(serviceValue);
    const serviceType = getServiceType(sid);
    const isElectricity = serviceType === 'electricity';

    if (isElectricity && !varId) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'missing_fields',
          message: 'variation_id is required for electricity verification',
        },
        service_type: 'electricity',
        hint: 'Specify meter type: prepaid or postpaid',
        valid_values: ['prepaid', 'postpaid'],
        alternative_names: ['variation_id', 'variationId', 'meter_type', 'meterType', 'variation'],
      });
    }

    const normalizedVarId = normalizeMeterType(varId);

    if (isElectricity && !['prepaid', 'postpaid'].includes(normalizedVarId)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_variation_id',
          message: 'Invalid meter type for electricity',
        },
        received: varId,
        valid_values: ['prepaid', 'postpaid'],
        hint: 'Use "prepaid" or "postpaid"',
      });
    }

    const cleanCustomerId = String(custId).trim();

    if (cleanCustomerId.length < 3) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_field',
          message: 'customer_id is too short',
        },
        received: custId,
        hint: 'Customer ID should be at least 3 characters',
      });
    }

    const verifyPayload = {
      customer_id: cleanCustomerId,
      service_id: sid,
    };

    if (normalizedVarId) {
      verifyPayload.variation_id = normalizedVarId;
    }

    try {
      // The AutoSync adapter translates the payload and rejects invalid meters.
      const result = isElectricity
        ? await autosync.verifyElectricity(verifyPayload)
        : await vtu.verifyCustomer(verifyPayload);

      const customerData = result?.data || result?.customer || result || {};
      const serviceName = formatServiceName(sid);

      return res.json({
        success: true,
        code: 'success',
        message: `${serviceName} customer verified`,
        service_type: serviceType,
        service_id: sid,
        service_name: serviceName,
        variation_id: normalizedVarId || undefined,
        data: {
          customer_id: cleanCustomerId,
          customer_name: customerData.name || customerData.customer_name || customerData.Customer_Name || null,
          customer_address: customerData.address || customerData.customer_address || customerData.Address || null,
          customer_phone: customerData.phone || customerData.customer_phone || null,
          meter_number: customerData.meter_number || customerData.Meter_Number || cleanCustomerId,
          meter_type: normalizedVarId || customerData.meter_type || null,
          outstanding_balance: isElectricity
            ? (customerData.outstanding_amount ?? null)
            : (customerData.outstanding || customerData.outstanding_balance || null),
          due_date: customerData.due_date || customerData.dueDate || null,
          extra: customerData,
        },
      });
    } catch (error) {
      const status = error?.status;
      const message = error?.body?.message || error?.message;

      // Don't log customer identifiers, request bodies, or upstream bodies.
      console.error('[Verify] Provider error:', {
        provider: isElectricity ? 'autosync' : 'vtu',
        status: status ?? null,
      });

      if (status === 401) {
        return res.status(502).json({
          success: false,
          error: {
            code: 'upstream_unauthorized',
            message: 'Provider authentication failed',
          },
          hint: isElectricity
            ? 'Contact admin - check the server AUTOSYNC_TOKEN'
            : 'Contact admin - check the server VTU_TOKEN or IP whitelist',
          service_id: sid,
        });
      }

      if (status === 404 || String(message || '').toLowerCase().includes('not found')) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'customer_not_found',
            message: 'Customer not found with provided details',
          },
          customer_id: cleanCustomerId,
          service_id: sid,
          variation_id: normalizedVarId || undefined,
          hint: 'Check the customer ID and try again',
        });
      }

      if (status === 400 || status === 422) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'validation_error',
            message: message || 'Invalid request',
          },
          customer_id: cleanCustomerId,
          service_id: sid,
        });
      }

      return res.status(502).json({
        success: false,
        error: {
          code: 'upstream_error',
          message: isElectricity
            ? 'Electricity verification is temporarily unavailable'
            : (message || 'Upstream error'),
        },
        customer_id: cleanCustomerId,
        service_id: sid,
      });
    }
  } catch (error) {
    console.error('[Verify] Unexpected error:', error?.name || 'Error');

    return res.status(500).json({
      success: false,
      error: {
        code: 'server_error',
        message: 'Server error',
      },
    });
  }
};

// GET /verify — keep the existing alias.
exports.verifyGet = exports.verify;
