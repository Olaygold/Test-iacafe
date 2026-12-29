
// 
// ═══════════════════════════════════════════════════════════════════
//  VTU 2 (247api.com.ng) — Plan Fetcher + Normalizer
//
//  Fetches live plans from 247api and converts them into
//  YOUR standard format for comparison with your DB
//
//  247api endpoints used:
//    GET /api/get-networks?service=data  → list networks
//    GET /api/data_plans                 → ALL plans (all networks)
//
//  Auth: Authorization: Token YOUR_API_KEY
// ═══════════════════════════════════════════════════════════════════

'use strict';

const { getProviderSyncConfig, YOUR_NETWORKS } = require('../config');

const CONFIG = getProviderSyncConfig('VTU 2');

// ─── Debug logger ───────────────────────────────────────
const DEBUG = String(process.env.DEVAPI_DEBUG || '').toLowerCase() === 'true';
function log(...args)  { if (DEBUG) console.log('[vtu2.adapter]', ...args); }
function warn(...args) { console.warn('[vtu2.adapter]', ...args); }
function err(...args)  { console.error('[vtu2.adapter]', ...args); }


// ═══════════════════════════════════════════════════════
//  Core HTTP fetcher with timeout + retry
// ═══════════════════════════════════════════════════════
async function fetchWithTimeout(url, options = {}, timeoutMs = CONFIG.timeoutMs) {
  const controller = new AbortController();
  const timer      = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    return res;
  } catch (e) {
    if (e.name === 'AbortError') {
      throw new Error(`VTU2 request timed out after ${timeoutMs}ms — URL: ${url}`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}


async function fetchWithRetry(url, options = {}, maxRetries = 2) {
  let lastError;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      log(`Fetching ${url} (attempt ${attempt})`);
      const res = await fetchWithTimeout(url, options);

      // Check HTTP status
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(
          `VTU2 API error: HTTP ${res.status} ${res.statusText} — ${body.slice(0, 200)}`
        );
      }

      const data = await res.json();
      log(`Success on attempt ${attempt}`);
      return data;

    } catch (e) {
      lastError = e;
      warn(`Attempt ${attempt} failed: ${e.message}`);

      if (attempt <= maxRetries) {
        const delay = attempt * 2000; // 2s, 4s
        log(`Retrying in ${delay}ms...`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }

  throw lastError;
}


// ═══════════════════════════════════════════════════════
//  Fetch Networks from 247api
//
//  Returns YOUR standard network format:
//  [
//    { provider_network_id: 1, network_id: 1, network_name: 'MTN', prefix: '...' },
//    ...
//  ]
// ═══════════════════════════════════════════════════════
async function fetchNetworks() {
  log('Fetching networks...');

  let headers;
  try {
    headers = CONFIG.getAuthHeaders();
  } catch (e) {
    throw new Error(`VTU2 auth error: ${e.message}`);
  }

  const request = CONFIG.buildNetworkRequest();
  const rawData = await fetchWithRetry(request.url, {
    method:  request.method,
    headers: request.headers
  });

  // Extract networks array
  const rawNetworks = CONFIG.extractNetworks(rawData);

  if (!rawNetworks.length) {
    warn('VTU2 returned empty networks list');
    return [];
  }

  // Normalize each network
  const normalized = rawNetworks.map(raw => {
    try {
      return CONFIG.normalizeNetwork.call(CONFIG, raw);
    } catch (e) {
      warn(`Failed to normalize network:`, raw, e.message);
      return null;
    }
  }).filter(Boolean);

  log(`Fetched ${normalized.length} networks from VTU2`);
  return normalized;
}


// ═══════════════════════════════════════════════════════
//  Fetch ALL Plans from 247api
//
//  247api returns ALL plans in ONE call (all networks together)
//  We normalize and optionally filter by your network_id
//
//  Returns YOUR standard plan format:
//  [
//    {
//      provider_plan_id: "1",
//      plan_name:        "MTN 500MB SME 30 days",
//      volume:           "500MB",
//      data_type:        "SME",
//      validity:         "30 days",
//      provider_price:   450,
//      network_name:     "MTN",
//      network_id:       1,
//      provider_status:  "Active",
//      provider_name:    "VTU 2"
//    },
//    ...
//  ]
// ═══════════════════════════════════════════════════════
async function fetchAllPlans() {
  log('Fetching all plans...');

  let headers;
  try {
    headers = CONFIG.getAuthHeaders();
  } catch (e) {
    throw new Error(`VTU2 auth error: ${e.message}`);
  }

  const request  = CONFIG.buildPlansRequest();
  const rawData  = await fetchWithRetry(request.url, {
    method:  request.method,
    headers: request.headers
  });

  // Extract plans array from response
  const rawPlans = CONFIG.extractPlans(rawData);

  if (!rawPlans.length) {
    warn('VTU2 returned empty plans list');
    return [];
  }

  log(`Raw plans received: ${rawPlans.length}`);

  // Normalize each plan
  const normalized = [];
  for (const raw of rawPlans) {
    try {
      const plan = CONFIG.normalizePlan.call(CONFIG, raw);

      // Skip plans where we could not determine network
      if (!plan.network_id) {
        warn(`Could not determine network for plan:`, raw);
        continue;
      }

      normalized.push(plan);
    } catch (e) {
      warn(`Failed to normalize plan:`, raw, e.message);
    }
  }

  log(`Normalized ${normalized.length} plans from VTU2`);
  return normalized;
}


// ═══════════════════════════════════════════════════════
//  Fetch Plans for a specific network
//
//  Since 247api returns all at once, we fetch all then filter
// ═══════════════════════════════════════════════════════
async function fetchPlansByNetwork(yourNetworkId) {
  log(`Fetching plans for your network_id=${yourNetworkId}...`);

  const allPlans = await fetchAllPlans();

  // Filter to this network
  const filtered = CONFIG.filterPlansByNetwork(allPlans, yourNetworkId);

  log(`Found ${filtered.length} plans for network_id=${yourNetworkId}`);
  return filtered;
}


// ═══════════════════════════════════════════════════════
//  Ping — Check if VTU2 API is reachable
//
//  Returns: { online: true/false, latencyMs: number, error: string|null }
// ═══════════════════════════════════════════════════════
async function ping() {
  const start = Date.now();

  try {
    let headers;
    try {
      headers = CONFIG.getAuthHeaders();
    } catch (e) {
      return {
        online:    false,
        latencyMs: null,
        error:     `Auth not configured: ${e.message}`
      };
    }

    // Use networks endpoint for ping — lightweight call
    const url = `${CONFIG.baseUrl}${CONFIG.endpoints.networks}`;
    const res = await fetchWithTimeout(url, {
      method:  'GET',
      headers: headers
    }, 8000); // Short timeout for ping

    const latencyMs = Date.now() - start;

    if (res.ok) {
      return { online: true, latencyMs, error: null };
    } else {
      return {
        online:    false,
        latencyMs,
        error:     `HTTP ${res.status} ${res.statusText}`
      };
    }
  } catch (e) {
    return {
      online:    false,
      latencyMs: Date.now() - start,
      error:     e.message
    };
  }
}


// ═══════════════════════════════════════════════════════
//  Group plans by network
//
//  Returns: { 1: [...mtn plans], 2: [...glo plans], ... }
// ═══════════════════════════════════════════════════════
async function fetchPlansGroupedByNetwork() {
  const allPlans = await fetchAllPlans();

  const grouped = {};
  for (const plan of allPlans) {
    const nid = plan.network_id;
    if (!grouped[nid]) grouped[nid] = [];
    grouped[nid].push(plan);
  }

  return grouped;
}


// ═══════════════════════════════════════════════════════
//  Validate auth — test if API key works
// ═══════════════════════════════════════════════════════
async function validateAuth() {
  try {
    CONFIG.getAuthHeaders(); // throws if no key
  } catch (e) {
    return {
      valid: false,
      error: e.message
    };
  }

  const result = await ping();
  return {
    valid: result.online,
    error: result.error
  };
}


// ═══════════════════════════════════════════════════════
//  Get provider info
// ═══════════════════════════════════════════════════════
function getProviderInfo() {
  return {
    providerName:       'VTU 2',
    displayName:        '247api',
    baseUrl:            CONFIG.baseUrl,
    fetchesAllNetworks: true,
    supportsNetworkFilter: true,
    endpoints: {
      networks: CONFIG.endpoints.networks,
      plans:    CONFIG.endpoints.plans
    },
    networkMap:         CONFIG.forwardNetMap,
    reverseNetworkMap:  CONFIG.reverseNetMap,
    timeoutMs:          CONFIG.timeoutMs
  };
}


// ═══════════════════════════════════════════════════════
//  Export
// ═══════════════════════════════════════════════════════
module.exports = {
  // Main functions
  fetchNetworks,
  fetchAllPlans,
  fetchPlansByNetwork,
  fetchPlansGroupedByNetwork,

  // Utility functions
  ping,
  validateAuth,
  getProviderInfo,

  // Provider name constant
  PROVIDER_NAME: 'VTU 2'
};
