
// /API/utils/upstream.js
let f = globalThis.fetch;

async function ensureFetch() {
  if (typeof f === 'function') return f;
  const mod = await import('node-fetch'); f = mod.default;
  return f;
}

const cache = new Map();
function setCache(key, data, ttlMs=60_000){ cache.set(key, {expires:Date.now()+ttlMs, data}); }
function getCache(key){ const v = cache.get(key); if(!v) return null; if(Date.now()>v.expires){ cache.delete(key); return null; } return v.data; }

const DEBUG = String(process.env.DEVAPI_DEBUG || '').toLowerCase() === 'true';

function headers() {
  const h = { Accept:'application/json' };
  const t = process.env.VTU_TOKEN;
  if (t) h['Authorization'] = t; // include 'Bearer ' in env value if required
  return h;
}
function snippet(s,len=200){ if(!s) return ''; const c=s.replace(/\s+/g,' ').trim(); return c.length>len?c.slice(0,len)+'…':c; }

function paramVariants(service_id) {
  const key = encodeURIComponent(service_id);
  return [
    `service_id=${key}`,
    `service=${key}`,
    `provider=${key}`,
    `network=${key}`
  ];
}

function buildCandidates(baseUrl, pathList, service_id) {
  const qsList = paramVariants(service_id);
  const urls = [];
  for (const p of pathList) {
    if (p.includes('{sid}')) {
      urls.push(`${baseUrl}${p.replace('{sid}', encodeURIComponent(service_id))}`);
    } else {
      for (const qs of qsList) urls.push(`${baseUrl}${p}?${qs}`);
    }
  }
  return Array.from(new Set(urls));
}

async function tryFetchList(url) {
  const fetchFn = await ensureFetch();
  let res; let text='';
  try {
    res = await fetchFn(url, { headers: headers() });
  } catch (e) {
    if (DEBUG) console.error('Upstream fetch error:', url, e.message);
    return { ok:false, status:0, reason:e.message };
  }
  const status = res.status;
  try { text = await res.text(); } catch {}

  if (!res.ok) {
    if (DEBUG) console.error(`Upstream HTTP ${status} for ${url} — ${snippet(text)}`);
    return { ok:false, status, reason:`HTTP ${status}: ${snippet(text)}` };
  }

  let json;
  try { json = JSON.parse(text); } catch { json = { raw:text }; }

  const list = json?.data || json?.variations || (Array.isArray(json) ? json : null) || json?.data?.plans || json?.plans;
  if (Array.isArray(list) && list.length) return { ok:true, status, list };
  if (list && typeof list === 'object') return { ok:true, status, list:[list] };

  return { ok:false, status, reason:`No variations in response: ${snippet(text)}` };
}

async function getDataVariations(service_id) {
  const key = `data:${service_id}`;
  const c = getCache(key); if (c) return c;

  const base = (process.env.UPSTREAM_BASE || '').replace(/\/+$/,'');
  const override = process.env.UPSTREAM_VARIATIONS_DATA;
  const baseUrl = override ? override.replace(/\/+$/,'') : base;
  const paths = override
    ? [''] // when override is full endpoint, we will only add ?service_id=...
    : ['/data/variations','/data/plans','/plans/data','/data','/plans','/data/{sid}'];

  const candidates = override
    ? paramVariants(service_id).map(qs => `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}${qs}`)
    : buildCandidates(baseUrl, paths, service_id);

  let lastErr = 'no candidates';
  for (const url of candidates) {
    const resp = await tryFetchList(url);
    if (resp.ok) { setCache(key, resp.list, parseInt(process.env.UPSTREAM_CACHE_MS||'60000',10)); return resp.list; }
    lastErr = resp.reason || `HTTP ${resp.status}`;
  }
  throw new Error(`Upstream variations error (data): ${lastErr}`);
}

async function getCableVariations(service_id) {
  const key = `cable:${service_id}`;
  const c = getCache(key); if (c) return c;

  const base = (process.env.UPSTREAM_BASE || '').replace(/\/+$/,'');
  const override = process.env.UPSTREAM_VARIATIONS_CABLE;
  const baseUrl = override ? override.replace(/\/+$/,'') : base;
  const paths = override
    ? ['']
    : ['/cable/variations','/cable/plans','/plans/cable','/cable','/plans','/cable/{sid}'];

  const candidates = override
    ? paramVariants(service_id).map(qs => `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}${qs}`)
    : buildCandidates(baseUrl, paths, service_id);

  let lastErr = 'no candidates';
  for (const url of candidates) {
    const resp = await tryFetchList(url);
    if (resp.ok) { setCache(key, resp.list, parseInt(process.env.UPSTREAM_CACHE_MS||'60000',10)); return resp.list; }
    lastErr = resp.reason || `HTTP ${resp.status}`;
  }
  throw new Error(`Upstream variations error (cable): ${lastErr}`);
}

async function verifyCustomerUpstream(payload) {
  const fetchFn = await ensureFetch();
  const base = (process.env.UPSTREAM_BASE || '').replace(/\/+$/,'');
  const url = `${base}/verify-customer`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type':'application/json' },
    body: JSON.stringify(payload)
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw:text }; }
  if (!res.ok) {
    if (DEBUG) console.error('Upstream verify error', res.status, snippet(text));
    throw new Error(json?.error?.message || `HTTP ${res.status}`);
  }
  return json;
}

module.exports = { getDataVariations, getCableVariations, verifyCustomerUpstream };
