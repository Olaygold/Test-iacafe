// /API/controllers/electricity.js
const crypto = require('crypto');
const { payReq, conflict } = require('../../../API/utils/errors');
const { createOrder, updateStatus, refund } = require('../../../API/controllers/_createOrder');
const responders = require('../../../API/utils/responders');
const autosync = require('../../../API/utils/provider_autosync');
const vtu = require('../../../API/utils/provider_vtu');
const { pool } = require('../../../db');

const SERVICE_MAP = new Map(
  Object.entries({
    'ikeja-electric': 'ikeja-electric',
    ikeja: 'ikeja-electric',
    ikedc: 'ikeja-electric',
    ie: 'ikeja-electric',
    'eko-electric': 'eko-electric',
    eko: 'eko-electric',
    ekedc: 'eko-electric',
    'kano-electric': 'kano-electric',
    kano: 'kano-electric',
    kedco: 'kano-electric',
    'portharcourt-electric': 'portharcourt-electric',
    portharcourt: 'portharcourt-electric',
    'port-harcourt': 'portharcourt-electric',
    phed: 'portharcourt-electric',
    ph: 'portharcourt-electric',
    'jos-electric': 'jos-electric',
    jos: 'jos-electric',
    jed: 'jos-electric',
    jedc: 'jos-electric',
    'ibadan-electric': 'ibadan-electric',
    ibadan: 'ibadan-electric',
    ibedc: 'ibadan-electric',
    'kaduna-electric': 'kaduna-electric',
    kaduna: 'kaduna-electric',
    kaedc: 'kaduna-electric',
    kaedco: 'kaduna-electric',
    'abuja-electric': 'abuja-electric',
    abuja: 'abuja-electric',
    aedc: 'abuja-electric',
    'enugu-electric': 'enugu-electric',
    enugu: 'enugu-electric',
    eedc: 'enugu-electric',
    'benin-electric': 'benin-electric',
    benin: 'benin-electric',
    bedc: 'benin-electric',
    'aba-electric': 'aba-electric',
    aba: 'aba-electric',
    aple: 'aba-electric',
    'yola-electric': 'yola-electric',
    yola: 'yola-electric',
    yedc: 'yola-electric',
  }),
);

const DISPLAY_NAMES = {
  'ikeja-electric': 'Ikeja (IKEDC)',
  'eko-electric': 'Eko (EKEDC)',
  'kano-electric': 'Kano (KEDCO)',
  'portharcourt-electric': 'Port Harcourt (PHED)',
  'jos-electric': 'Jos (JEDC)',
  'ibadan-electric': 'Ibadan (IBEDC)',
  'kaduna-electric': 'Kaduna (KAEDCO)',
  'abuja-electric': 'Abuja (AEDC)',
  'enugu-electric': 'Enugu (EEDC)',
  'benin-electric': 'Benin (BEDC)',
  'aba-electric': 'Aba Electric',
  'yola-electric': 'Yola (YEDC)',
};

const DISCO_DISCOUNTS = {
  'ikeja-electric': 0.7,
  'eko-electric': 0.7,
  'kano-electric': 0.7,
  'portharcourt-electric': 0.7,
  'jos-electric': 0.6,
  'ibadan-electric': 0.7,
  'kaduna-electric': 0.7,
  'abuja-electric': 0.7,
  'enugu-electric': 0.7,
  'benin-electric': 0.7,
  'aba-electric': 0.7,
  'yola-electric': 0.7,
  default: 0.7,
};

