
// /API/utils/provider_vtu.js
// Uses a static token from process.env.VTU_TOKEN. No auto-login/auth calls.

let fetchFn = globalThis.fetch;
async function ensureFetch() {
  if (typeof fetchFn === 'function') return fetchFn;
  const mod = await import('node-fetch'); fetchFn = mod.default; return fetchFn;
}

const DEBUG = String(process.env.DEVAPI_DEBUG || '').toLowerCase() === 'true';
const VTU_API_BASE = (process.env.VTU_API_BASE || 'https://vtu.ng/wp-json/api/v2').replace(/\/+$/,'');

// Accept either raw JWT (we’ll add Bearer) or a full "Bearer ..." string
function getAuthHeader() {
  const tok = (process.env.VTU_TOKEN || '').trim();
  if (!tok) {
    throw new Error('VTU_TOKEN not set in environment. Please set a valid JWT.');
  }
  // If the user already put "Bearer ..." we use it as-is
  const value = /^Bearer\s+/i.test(tok) ? tok : `Bearer ${tok}`;
  return value;
}

async function callVTU(method, path, body, auth=true) {
  const f = await ensureFetch();
  const url = `${VTU_API_BASE}/${path.replace(/^\/+/, '')}`;
  const headers = { 'Accept':'application/json' };
  if (auth) headers['Authorization'] = getAuthHeader();

  const opts = { method, headers };
  if (body && method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }

  const res = await f(url, opts);
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw:text }; }

  if (!res.ok) {
    if (DEBUG) console.error(`[VTU] ${method} ${url} -> ${res.status}`, text.slice(0, 300));
    const err = new Error(json?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

/* Public provider functions – variations are public (no auth), others require auth */
exports.balance = async () => callVTU('GET', 'balance', null, true);

exports.variationsData = async (service_id) => {
  const qs = service_id ? `?service_id=${encodeURIComponent(service_id)}` : '';
  return callVTU('GET', `variations/data${qs}`, null, false); // public
};
exports.variationsTV = async (service_id) => {
  const qs = service_id ? `?service_id=${encodeURIComponent(service_id)}` : '';
  return callVTU('GET', `variations/tv${qs}`, null, false); // public
};

exports.verifyCustomer = async (payload) => callVTU('POST', 'verify-customer', payload, true);

exports.airtime     = async (payload) => callVTU('POST', 'airtime', payload, true);
exports.data        = async (payload) => callVTU('POST', 'data', payload, true);
exports.electricity = async (payload) => callVTU('POST', 'electricity', payload, true);
exports.tv          = async (payload) => callVTU('POST', 'tv', payload, true);
exports.betting     = async (payload) => callVTU('POST', 'betting', payload, true);
exports.epins       = async (payload) => callVTU('POST', 'epins', payload, true);

exports.requery     = async (request_id) => callVTU('POST', 'requery', { request_id }, true);




