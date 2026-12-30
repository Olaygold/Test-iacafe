
// /API/utils/provider_247.js
//
// Provider: 247api.com.ng (Token auth)
//
// ─────────────────────────────────────────────────────────────
// HANDLING TIMEOUTS / ABORTS / NETWORK FAILURES
// ─────────────────────────────────────────────────────────────
// 247API has no public order-status-by-request-id endpoint, so
// we CANNOT verify whether an order went through after a
// timeout. Therefore:
//
//   - Timeouts, network errors, and 5xx server errors are
//     thrown with shouldRefund=false. The controller MUST
//     leave the order in 'processing-api' and let admin
//     verify/refund manually via the admin panel.
//
//   - 4xx errors (with a response body) ARE thrown with
//     shouldRefund=true — those are validation issues that
//     prove the order did not go through.
//
// This prevents the worst case: a user being refunded even
// though they actually received their data.
// ─────────────────────────────────────────────────────────────
'use strict';

// ─── Fetch (lazy-load node-fetch if globalThis.fetch missing) ─
let fetchFn = globalThis.fetch;
async function ensureFetch() {
  if (typeof fetchFn === 'function') return fetchFn;
  const mod = await import('node-fetch');
  fetchFn = mod.default;
  return fetchFn;
}

// AbortController (Node 16+ has it globally)
const AbortCtrl = globalThis.AbortController;

const DEBUG = String(process.env.DEVAPI_DEBUG || '').toLowerCase() === 'true';

const A247_BASE = (process.env.A247_BASE || 'https://247api.com.ng').replace(/\/+$/, '');

const A247_API_KEY = (process.env.A247_API_KEY || process.env.API_247_API_KEY || '').trim();

// Default 60s — data/airtime providers often take 20-45s legitimately.
// Was 20s before which caused frequent aborts.
const DEFAULT_TIMEOUT_MS = parseInt(process.env.A247_TIMEOUT_MS || '60000', 10);

function getAuthHeader() {
  if (!A247_API_KEY) throw new Error('A247_API_KEY not set');
  return `Token ${A247_API_KEY}`;
}

/**
 * Build a structured upstream error that controllers can read.
 *
 * Fields:
 *   .status        HTTP status (synthetic 408/503/500 for network errors)
 *   .code          machine-readable: UPSTREAM_TIMEOUT / UPSTREAM_NETWORK /
 *                  UPSTREAM_SERVER_ERROR / UPSTREAM_CLIENT_ERROR / UPSTREAM_UNKNOWN
 *   .message       user-safe message
 *   .body          raw provider body (for logging only)
 *   .url, .method  for logging only
 *   .isTimeout     boolean
 *   .isNetwork     boolean
 *   .shouldRefund  HARD recommendation to the controller:
 *                    false → leave order in processing, do NOT refund
 *                    true  → safe to refund (provider rejected the request)
 */
function makeUpstreamError({ status, code, message, body, url, method, isTimeout, isNetwork, shouldRefund }) {
  const err = new Error(message);
  err.status       = status;
  err.code         = code;
  err.body         = body;
  err.url          = url;
  err.method       = method;
  err.isTimeout    = !!isTimeout;
  err.isNetwork    = !!isNetwork;
  err.shouldRefund = !!shouldRefund;
  err.isUpstream   = true;     // marker so controllers can identify these
  return err;
}

/**
 * Detect network-level errors that mean "we never got a real HTTP response".
 * These must NOT trigger refunds — the order may have arrived at the provider.
 */
function isNetworkLevelError(e) {
  if (!e) return false;
  if (e.name === 'AbortError') return true;
  const code = e.code || e.cause?.code || '';
  return [
    'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND',
    'ECONNRESET',   'EHOSTUNREACH', 'EAI_AGAIN',
    'EPIPE',        'ENETUNREACH',
  ].includes(code);
}