const REQUERY_INTERVAL_MS = 5 * 60 * 1000;
const MAX_REQUERY_ATTEMPTS = 288;
const DEFINITE_HTTP = new Set([400, 401, 402, 403, 404, 409, 422]);
const STATUS_WORD = /^(successful|success|failed|failure|pending|processing|ok|completed|true|false)$/i;
const TOKEN_KEYS = [
  'electricity_token',
  'token',
  'credit_token',
  'meter_token',
  'recharge_token',
  'vend_token',
  'power_token',
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isTruthy = (value) => /^(true|1|yes|on)$/i.test(String(value ?? '').trim());

function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) return req.input;
  return { ...req.query, ...req.params, ...req.body };
}
function normalizeService(value) {
  return (
    SERVICE_MAP.get(
      String(value ?? '')
        .toLowerCase()
        .trim()
        .replace(/[\s_]+/g, '-'),
    ) || null
  );
}
function normalizeMeterType(value) {
  const type = String(value ?? '')
    .toLowerCase()
    .trim();
  if (/^pre[-_]?paid$/.test(type)) return 'prepaid';
  if (/^post[-_]?paid$/.test(type)) return 'postpaid';
  return null;
}
function makeProviderRequestId(uid, requestId) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(['electricity', String(uid), String(requestId)]))
    .digest('hex')
    .slice(0, 20);
}
function sendError(res, status, code, message) {
  return res.status(status).json({ success: false, error: { code, message } });
}
function envValue(name) {
  let value = process.env[name];
  if (!value) return '';
  value = String(value).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    value = value.slice(1, -1).trim();
  return value;
}
function providerPin() {
  return envValue('AUTOSYNC_PIN') || envValue('AUTOSYNC_TRANSACTION_PIN');
}
function asMeta(meta) {
  if (!meta) return {};
  if (typeof meta === 'string') {
    try {
      return JSON.parse(meta);
    } catch {
      return {};
    }
  }
  return meta;
}
function cleanValue(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  return text && !/^(null|undefined)$/i.test(text) ? text : null;
}
function cleanToken(value) {
  const text = cleanValue(value);
  return !text || STATUS_WORD.test(text) ? null : text;
}
function cleanUnits(value) {
  const text = cleanValue(value);
  return !text || STATUS_WORD.test(text) || !Number.isFinite(Number.parseFloat(text)) ? null : text;
}
function formatToken(value) {
  const token = cleanToken(value);
  if (!token) return null;
  const digits = token.replace(/\D/g, '');
  return digits.length === 20 ? digits.replace(/(\d{4})(?=\d)/g, '$1 ').trim() : token;
}
function formatUnits(value) {
  const units = cleanUnits(value);
  return !units ? null : /kwh/i.test(units) ? units : `${units} kWh`;
}
function tokenDigits(value) {
  return String(cleanToken(value) || '').replace(/\D/g, '');
}
function sameHex(got, expected) {
  const a = Buffer.from(
    String(got || '')
      .trim()
      .toLowerCase(),
  );
  const b = Buffer.from(
    String(expected || '')
      .trim()
      .toLowerCase(),
  );
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}
function readBody(req) {
  let body = req.body;
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  return body && typeof body === 'object' ? body : {};
}
function normalizeStatus(value) {
  switch (
    String(value ?? '')
      .toLowerCase()
      .trim()
  ) {
    case 'completed-api':
    case 'completed':
    case 'complete':
    case 'delivered':
    case 'approved':
    case 'successful':
    case 'success':
      return 'success';
    case 'refunded-api':
    case 'refunded':
    case 'reversed':
      return 'refunded';
    case 'failed-api':
    case 'failed':
    case 'failure':
    case 'unsuccessful':
    case 'error':
    case 'declined':
    case 'rejected':
    case 'canceled':
    case 'cancelled':
      return 'failed';
    default:
      return 'processing';
  }
}
function mapProviderStatus(value) {
  const status = String(value ?? '')
    .toLowerCase()
    .trim();
  if (['success', 'successful', 'completed', 'complete', 'delivered', 'approved'].includes(status))
    return 'success';
  if (
    ['failed', 'failure', 'fail', 'declined', 'rejected', 'cancelled', 'canceled', 'refunded'].includes(
      status,
    )
  )
    return 'failed';
  return 'processing';
}
function readToken(source) {
  if (!source || typeof source !== 'object') return null;
  for (const key of TOKEN_KEYS) {
    const token = cleanToken(source[key]);
    if (token) return token;
  }
  return null;
}
function readUnits(source) {
  if (!source || typeof source !== 'object') return null;
  return cleanUnits(source.units) || cleanUnits(source.electricity_units) || cleanUnits(source.kwh);
}
function readPurchaseFields(raw) {
  const tx = raw?.data?.transaction || raw?.transaction || {};
  const data = raw?.data || {};
  return {
    token: readToken(raw) || readToken(data) || readToken(tx) || readToken(data.meta_data),
    units: readUnits(raw) || readUnits(data) || readUnits(tx),
    reference: cleanValue(raw?.provider_reference) || cleanValue(data.reference) || cleanValue(tx.reference),
    customerName:
      cleanValue(raw?.customerName) || cleanValue(tx.customer_name) || cleanValue(data.customer_name),
    customerAddress: cleanValue(tx.customer_address) || cleanValue(data.customer_address),
  };
}
function buildCustomerFields(meta, extras = {}) {
  const token = formatToken(extras.token ?? meta.token);
  const units = formatUnits(extras.units ?? meta.units);
  return {
    token,
    units,
    customer_name: extras.customerName || meta.customer_name || null,
    customer_address: extras.customerAddress || meta.customer_address || null,
    band: extras.band || meta.band || null,
    provider_reference: extras.reference || meta.provider_reference || null,
    extra: {
      service_name: DISPLAY_NAMES[meta.disco] || null,
      meter_number: meta.meter_number || null,
      meter_type: meta.meter_type || null,
      disco: meta.disco || null,
      token,
      units,
    },
  };
}
function readStoredOutcome(tx) {
  const meta = asMeta(tx.meta_data);
  const status = normalizeStatus(tx.status);
  return {
    status,
    token: status === 'success' ? formatToken(meta.token) : null,
    units: status === 'success' ? formatUnits(meta.units) : null,
    customerName: meta.customer_name ?? null,
  };
}
function isLegacyVtu(meta) {
  return meta.provider === 'vtu' && meta.settlement !== 'webhook' && meta.note !== 'upstream disabled';
}
function assertPurchaseConfig() {
  if (typeof autosync.assertElectricityPurchaseConfig === 'function')
    return autosync.assertElectricityPurchaseConfig();
  if (!envValue('AUTOSYNC_TOKEN') && !envValue('AUTOSYNC_API_KEY') && !envValue('AUTOSYNC_API_TOKEN')) {
    const error = new Error('provider is not configured');
    error.status = 503;
    throw error;
  }
  if (!providerPin()) {
    const error = new Error('provider pin is not configured');
    error.status = 503;
    throw error;
  }
}
async function submitPurchase(payload) {
  const caller =
    typeof autosync.purchaseElectricity === 'function' ? autosync.purchaseElectricity : autosync.electricity;
  if (typeof caller !== 'function') {
    const error = new Error('provider purchase method is missing');
    error.status = 500;
    throw error;
  }
  const raw = await caller({
    request_ref: payload.request_ref,
    request_id: payload.request_ref,
    customer_id: payload.customer_id,
    meter_number: payload.customer_id,
    service_id: payload.service_id,
    variation_id: payload.variation_id,
    type: payload.variation_id,
    amount: payload.amount,
  });
  return {
    status: mapProviderStatus(raw?.status || raw?.provider_status || raw?.data?.transaction?.status),
    ...readPurchaseFields(raw),
  };
}
function outcomeFromError(error) {
  const body = error?.body || {};
  const tx = body?.data?.transaction || body?.transaction;
  const fields = readPurchaseFields(body);
  if (tx?.status) return { status: mapProviderStatus(tx.status), ...fields };
  if (DEFINITE_HTTP.has(error?.status))
    return { status: 'failed', token: null, units: null, reference: null };
  return { status: 'processing', token: null, units: null, reference: fields.reference };
}
async function getLedgerLayout() {
  const { rows } = await pool.query(
    `SELECT attname AS column_name FROM pg_attribute WHERE attrelid = to_regclass('transactions') AND attnum > 0 AND NOT attisdropped`,
  );
  const columns = new Set(rows.map((row) => row.column_name));
  return {
    columns,
    refColumn: columns.has('request_id')
      ? 'request_id'
      : columns.has('transaction_ref')
        ? 'transaction_ref'
        : null,
  };
}
async function syncTokenToLedger(uid, requestId, { token, units, customerName } = {}, layout) {
  const safeToken = formatToken(token),
    safeUnits = formatUnits(units),
    safeName = cleanValue(customerName);
  if (!safeToken && safeUnits == null && !safeName) return;
  try {
    const { columns, refColumn } = layout || (await getLedgerLayout());
    if (!refColumn || !columns.has('uid')) return;
    const sets = [],
      values = [];
    const add = (column, value) => {
      if (value == null || value === '' || !columns.has(column)) return;
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };
    add('token', safeToken);
    add('units', safeUnits);
    add('customer_name', safeName);
    if (!sets.length) return;
    if (columns.has('updated_at')) sets.push('updated_at = NOW()');
    values.push(uid, requestId);
    await pool.query(
      `UPDATE transactions SET ${sets.join(', ')} WHERE uid = $${values.length - 1} AND ${refColumn} = $${values.length}`,
      values,
    );
  } catch (error) {
    console.error('[Electricity ledger sync]', error?.code || error?.name || 'Error');
  }
}
async function syncCompletedTokensToLedger() {
  try {
    const layout = await getLedgerLayout();
    if (!layout.refColumn || !layout.columns.has('uid') || !layout.columns.has('token')) return;
    const { rows } = await pool.query(
      `SELECT a.uid, a.request_id, a.meta_data->>'token' AS token, a.meta_data->>'units' AS units, a.meta_data->>'customer_name' AS customer_name
       FROM api_transactions a
       WHERE a.category = 'electricity'
         AND LOWER(a.status) IN ('completed-api', 'completed', 'success', 'successful')
         AND LOWER(BTRIM(COALESCE(a.meta_data->>'token', ''))) NOT IN ('', 'null', 'undefined', 'successful', 'success', 'failed', 'pending', 'processing', 'ok', 'completed')
         AND EXISTS (SELECT 1 FROM transactions t WHERE t.uid::text = a.uid::text AND t.${layout.refColumn}::text = a.request_id::text
           AND LOWER(BTRIM(COALESCE(t.token::text, ''))) IN ('', 'null', 'undefined', 'successful', 'success', 'failed', 'pending', 'ok', 'completed'))
       ORDER BY a.id ASC LIMIT 200`,
    );
    for (const row of rows) await syncTokenToLedger(row.uid, row.request_id, row, layout);
  } catch (error) {
    console.error('[Electricity token backfill]', error?.code || error?.name || 'Error');
  }
}

