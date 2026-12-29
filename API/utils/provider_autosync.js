
// /API/utils/provider_autosync.js
const API_BASE = new URL('https://autosyncng.com/api/v1/');
const DEBUG = /^true$/i.test((process.env.AUTOSYNC_DEBUG || '').trim());
const TIMEOUT_MS = 30_000;

const ELECTRICITY_CODES = new Map(Object.entries({
  'ikeja-electric': 'ikeja',
  'eko-electric': 'eko',
  'kano-electric': 'kano',
  'portharcourt-electric': 'port',
  'jos-electric': 'jos',
  'ibadan-electric': 'ibadan',
  'kaduna-electric': 'kaduna',
  'abuja-electric': 'abuja',
  'enugu-electric': 'enugu',
  'benin-electric': 'benin',
  'aba-electric': 'aba',
  'yola-electric': 'yola',
}));

let fetchFn = globalThis.fetch;

async function ensureFetch() {
  if (typeof fetchFn !== 'function') {
    fetchFn = (await import('node-fetch')).default;
  }
  return fetchFn;
}

function errorWithStatus(status, message) {
  return Object.assign(new Error(message), { status });
}

class AutoSyncUpstreamError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'AutoSyncUpstreamError';
    this.status = status;
  }
}

function getAuthHeader() {
  // Accept a raw token or an existing "Bearer <token>" value.
  const token = (process.env.AUTOSYNC_TOKEN || '')
    .trim()
    .replace(/^Bearer(?:\s+|$)/i, '')
    .trim();

  if (!token || /\s/.test(token)) {
    throw new Error('Set a valid AUTOSYNC_TOKEN in the server environment.');
  }

  return `Bearer ${token}`;
}

function getPurchasePin() {
  const pin = (process.env.AUTOSYNC_PIN || '').trim();
  if (!pin) {
    throw new Error('AUTOSYNC_PIN is not set in the server environment.');
  }
  return pin;
}