// ══════════════════════════════════════════════════════════════
//  CORE CALL FUNCTION
// ══════════════════════════════════════════════════════════════
async function call247(method, path, body, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const f = await ensureFetch();
  const url = `${A247_BASE}/${String(path).replace(/^\/+/, '')}`;

  const headers = {
    'Accept'        : 'application/json',
    'Content-Type'  : 'application/json',
    'Authorization' : getAuthHeader(),
    'User-Agent'    : 'devapi/247/1.0',
  };

  const controller = new (AbortCtrl || AbortController)();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    res = await f(url, {
      method,
      headers,
      body   : body && method !== 'GET' ? JSON.stringify(body) : undefined,
      signal : controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);

    // ── Timeout / Abort ────────────────────────────────────
    if (e?.name === 'AbortError') {
      if (DEBUG) {
        console.error(`[A247] TIMEOUT after ${timeoutMs}ms | ${method} ${url}`);
      }
      throw makeUpstreamError({
        status       : 408,
        code         : 'UPSTREAM_TIMEOUT',
        message      : `Provider took longer than ${Math.round(timeoutMs/1000)}s to respond. Order will be verified manually.`,
        body         : null,
        url, method,
        isTimeout    : true,
        isNetwork    : true,
        shouldRefund : false,  // NEVER refund — order may have been placed
      });
    }

    // ── Other network-level errors ────────────────────────
    if (isNetworkLevelError(e)) {
      if (DEBUG) {
        console.error(`[A247] NETWORK ERROR (${e.code || 'unknown'}) | ${method} ${url}`);
      }
      throw makeUpstreamError({
        status       : 503,
        code         : 'UPSTREAM_NETWORK',
        message      : 'Could not reach provider. Order will be verified manually.',
        body         : null,
        url, method,
        isTimeout    : false,
        isNetwork    : true,
        shouldRefund : false,  // NEVER refund — uncertain whether order arrived
      });
    }

    // ── Anything else (rare) ──────────────────────────────
    if (DEBUG) {
      console.error(`[A247] UNKNOWN ERROR | ${method} ${url}`, e?.message);
    }
    throw makeUpstreamError({
      status       : 500,
      code         : 'UPSTREAM_UNKNOWN',
      message      : 'Unexpected provider error. Order will be verified manually.',
      body         : null,
      url, method,
      isTimeout    : false,
      isNetwork    : false,
      shouldRefund : false,  // Safer to leave as processing
    });
  }

  clearTimeout(timer);

  // ── Got a response — read body ────────────────────────────
  const text = await res.text().catch(() => '');
  let json;
  try { json = text ? JSON.parse(text) : null; }
  catch { json = { raw: text }; }

  if (!res.ok) {
    if (DEBUG) {
      console.error(`[A247] ${method} ${url} -> ${res.status}`);
    }

    // 4xx errors with a body = provider rejected the request → safe to refund
    // 5xx errors = provider had a server problem → DON'T refund (order may be processed)
    const is5xx        = res.status >= 500;
    const upstreamCode = is5xx ? 'UPSTREAM_SERVER_ERROR' : 'UPSTREAM_CLIENT_ERROR';
    const safeRefund   = !is5xx;   // refund only for 4xx, never 5xx

    throw makeUpstreamError({
      status       : res.status,
      code         : upstreamCode,
      message      : json?.message || json?.msg || `HTTP ${res.status}`,
      body         : json,
      url, method,
      isTimeout    : false,
      isNetwork    : false,
      shouldRefund : safeRefund,
    });
  }

  if(json && typeof json==='object')Object.defineProperty(json,Symbol.for('ia.httpStatus'),{value:res.status});
  return json ?? {};
}

// ══════════════════════════════════════════════════════════════
//  PUBLIC API
// ══════════════════════════════════════════════════════════════

// Purchase ePINs (recharge cards)
exports.rechargeCard = async ({ network, plan_type, quantity, card_name, request_id, bypass }) => {
  return call247('POST', '/api/recharge_card', {
    network,
    plan_type,
    quantity,
    card_name    : card_name || undefined,
    bypass       : Boolean(bypass),
    'request-id' : request_id,
  });
};

// Purchase data
exports.data = async ({ network, phone, data_plan, request_id, bypass }) => {
  return call247('POST', '/api/data', {
    network,
    phone,
    data_plan,
    bypass       : Boolean(bypass),
    'request-id' : request_id,
  });
};

// Purchase airtime
exports.airtime = async ({ network, phone, amount, plan_type, 'request-id': requestId, bypass }) => {
  return call247('POST', '/api/airtime', {
    network,
    phone,
    amount       : String(amount),
    type         : plan_type || 'VTU',
    'request-id' : requestId,
    bypass       : Boolean(bypass),
  });
};

// Exported for testing / advanced use
exports._call247 = call247;