const LEGACY_TOKEN_KEYS = new Set([
  'electricitytoken',
  'token',
  'vendtoken',
  'vendingtoken',
  'metertoken',
  'credittoken',
  'rechargetoken',
  'stdtoken',
  'powertoken',
  'prepaidtoken',
]);
const LEGACY_UNIT_KEYS = new Set([
  'units',
  'electricityunits',
  'kwh',
  'vendunits',
  'creditunits',
  'energy',
  'unit',
]);
const LEGACY_SKIP_KEYS = new Set([
  'request',
  'requestdata',
  'requestbody',
  'headers',
  'authorization',
  'pin',
]);
function findLegacyField(obj, keys, parse, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 15) return null;
  const keyOf = (key) => key.toLowerCase().replace(/[_\s-]/g, '');
  for (const [key, value] of Object.entries(obj)) {
    if (keyOf(key) === 'pin' || !keys.has(keyOf(key))) continue;
    const parsed = parse(value);
    if (parsed !== null) return parsed;
  }
  for (const [key, value] of Object.entries(obj)) {
    if (LEGACY_SKIP_KEYS.has(keyOf(key))) continue;
    const nested = findLegacyField(value, keys, parse, depth + 1);
    if (nested !== null) return nested;
  }
  return null;
}
async function requeryVtu(providerRequestId) {
  try {
    const raw = await vtu.requery(providerRequestId);
    if (require('../vtu-check')(raw, providerRequestId) !== 'success') return { status: 'processing' };
    const data = raw?.data || {},
      meta = data.meta_data || {};
    return {
      status: normalizeStatus(data.status || raw?.status),
      token:
        findLegacyField(meta, LEGACY_TOKEN_KEYS, cleanToken) ??
        findLegacyField(raw, LEGACY_TOKEN_KEYS, cleanToken),
      units:
        findLegacyField(meta, LEGACY_UNIT_KEYS, cleanUnits) ??
        findLegacyField(raw, LEGACY_UNIT_KEYS, cleanUnits),
      customerName: cleanValue(meta.customer_name || data.customer_name || data.name),
      customerAddress: cleanValue(meta.customer_address || data.customer_address || data.address),
      band: cleanValue(meta.band || data.band),
    };
  } catch {
    return { status: 'processing' };
  }
}
async function reconcileLegacyVtu(tx, manual = false) {
  const { uid, request_id: requestId } = tx;
  const meta = asMeta(tx.meta_data);
  const saved = readStoredOutcome(tx);
  if (
    !isLegacyVtu(meta) ||
    !meta.provider_request_id ||
    saved.status === 'failed' ||
    saved.status === 'refunded'
  )
    return saved;
  const wasCompleted = saved.status === 'success';
  if (wasCompleted && (cleanToken(saved.token) || normalizeMeterType(meta.meter_type) === 'postpaid'))
    return saved;
  const result = await requeryVtu(meta.provider_request_id);
  if (result.status === 'success' && (!wasCompleted || result.token)) {
    const fields = buildCustomerFields(meta, result);
    await updateStatus(uid, requestId, 'completed-api', {
      ...meta,
      ...fields,
      ...(wasCompleted ? { recovered_token: true } : {}),
      ...(manual ? { requeried_manually: true } : {}),
      resolved_at: new Date().toISOString(),
    });
    if (!manual) await syncTokenToLedger(uid, requestId, fields);
    return {
      status: 'success',
      token: fields.token,
      units: fields.units,
      customerName: fields.customer_name,
    };
  }
  if (!wasCompleted && (result.status === 'failed' || result.status === 'refunded')) {
    await refund(uid, requestId, 'provider_failed', {
      provider_reference: meta.provider_reference || null,
      resolved_at: new Date().toISOString(),
    });
    return { ...saved, status: 'failed' };
  }
  if (!manual) {
    await pool.query(
      `UPDATE api_transactions SET requery_attempts = COALESCE(requery_attempts, 0) + 1, last_requery_at = NOW()
      WHERE uid = $1 AND request_id = $2 AND category = 'electricity' AND meta_data->>'provider' = 'vtu' AND COALESCE(meta_data->>'settlement', '') <> 'webhook'`,
      [uid, requestId],
    );
  }
  return saved;
}

