// /API/utils/provider_amaksub.js
// Provider: 2FAST (2fast.com.ng)
'use strict';

let fetchFn = globalThis.fetch;
async function ensureFetch() {
  if (typeof fetchFn === 'function') return fetchFn;
  const mod = await import('node-fetch');
  fetchFn = mod.default;
  return fetchFn;
}

const AbortCtrl = globalThis.AbortController;
const DEBUG = String(process.env.DEVAPI_DEBUG || '').toLowerCase() === 'true';

// Auto-route to 2FAST API
let configuredBase = process.env.TWOFAST_BASE || process.env.AMAKSUB_BASE || 'https://2fast.com.ng/api';
if (configuredBase.includes('supabase.co')) {
  configuredBase = 'https://2fast.com.ng/api';
}
const TWOFAST_BASE = configuredBase.replace(/\/+$/, '');

const TWOFAST_API_KEY = (
  process.env.TWOFAST_API_KEY ||
  process.env.AMAKSUB_API_KEY ||
  process.env.AMAKSUB_CONTRACT_ID ||
  ''
).trim();
const DEFAULT_TIMEOUT_MS = parseInt(process.env.AMAKSUB_TIMEOUT_MS || '60000', 10);

function getApiKey() {
  if (!TWOFAST_API_KEY) throw new Error('2FAST API Key not configured');
  return TWOFAST_API_KEY;
}

function makeUpstreamError({ status, code, message, body, url, method, isTimeout, isNetwork, shouldRefund }) {
  const err = new Error(message);
  err.status = status;
  err.httpStatus = status; // Required by fallback router
  err.code = code;
  err.body = body;
  err.url = url;
  err.method = method;
  err.isTimeout = !!isTimeout;
  err.isNetwork = !!isNetwork;
  err.shouldRefund = !!shouldRefund;
  err.isUpstream = true;
  return err;
}

function isNetworkLevelError(e) {
  if (!e) return false;
  if (e.name === 'AbortError') return true;
  const code = e.code || e.cause?.code || '';
  return [
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'ECONNRESET',
    'EHOSTUNREACH',
    'EAI_AGAIN',
    'EPIPE',
    'ENETUNREACH',
  ].includes(code);
}

async function call2Fast(method, path, body, timeoutMs = DEFAULT_TIMEOUT_MS, envelope = false) {
  const f = await ensureFetch();
  const url = `${TWOFAST_BASE}/${String(path).replace(/^\/+/, '')}`;

  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: `Bearer ${getApiKey()}`,
    'User-Agent': 'devapi/2fast/1.0',
  };

  const controller = new (AbortCtrl || AbortController)();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    if (DEBUG) console.log('[2FAST Request]', method, path);

    res = await f(url, {
      method,
      headers,
      body: body && method !== 'GET' ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      ...(path === 'transaction-history' ? { redirect: 'error' } : {}),
    });
  } catch (e) {
    clearTimeout(timer);
    if (e?.name === 'AbortError') {
      throw makeUpstreamError({
        status: 408,
        code: 'UPSTREAM_TIMEOUT',
        message: 'Provider took too long to respond. Transaction will be processed manually.',
        body: null,
        url,
        method,
        isTimeout: true,
        isNetwork: true,
        shouldRefund: false,
      });
    }
    if (isNetworkLevelError(e)) {
      throw makeUpstreamError({
        status: 503,
        code: 'UPSTREAM_NETWORK',
        message: 'Could not reach provider.',
        body: null,
        url,
        method,
        isTimeout: false,
        isNetwork: true,
        shouldRefund: false,
      });
    }
    throw makeUpstreamError({
      status: 500,
      code: 'UPSTREAM_UNKNOWN',
      message: 'Unexpected provider connection error.',
      body: null,
      url,
      method,
      isTimeout: false,
      isNetwork: false,
      shouldRefund: false,
    });
  }

  const text = await res
    .text()
    .catch(() => '')
    .finally(() => clearTimeout(timer));
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }

  if (envelope && path === 'transaction-history') return { http: res.status, b: json };
  if (!res.ok) {
    console.error('[2FAST] HTTP', res.status);
    const is5xx = res.status >= 500;
    throw makeUpstreamError({
      status: res.status,
      code: is5xx ? 'UPSTREAM_SERVER_ERROR' : 'UPSTREAM_CLIENT_ERROR',
      message: json?.message || json?.msg || json?.error || `HTTP Status ${res.status}`,
      body: json,
      url,
      method,
      isTimeout: false,
      isNetwork: false,
      shouldRefund: !is5xx,
    });
  }
  return json ?? {};
}

// ─── AIRTIME ─────────────────────────────────────────────────
// Exactly matches 2FAST documentation
exports.airtime = async ({ networkId, amount, phoneNumber, reference, type }) => {
  const payload = {
    networkId: Number(networkId),
    phoneNumber: String(phoneNumber),
    amount: Number(amount),
    reference: String(reference),
  };

  // Attach type parameter (VTU, Share & Sell, BetaGist, SNS)
  if (type) {
    payload.type = String(type);
  }

  return call2Fast('POST', 'airtime', payload);
};

// ─── DATA ────────────────────────────────────────────────────
exports.data = async ({ networkId, planId, phoneNumber, reference }) => {
  return call2Fast('POST', 'data', {
    networkId: Number(networkId),
    planId: String(planId),
    phoneNumber: String(phoneNumber),
    reference: String(reference),
  });
};

// ─── AIRTIME TO CASH (3-step flow) ───────────────────────────

// Step 1: Request OTP
exports.a2cRequestOTP = async ({ networkId, phoneNumber }) => {
  return call2Fast('POST', 'Airtime-To-Cash', {
    step: 1,
    network: Number(networkId),
    networkId: Number(networkId),
    phone_number: String(phoneNumber),
    phoneNumber: String(phoneNumber),
    sender: String(phoneNumber),
  });
};

// Step 2: Verify OTP
exports.a2cVerifyOTP = async ({ networkId, phoneNumber, clientId, otp }) => {
  return call2Fast('POST', 'Airtime-To-Cash', {
    step: 2,
    network: Number(networkId),
    networkId: Number(networkId),
    phone_number: String(phoneNumber),
    phoneNumber: String(phoneNumber),
    sender: String(phoneNumber),
    otp: String(otp),
  });
};

// Step 3: Transfer
exports.a2cTransfer = async ({ networkId, phoneNumber, clientId, identifier, amount, pin, reference }) => {
  const activeIdentifier = identifier || clientId;
  const activePhone = phoneNumber;

  return call2Fast('POST', 'Airtime-To-Cash', {
    step: 3,
    network: Number(networkId),
    networkId: Number(networkId),
    identifier: String(activeIdentifier),
    clientId: String(activeIdentifier),
    sender: String(activePhone),
    phone_number: String(activePhone),
    phoneNumber: String(activePhone),
    amount: Number(amount),
    pin: String(pin),
    reference: String(reference),
  });
};

// ─── VERIFY TRANSACTION ──────────────────────────────────────
exports.verifyTransaction = async (reference, options) => {
  if (options?.envelope === true) {
    if (!/^https:\/\/2fast\.com\.ng\/api$/i.test(TWOFAST_BASE) || !TWOFAST_API_KEY)
      return { http: 0, transport: 'credentials_unavailable' };
    return call2Fast('POST', 'transaction-history', { reference: String(reference) }, 12000, true);
  }
  return call2Fast('POST', 'transaction-history', {
    reference: String(reference),
  });
};

exports._callAmaksub = call2Fast;