async function callAutoSync(method, path, payload) {
  if (typeof path !== 'string' || !path.trim()) {
    throw new TypeError('An AutoSync endpoint path is required.');
  }

  const url = new URL(path.trim().replace(/^\/+/, ''), API_BASE);
  if (
    url.origin !== API_BASE.origin ||
    !url.pathname.startsWith(API_BASE.pathname) ||
    url.username ||
    url.password
  ) {
    throw new Error('The endpoint must be under the AutoSync API base URL.');
  }

  const options = {
    method,
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: getAuthHeader(),
    },
  };

  if (method === 'POST') {
    options.body = JSON.stringify(payload);
    if (options.body === undefined) {
      throw new TypeError('AutoSync POST requests require a JSON body.');
    }
  }

  const fetch = await ensureFetch();
  const controller = typeof AbortController === 'function'
    ? new AbortController()
    : null;

  if (controller) options.signal = controller.signal;
  const timer = controller
    ? setTimeout(() => controller.abort(), TIMEOUT_MS)
    : null;

  try {
    const response = await fetch(url.href, options);

    if (DEBUG) {
      console.info('[AutoSync]', {
        method,
        status: response.status,
        requestId: response.headers.get('x-request-id'),
        retryAfter: response.headers.get('retry-after'),
      });
    }

    const text = await response.text();

    // Don't expose raw upstream error bodies; they may echo request data.
    if (!response.ok) {
      throw new AutoSyncUpstreamError(
        response.status,
        `AutoSync HTTP ${response.status}`
      );
    }

    if (!text.trim()) return null;

    try {
      return JSON.parse(text);
    } catch {
      throw new AutoSyncUpstreamError(502, 'AutoSync returned invalid JSON.');
    }
  } catch (error) {
    if (error instanceof AutoSyncUpstreamError) throw error;
    if (controller?.signal.aborted) {
      throw new AutoSyncUpstreamError(504, 'AutoSync request timed out.');
    }
    throw new AutoSyncUpstreamError(502, 'Could not complete the AutoSync request.');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function electricityFields({ service_id, customer_id, variation_id } = {}) {
  const product_id = ELECTRICITY_CODES.get(service_id);
  if (!product_id) {
    throw errorWithStatus(400, 'Unsupported electricity service.');
  }

  if (variation_id !== 'prepaid' && variation_id !== 'postpaid') {
    throw errorWithStatus(400, 'Meter type must be prepaid or postpaid.');
  }

  const meter_number = String(customer_id ?? '').trim();
  if (!meter_number) {
    throw errorWithStatus(400, 'Meter number is required.');
  }

  return { meter_number, product_id, type: variation_id };
}

function unconfirmedPurchase() {
  return {
    status: 'processing',
    provider_reference: null,
    token: null,
    units: null,
  };
}

exports.get = (path) => callAutoSync('GET', path);
exports.post = (path, payload) => callAutoSync('POST', path, payload);

exports.electricityOptions = () => callAutoSync('GET', 'electricity');

exports.verifyElectricity = async (input) => {
  const fields = electricityFields(input);
  let result;

  try {
    result = await callAutoSync('POST', 'validate/electricity', fields);
  } catch (error) {
    if (error.status === 400 || error.status === 422) {
      throw errorWithStatus(error.status, 'Provider rejected the meter details.');
    }
    throw error;
  }

  if (result?.data?.is_valid === false) {
    throw errorWithStatus(404, 'Customer not found with provided details.');
  }

  if (result?.status !== 'ok' || result?.data?.is_valid !== true) {
    throw errorWithStatus(502, 'AutoSync did not confirm that the meter is valid.');
  }

  return result;
};

// Call this before debiting the wallet for a new order.
exports.assertElectricityPurchaseConfig = () => {
  getAuthHeader();
  getPurchasePin();
};

exports.purchaseElectricity = async (input) => {
  const fields = electricityFields(input);
  const request_ref = typeof input.request_ref === 'string'
    ? input.request_ref.trim()
    : '';
  const amount = String(input.amount ?? '').trim();
  const amountValue = Number(amount);

  if (!request_ref) {
    throw errorWithStatus(400, 'A purchase reference is required.');
  }

  if (!/^\d+(?:\.\d+)?$/.test(amount) || !Number.isFinite(amountValue) || amountValue <= 0) {
    throw errorWithStatus(400, 'A positive recharge amount is required.');
  }

  const pin = getPurchasePin();
  let result;

  try {
    // Use the stable request_ref saved on the local order.
    result = await callAutoSync('POST', 'electricity', {
      ...fields,
      request_ref,
      amount,
      pin,
    });
  } catch (error) {
    if (!(error instanceof AutoSyncUpstreamError)) throw error;

    // An HTTP error or a lost response doesn't confirm the purchase failed.
    // Leave the order processing; do not resend or refund on this result.
    if (DEBUG) {
      console.warn('[AutoSync] Purchase outcome unconfirmed', {
        upstreamStatus: error.status,
      });
    }
    return unconfirmedPurchase();
  }

  const tx = result?.data?.transaction;
  if (!tx || (tx.request_ref != null && tx.request_ref !== request_ref)) {
    return unconfirmedPurchase();
  }

  const rawStatus = typeof tx.status === 'string'
    ? tx.status.trim().toLowerCase()
    : '';

  const status = rawStatus === 'successful' ? 'success'
    : rawStatus === 'failed' ? 'failed'
    : 'processing';

  const tokenText = status === 'success' && fields.type === 'prepaid' &&
    typeof tx.token === 'string'
    ? tx.token.trim()
    : '';

  const unitsText = status === 'success' &&
    (typeof tx.units === 'number' || typeof tx.units === 'string')
    ? String(tx.units).trim()
    : '';

  return {
    status,
    provider_reference: typeof tx.reference === 'string'
      ? tx.reference.trim() || null
      : null,
    token: /^(?:\d{20}|\d{4}(?:[- ]\d{4}){4})$/.test(tokenText)
      ? tokenText
      : null,
    units: unitsText.match(/^(\d+(?:\.\d+)?)(?:\s*kwh)?$/i)?.[1] ?? null,
  };
};