const VTU_SUBMITTED_SQL = `meta_data->>'provider' = 'vtu' AND COALESCE(meta_data->>'settlement', '') <> 'webhook'
  AND BTRIM(COALESCE(meta_data->>'provider_request_id', '')) <> '' AND COALESCE(meta_data->>'note', '') <> 'upstream disabled'`;
let isApiWorkerRunning = false;
async function requeryLegacyRows(rows) {
  for (const tx of rows) {
    try {
      await reconcileLegacyVtu(tx);
    } catch (error) {
      console.error('[Electricity VTU requery]', error?.code || error?.name || 'Error');
    }
    await sleep(2000);
  }
}
async function runApiRequeryWorker() {
  if (isApiWorkerRunning) return;
  isApiWorkerRunning = true;
  try {
    const pending = await pool.query(
      `SELECT uid, request_id, status, meta_data FROM api_transactions
      WHERE category = 'electricity' AND ${VTU_SUBMITTED_SQL}
        AND (LOWER(status) LIKE '%processing%' OR LOWER(status) LIKE '%pending%' OR LOWER(status) IN ('initiated', 'queued'))
        AND COALESCE(requery_attempts, 0) < $1 ORDER BY created_at ASC LIMIT 100`,
      [MAX_REQUERY_ATTEMPTS],
    );
    await requeryLegacyRows(pending.rows);
    const missing = await pool.query(
      `SELECT uid, request_id, status, meta_data FROM api_transactions
      WHERE category = 'electricity' AND ${VTU_SUBMITTED_SQL}
        AND LOWER(status) IN ('completed-api', 'completed', 'success', 'successful')
        AND COALESCE(meta_data->>'meter_type', '') NOT IN ('postpaid', 'post-paid', 'post_paid')
        AND LOWER(BTRIM(COALESCE(meta_data->>'token', ''))) IN ('', 'null', 'undefined', 'successful', 'success', 'failed', 'pending', 'ok', 'completed')
        AND COALESCE(requery_attempts, 0) < $1 ORDER BY created_at DESC LIMIT 20`,
      [MAX_REQUERY_ATTEMPTS],
    );
    await requeryLegacyRows(missing.rows);
    await syncCompletedTokensToLedger();
    // Exhaustion is not proof of non-delivery. The centre escalates aged orders.
    await pool.query(
      `UPDATE api_transactions SET meta_data=meta_data||'{"review_reason":"verification_exhausted"}'::jsonb
      WHERE category='electricity' AND ${VTU_SUBMITTED_SQL}
        AND (LOWER(status) LIKE '%processing%' OR LOWER(status) LIKE '%pending%')
        AND COALESCE(requery_attempts,0)>=$1 AND NOT (meta_data ? 'review_reason')`,
      [MAX_REQUERY_ATTEMPTS],
    );
  } catch (error) {
    throw error;
  } finally {
    isApiWorkerRunning = false;
  }
}

