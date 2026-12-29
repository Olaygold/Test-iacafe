
// server/pricing/adapters/vtu3.adapter.js
'use strict';

const { getProviderSyncConfig, YOUR_NETWORKS } = require('../config');

const CONFIG = getProviderSyncConfig('VTU 3');

const DEBUG = String(process.env.DEVAPI_DEBUG || '').toLowerCase() === 'true';
function log(...args)  { if (DEBUG) console.log('[vtu3.adapter]', ...args); }
function warn(...args) { console.warn('[vtu3.adapter]', ...args); }
function err(...args)  { console.error('[vtu3.adapter]', ...args); }

async function fetchWithTimeout(url, options = {}, timeoutMs = CONFIG.timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return res;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`VTU3 (2FAST) timed out after ${timeoutMs}ms — URL: ${url}`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithRetry(url, options = {}, maxRetries = 2) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      log(`Calling ${url} (attempt ${attempt})`);
      const res = await fetchWithTimeout(url, options);
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`2FAST API error: HTTP ${res.status} — ${body.slice(0, 200)}`);
      }
      const data = await res.json();
      if (data?.status === 'error' || data?.status === 'failed') {
        throw new Error(`2FAST API failed: ${data?.message || JSON.stringify(data)}`);
      }
      return data;
    } catch (e) {
      lastError = e;
      warn(`Attempt ${attempt} failed: ${e.message}`);
      if (attempt <= maxRetries) {
        const delay = attempt * 2000;
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }
  throw lastError;
}

async function fetchNetworks() {
  return (CONFIG.staticNetworks || []).map(raw => CONFIG.normalizeNetwork.call(CONFIG, raw)).filter(Boolean);
}

async function fetchPlansByNetwork(yourNetworkId) {
  log(`Fetching 2FAST plans for network ID=${yourNetworkId}...`);
  const netId = Number(yourNetworkId);
  if (!YOUR_NETWORKS[netId]) throw new Error(`Invalid network ID: ${yourNetworkId}`);

  let request;
  try { request = CONFIG.buildPlansRequest(netId); } catch (e) { throw new Error(`Config error: ${e.message}`); }

  const rawData = await fetchWithRetry(request.url, {
    method: 'POST',
    headers: request.headers,
    body: JSON.stringify(request.body)
  });

  const networkInfo = { network: YOUR_NETWORKS[netId]?.name, network_id: netId };
  const rawPlans = CONFIG.extractPlans(rawData);

  const normalized = [];
  for (const raw of rawPlans) {
    try {
      const plan = CONFIG.normalizePlan.call(CONFIG, raw, networkInfo);
      plan.network_id = netId;
      plan.network_name = YOUR_NETWORKS[netId]?.name || '';
      normalized.push(plan);
    } catch (e) {
      warn(`Failed normalizing plan:`, raw, e.message);
    }
  }
  return normalized;
}

async function fetchAllPlans() {
  log('Loading 2FAST data plan indexes...');
  const allPlans = [];
  const errors = [];
  // Loop only active 2FAST networks: 1 (MTN), 2 (Glo), 4 (Airtel)
  const networkIds = [1, 2, 4];

  for (const networkId of networkIds) {
    try {
      const plans = await fetchPlansByNetwork(networkId);
      allPlans.push(...plans);
      await new Promise(r => setTimeout(r, 600)); // Respectful delay
    } catch (e) {
      err(`Failed fetching network ${networkId}:`, e.message);
      errors.push({ network_id: networkId, error: e.message });
    }
  }

  return { plans: allPlans, errors };
}

async function ping() {
  const start = Date.now();
  try {
    const request = CONFIG.buildPlansRequest(1); // Test GLO or MTN
    const res = await fetchWithTimeout(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body)
    }, 8000);

    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data?.status === 'error' || data?.status === 'failed') {
        return { online: false, latencyMs: Date.now() - start, error: data?.message || 'API returned error status' };
      }
      return { online: true, latencyMs: Date.now() - start, error: null };
    }
    return { online: false, latencyMs: Date.now() - start, error: `HTTP ${res.status}` };
  } catch (e) {
    return { online: false, latencyMs: Date.now() - start, error: e.message };
  }
}

module.exports = {
  fetchNetworks,
  fetchAllPlans,
  fetchPlansByNetwork,
  ping,
  PROVIDER_NAME: 'VTU 3'
};
