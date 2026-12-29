// /API/utils/provider_errors.js
function safeJsonParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

const DUPLICATE_CODES = new Set(['duplicate_request', 'duplicate_request_id', 'duplicate_order']);
const TRANSIENT_CODES = new Set(['wallet_error', 'rate_limit_exceeded', 'wallet_busy']);
const HARD_CODES = new Set([
  'missing_fields','missing_request_id','invalid_field','invalid_service','invalid_service_id',
  'invalid_variation_id','invalid_request_id','below_minimum_amount','above_maximum_amount',
  'below_customer_arrears','invalid_product','product_unavailable','order_failed',
  'request_id_error','failure','jwt_auth_failed','jwt_auth_invalid_token',
  'rest_forbidden','rest_no_route','no_product','order_not_found'
]);

function parseProviderError(err) {
  const httpStatus = Number(err?.status || err?.code || 0) || null;
  let body = err?.body;

  if (typeof body === 'string') {
    const j = safeJsonParse(body);
    if (j) body = j;
  }

  const code =
    body?.error?.code ||
    body?.code ||
    body?.error_code ||
    null;

  const message =
    body?.error?.message ||
    body?.message ||
    err?.message ||
    'provider_error';

  const lcCode = code ? String(code).toLowerCase() : null;

  // Decide category
  // 402 and 'insufficient_funds' are hard fails (refund)
  if (httpStatus === 402 || lcCode === 'insufficient_funds') {
    return {
      httpStatus, code, message,
      displayMessage: 'Low fuel, contact admin',
      category: 'hard'
    };
  }

  if (lcCode && DUPLICATE_CODES.has(lcCode)) {
    return { httpStatus, code, message, displayMessage: message, category: 'duplicate' };
  }

  if (lcCode && TRANSIENT_CODES.has(lcCode)) {
    return { httpStatus, code, message, displayMessage: message, category: 'transient' };
  }

  if (lcCode && HARD_CODES.has(lcCode)) {
    return { httpStatus, code, message, displayMessage: message, category: 'hard' };
  }

  if (httpStatus && httpStatus >= 500) {
    return { httpStatus, code, message, displayMessage: message, category: 'transient' };
  }

  if (httpStatus && httpStatus >= 400 && httpStatus < 500) {
    return { httpStatus, code, message, displayMessage: message, category: 'hard' };
  }

  return { httpStatus, code, message, displayMessage: message, category: 'unknown' };
}

module.exports = { parseProviderError };