exports.create = async (req, res) => {
  try {
    const input = getInput(req);
    const reqId = input.request_id || input.requestId || input.ref;
    const custId =
      input.customer_id ||
      input.customerId ||
      input.meter_number ||
      input.meterNumber ||
      input.meter ||
      input.meter_no;
    const serviceValue =
      input.service_id || input.serviceId || input.provider || input.disco || input.distribution;
    const varId =
      input.variation_id || input.variationId || input.meter_type || input.meterType || input.type;
    const amountValue = input.amount || input.amt || input.price;
    if (!reqId || !custId || !serviceValue || !varId || !amountValue)
      return sendError(res, 400, 'missing_fields', 'Missing required fields');
    const uid = req.api?.uid || req.user?.uid;
    if (!uid) return sendError(res, 401, 'unauthorized', 'No user');
    const sid = normalizeService(serviceValue);
    if (!sid) return sendError(res, 400, 'invalid_service_id', 'Invalid disco');
    const meterTypeValue = normalizeMeterType(varId);
    if (!meterTypeValue) return sendError(res, 400, 'invalid_variation_id', 'Invalid meter type');
    const amt = Number(amountValue);
    if (!Number.isFinite(amt) || amt < 100)
      return sendError(res, 400, 'invalid_field', 'Amount must be at least 100');
    if (amt > Number.MAX_SAFE_INTEGER) return sendError(res, 400, 'invalid_field', 'Amount is too large');
    const cleanMeterId = String(custId).trim().replace(/\D/g, '');
    if (!cleanMeterId) return sendError(res, 400, 'invalid_field', 'Meter number is required');

    const fulfillUpstream =
      isTruthy(process.env.FULFILL_UPSTREAM) || isTruthy(req.query?.force) || isTruthy(input.force);
    if (fulfillUpstream) {
      try {
        assertPurchaseConfig();
      } catch {
        return sendError(res, 401, 'unauthorized', 'Missing API key');
      }
      if (typeof autosync.validateElectricity === 'function') {
        try {
          await autosync.validateElectricity({
            meter_number: cleanMeterId,
            customer_id: cleanMeterId,
            service_id: sid,
            variation_id: meterTypeValue,
            type: meterTypeValue,
          });
        } catch (error) {
          const text = String(error?.message || '');
          if (error.status === 404 || /meter not found|invalid meter|customer not found/i.test(text))
            return sendError(
              res,
              400,
              'invalid_field',
              'Meter number not found. Please verify your meter number.',
            );
          if (error.status === 401 || error.status === 403)
            return sendError(res, 401, 'unauthorized', 'Missing API key');
        }
      }
    }

    const serviceName = DISPLAY_NAMES[sid];
    const discountPercent = sid === 'jos-electric' ? req.rates.api_jos : req.rates.api_power;
    const providerRequestId = makeProviderRequestId(uid, reqId);
    const orderMeta = {
      meter_number: cleanMeterId,
      meter_type: meterTypeValue,
      disco: sid,
      provider: 'vtu',
      settlement: 'webhook',
      provider_request_id: providerRequestId,
      discount_percent: discountPercent,
      note: fulfillUpstream ? 'Awaiting confirmation' : 'upstream disabled',
    };
    const order = await createOrder({
      uid,
      category: 'electricity',
      product_name: 'Electricity',
      service_id: sid,
      request_id: reqId,
      baseAmount: amt,
      customer_id: cleanMeterId,
      variation_id: meterTypeValue,
      discountPercent: discountPercent / 100,
      meta_data: orderMeta,
    });
    if (order.duplicate) return conflict(res);
    if (order.insuff) return payReq(res, 'insufficient_funds', 'Insufficient balance');
    const responseFields = () => ({
      order_id: order.order_id,
      amount: amt,
      amount_charged: Number(order.amount_charged).toFixed(2),
      discount: Number(order.discount).toFixed(2),
      request_id: reqId,
    });
    if (!fulfillUpstream) {
      await updateStatus(uid, reqId, 'processing-api', orderMeta);
      return res.status(202).json(responders.processing('Electricity', serviceName, responseFields()));
    }

    let purchase;
    try {
      purchase = await submitPurchase({
        request_ref: providerRequestId,
        customer_id: cleanMeterId,
        service_id: sid,
        variation_id: meterTypeValue,
        amount: amt,
      });
    } catch (error) {
      purchase = outcomeFromError(error);
    }
    const providerMeta = {
      ...orderMeta,
      provider_reference: purchase.reference || null,
      note: 'Awaiting confirmation',
    };
    const customerFields = buildCustomerFields(providerMeta, purchase);

    if (purchase.status === 'success') {
      await updateStatus(uid, reqId, 'completed-api', {
        ...providerMeta,
        ...customerFields,
        resolved_at: new Date().toISOString(),
      });
      await syncTokenToLedger(uid, reqId, customerFields);
      console.log('[Electricity customer webhook] queued', {
        request_id: reqId,
        status: 'completed-api',
        token: Boolean(customerFields.token),
      });
      return res.json(
        responders.completed('Electricity', serviceName, {
          ...responseFields(),
          customer_name: customerFields.customer_name,
          token: customerFields.token,
          units: customerFields.units,
        }),
      );
    }
    if (purchase.status === 'failed') {
      await refund(uid, reqId, 'provider_failed', {
        provider_reference: purchase.reference || null,
        resolved_at: new Date().toISOString(),
      });
      console.log('[Electricity customer webhook] queued', { request_id: reqId, status: 'refunded-api' });
      return sendError(
        res,
        422,
        'provider_failed',
        'The transaction could not be completed. Please try again.',
      );
    }
    await updateStatus(uid, reqId, 'processing-api', { ...providerMeta, ...customerFields });
    console.log('[Electricity customer webhook] queued', { request_id: reqId, status: 'processing-api' });
    return res.status(202).json(responders.processing('Electricity', serviceName, responseFields()));
  } catch (error) {
    console.error('[electricity.create]', error?.code || error?.name || 'Error');
    return sendError(res, 500, 'server_error', 'Server error');
  }
};

exports.requery = async (req, res) => {
  try {
    const input = getInput(req);
    const reqId = input.request_id || input.requestId || input.ref || req.params?.requestId;
    if (!reqId) return sendError(res, 400, 'missing_field', 'request_id required');
    const uid = req.api?.uid || req.user?.uid;
    if (!uid) return sendError(res, 401, 'unauthorized', 'No user');
    const { rows } = await pool.query(
      `SELECT uid, request_id, status, meta_data, amount_charged FROM api_transactions WHERE uid = $1 AND request_id = $2 AND category = 'electricity'`,
      [uid, reqId],
    );
    const tx = rows[0];
    if (!tx) return sendError(res, 404, 'not_found', 'Transaction not found');
    const meta = asMeta(tx.meta_data);
    const result = readStoredOutcome(tx);

    return res.json({
      success: true,
      data: {
        request_id: reqId,
        status: result.status,
        token: result.token,
        units: result.units,
        customer_name: result.customerName,
        amount_charged: Number(tx.amount_charged),
        message: result.token
          ? 'Token delivered'
          : result.status === 'processing'
            ? 'Still processing, check back soon'
            : 'No token available yet',
      },
    });
  } catch (error) {
    console.error('[electricity.requery]', error?.code || error?.name || 'Error');
    return sendError(res, 500, 'server_error', 'Server error');
  }
};

function webhookHashOk(body, reference) {
  const pin = providerPin();
  const got = cleanValue(body?.hash || body?.data?.hash);
  return (
    Boolean(pin && reference && got) &&
    sameHex(got, crypto.createHash('sha256').update(`${pin}:${reference}`).digest('hex'))
  );
}
async function findApiOrder(requestRef, reference) {
  if (requestRef) {
    const byProviderRef = await pool.query(
      `SELECT uid, request_id, status, meta_data FROM api_transactions WHERE category = 'electricity' AND meta_data->>'provider_request_id' = $1 LIMIT 1`,
      [requestRef],
    );
    if (byProviderRef.rows[0]) return byProviderRef.rows[0];
    const byRequest = await pool.query(
      `SELECT uid, request_id, status, meta_data FROM api_transactions WHERE category = 'electricity' AND request_id = $1 LIMIT 1`,
      [requestRef],
    );
    if (byRequest.rows[0]) return byRequest.rows[0];
  }
  if (!reference) return null;
  const byReference = await pool.query(
    `SELECT uid, request_id, status, meta_data FROM api_transactions WHERE category = 'electricity' AND meta_data->>'provider_reference' = $1 LIMIT 1`,
    [reference],
  );
  return byReference.rows[0] || null;
}
async function applyProviderNotice(body) {
  const tx = body?.transaction || body?.data?.transaction;
  const reference = cleanValue(tx?.reference);
  const requestRef = cleanValue(tx?.request_ref);
  if (!tx || !reference) return { updated: false, reason: 'bad_payload' };
  if (!webhookHashOk(body, reference)) return { updated: false, reason: 'bad_hash' };
  const status = mapProviderStatus(tx.status);
  if (status === 'processing') return { updated: false, reason: 'pending' };
  const row = await findApiOrder(requestRef, reference);
  if (!row) return { updated: false, reason: 'no_api_order' };

  const meta = asMeta(row.meta_data);
  const current = normalizeStatus(row.status);
  const fields = buildCustomerFields(meta, {
    token: readToken(tx) || meta.token,
    units: readUnits(tx) || meta.units,
    customerName: cleanValue(tx.customer_name),
    reference,
    band: cleanValue(tx.band),
  });
  if (status === 'success') {
    if (current === 'refunded')
      return { updated: false, reason: 'conflict_already_refunded', request_id: row.request_id };
    const changed =
      current !== 'success' ||
      tokenDigits(meta.token) !== tokenDigits(fields.token) ||
      cleanUnits(meta.units) !== cleanUnits(fields.units);
    if (!changed) return { updated: false, reason: 'already_success', request_id: row.request_id };
    await updateStatus(row.uid, row.request_id, 'completed-api', {
      ...meta,
      ...fields,
      provider: 'vtu',
      settlement: 'webhook',
      resolved_at: new Date().toISOString(),
    });
    await syncTokenToLedger(row.uid, row.request_id, fields);
    console.log('[Electricity customer webhook] queued', {
      request_id: row.request_id,
      status: 'completed-api',
      token: Boolean(fields.token),
    });
    return { updated: true, reason: 'updated_success', request_id: row.request_id };
  }
  if (current === 'refunded' || current === 'failed' || (current === 'success' && cleanToken(meta.token)))
    return { updated: false, reason: 'already_final', request_id: row.request_id };
  await refund(row.uid, row.request_id, 'provider_failed', {
    provider_reference: reference,
    resolved_at: new Date().toISOString(),
  });
  console.log('[Electricity customer webhook] queued', {
    request_id: row.request_id,
    status: 'refunded-api',
  });
  return { updated: true, reason: 'updated_refunded', request_id: row.request_id };
}

exports.webhook = async (req, res) => {
  try {
    const result = await applyProviderNotice(readBody(req));
    if (result.reason === 'bad_payload') return res.status(400).json({ success: false, ...result });
    if (result.reason === 'bad_hash') return res.status(401).json({ success: false, ...result });
    return res.json({ success: true, ...result });
  } catch (error) {
    console.error('[Electricity webhook]', error?.code || error?.name || 'Error');
    return res.status(500).json({ success: false, updated: false, reason: 'settlement_error' });
  }
};
exports.applyProviderNotice = applyProviderNotice;
require('../coordinator').register('power-api', REQUERY_INTERVAL_MS / 1000, runApiRequeryWorker);
