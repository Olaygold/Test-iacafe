
// server/pricing/config.js
'use strict';

const path = require('path');

// ─── Provider Registry Import ───────────────────────────
let registry;
try {
  registry = require(path.resolve(__dirname, '../../API/utils/provider_registry'));
} catch (e) {
  try {
    registry = require(path.resolve(__dirname, '../../api/utils/provider_registry'));
  } catch (e2) {
    console.warn('[pricing/config] provider_registry not found, using fallback.');
    registry = {
      PROVIDERS: {},
      getProvider: () => null,
      listProviders: () => [],
      isProviderConfigured: () => false,
      mapNetwork: (_, id) => id
    };
  }
}

// ─── Network Definitions ────────────────────────────────
// Internal: 1=MTN, 2=Glo, 3=9mobile, 4=Airtel
const YOUR_NETWORKS = {
  1: { id: 1, name: 'MTN',     shortName: 'MTN'    },
  2: { id: 2, name: 'Glo',     shortName: 'GLO'    },
  3: { id: 3, name: '9mobile', shortName: '9MOB'   },
  4: { id: 4, name: 'Airtel',  shortName: 'AIRTEL' }
};

function buildReverseMap(forwardMap) {
  if (!forwardMap) return {};
  const reverse = {};
  for (const [yours, theirs] of Object.entries(forwardMap)) {
    reverse[Number(theirs)] = Number(yours);
  }
  return reverse;
}

// ─── Provider Sync Configurations ───────────────────────
const PROVIDER_SYNC_CONFIG = {
  'VTU 2': {
    providerName: 'VTU 2',
    displayName: '247api',
    internalName: 'a247',
    baseUrl: (process.env.A247_BASE || 'https://247api.com.ng').replace(/\/+$/, ''),
    timeoutMs: parseInt(process.env.A247_TIMEOUT_MS || '20000', 10),
    getAuthHeaders() {
      const key = (process.env.A247_API_KEY || process.env.API_247_API_KEY || '').trim();
      if (!key) throw new Error('A247_API_KEY not set');
      return { 'Authorization': `Token ${key}`, 'Content-Type': 'application/json' };
    },
    endpoints: {
      networks: '/api/get-networks?service=data',
      plans: '/api/data_plans'
    },
    forwardNetMap: registry.PROVIDERS?.['VTU 2']?.networkMap || { 1:1, 2:2, 3:3, 4:4 },
    get reverseNetMap() { return buildReverseMap(this.forwardNetMap); },
    buildNetworkRequest() {
      return { method:'GET', url:`${this.baseUrl}${this.endpoints.networks}`, headers:this.getAuthHeaders(), body:null };
    },
    buildPlansRequest() {
      return { method:'GET', url:`${this.baseUrl}${this.endpoints.plans}`, headers:this.getAuthHeaders(), body:null };
    },
    fetchesAllNetworks: true,
    normalizeNetwork(raw) {
      const yourId = this.reverseNetMap[Number(raw.id)] || Number(raw.id);
      return { provider_network_id:Number(raw.id), network_id:yourId, network_name:YOUR_NETWORKS[yourId]?.name||String(raw.network||''), prefix:raw.prefix||null, raw };
    },
    normalizePlan(raw) {
      let networkId = null;
      const netName = String(raw.network||'').trim().toLowerCase();
      for (const [id, info] of Object.entries(YOUR_NETWORKS)) {
        if (info.name.toLowerCase() === netName || (id === '3' && netName.includes('9mobile'))) { networkId = Number(id); break; }
      }
      if (!networkId && raw.network_id) networkId = this.reverseNetMap[Number(raw.network_id)] || Number(raw.network_id);
      const validity = raw.day ? `${raw.day} day${raw.day==='1'?'':'s'}` : null;
      const networkLabel = networkId ? YOUR_NETWORKS[networkId].name : (raw.network||'Unknown');
      return {
        provider_plan_id: String(raw.plan_id),
        plan_name: `${networkLabel} ${raw.datasize||''} ${raw.type||''} ${validity||''}`.trim(),
        volume: raw.datasize||null, data_type: raw.type||null, validity,
        provider_price: Number(raw.price)||0,
        telecom_price: Number(raw.telecom_price)||Number(raw.price)||null,
        network_name: networkLabel, network_id: networkId||3,
        provider_status: 'Active', provider_name: 'VTU 2', raw
      };
    },
    extractPlans(r) { return Array.isArray(r) ? r : (r?.data||[]); },
    extractNetworks(r) { return Array.isArray(r) ? r : (r?.data||[]); },
    filterPlansByNetwork(plans, netId) { return netId ? plans.filter(p => p.network_id===Number(netId)) : plans; }
  },

  'VTU 3': {
    providerName: 'VTU 3',
    displayName: '2FAST',
    internalName: 'twofast',
    baseUrl: (process.env.TWOFAST_BASE || 'https://2fast.com.ng/api').replace(/\/+$/, ''),
    timeoutMs: parseInt(process.env.TWOFAST_TIMEOUT_MS || '25000', 10),
    getAuthHeaders() {
      const key = (process.env.AMAKSUB_CONTRACT_ID || process.env.VTU3_API_KEY || '').trim();
      if (!key) throw new Error('TWOFAST_API_KEY or VTU3_API_KEY not configured');
      return {
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json'
      };
    },
    endpoints: { plans: '/data-plans' },
    // Internal: 1=MTN, 2=Glo, 4=Airtel
    // 2FAST: 1=MTN, 2=Airtel, 3=Glo
    forwardNetMap: { 
      1: 1, // MTN -> 1
      2: 3, // Glo -> 3
      4: 2  // Airtel -> 2
    },
    get reverseNetMap() { return buildReverseMap(this.forwardNetMap); },
    staticNetworks: [{ id:1, network:'MTN' }, { id:2, network:'Airtel' }, { id:3, network:'Glo' }],
    buildNetworkRequest() { return null; },
    buildPlansRequest(yourNetworkId) {
      const theirId = this.forwardNetMap[Number(yourNetworkId)];
      if (theirId === undefined) throw new Error(`No mapping for network_id=${yourNetworkId} on VTU 3 (2FAST)`);
      return { 
        method: 'POST', 
        url: `${this.baseUrl}${this.endpoints.plans}`, 
        headers: this.getAuthHeaders(), 
        body: { network: Number(theirId), limit: 1000 } 
      };
    },
    fetchesAllNetworks: false,
    normalizeNetwork(raw) {
      const yourId = this.reverseNetMap[Number(raw.id)] || Number(raw.id);
      return { provider_network_id:Number(raw.id), network_id:yourId, network_name:YOUR_NETWORKS[yourId]?.name||String(raw.network||''), prefix:null, raw };
    },
    normalizePlan(raw, networkInfo) {
      const theirNetId = networkInfo?.network_id || null;
      const yourNetId = theirNetId ? (this.reverseNetMap[Number(theirNetId)]||Number(theirNetId)) : null;
      const networkLabel = yourNetId ? YOUR_NETWORKS[yourNetId].name : (networkInfo?.network||'Unknown');
      const status = String(raw.status||'Active').trim().toLowerCase() === 'active' ? 'Active' : 'Inactive';
      return {
        provider_plan_id: String(raw.plan_id),
        plan_name: `${networkLabel} ${raw.volume||''} ${raw.type||''} ${raw.validity||''}`.trim(),
        volume: raw.volume||null, 
        data_type: raw.type||null, 
        validity: raw.validity||null,
        provider_price: Number(raw.our_price)||0,
        telecom_price: Number(raw.telecom_price)||Number(raw.our_price)||null,
        network_name: networkLabel, 
        network_id: yourNetId,
        provider_status: status, 
        provider_name: 'VTU 3', 
        raw
      };
    },
    extractPlans(r) { return r?.data || []; },
    extractNetworkInfo(r) { 
      return { 
        network: r?.network || null, 
        network_id: r?.data?.[0]?.network || null 
      }; 
    },
    extractNetworks() { return this.staticNetworks; },
    filterPlansByNetwork(plans) { return plans; }
  },

  'VTU 4': {
    providerName: 'VTU 4', displayName: 'VTU 4', internalName: 'vtu4',
    baseUrl: 'https://api.vtu4.com', timeoutMs: 15000,
    getAuthHeaders() { return { 'Authorization':'Bearer test' }; },
    endpoints: { networks:'/networks', plans:'/plans' },
    forwardNetMap: { 1:1, 2:2, 3:3, 4:4 },
    get reverseNetMap() { return buildReverseMap(this.forwardNetMap); },
    buildNetworkRequest() { return null; },
    buildPlansRequest() { return null; },
    fetchesAllNetworks: true,
    normalizeNetwork(raw) { return { network_id:raw.id, network_name:raw.name }; },
    normalizePlan(raw) { return { provider_plan_id:String(raw.id), plan_name:raw.name, provider_price:Number(raw.price) }; },
    extractPlans(r) { return r||[]; },
    extractNetworks(r) { return r||[]; },
    filterPlansByNetwork(p) { return p; }
  }
};

// ─── Sync Settings ──────────────────────────────────────
const SYNC_SETTINGS = {
  intervalHours: parseInt(process.env.SYNC_INTERVAL_HOURS || '5', 10),
  staleAfterHours: parseInt(process.env.SYNC_STALE_HOURS || '12', 10),
  maxRetries: parseInt(process.env.SYNC_MAX_RETRIES || '2', 10),
  retryDelayMs: parseInt(process.env.SYNC_RETRY_DELAY_MS || '3000', 10),
  minPriceChangeForNotification: parseFloat(process.env.SYNC_MIN_PRICE_CHANGE || '5'),
  autoUpdateProviderPrice: true,
  autoRecalculateVtuOwnerPrice: true,
  vtuOwnerPriceFormula: 'half_margin'
};

// ─── VTU Owner Price Calculator ─────────────────────────
function calculateVtuOwnerPrice(providerPrice, apiUserPrice) {
  const pp = Number(providerPrice), api = Number(apiUserPrice);
  if (!Number.isFinite(pp) || !Number.isFinite(api) || pp <= 0 || api <= 0) return null;
  return Math.round((pp + (api - pp) / 2) * 100) / 100;
}

// ─── Warning & Notification Types ───────────────────────
const WARNING_TYPES = {
  LOSS_USER:  { code:'LOSS_USER',  label:'Selling at loss (User)',  severity:'critical' },
  LOSS_API:   { code:'LOSS_API',   label:'Selling at loss (API)',   severity:'critical' },
  LOSS_VTU:   { code:'LOSS_VTU',   label:'Selling at loss (VTU)',   severity:'critical' },
  API_HIGHER_THAN_USER: { code:'API_HIGHER_THAN_USER', label:'API > User price', severity:'warning' },
  VTU_HIGHER_THAN_API:  { code:'VTU_HIGHER_THAN_API',  label:'VTU > API price',  severity:'warning' },
  NO_USER_PRICE:    { code:'NO_USER_PRICE',    label:'No User Price',     severity:'warning' },
  NO_TELECOM_PRICE: { code:'NO_TELECOM_PRICE', label:'No Telecom Price',  severity:'warning' }
};

const NOTIFICATION_TYPES = {
  PRICE_INCREASE: 'price_increase',
  PRICE_DECREASE: 'price_decrease',
  PLAN_DISABLED:  'plan_disabled',
  PLAN_ENABLED:   'plan_enabled',
  NEW_PLAN:       'new_plan'
};

// ─── Helper Functions ───────────────────────────────────
function getProviderSyncConfig(name) {
  return PROVIDER_SYNC_CONFIG[String(name||'').trim()] || null;
}

function listSyncProviders() {
  return Object.keys(PROVIDER_SYNC_CONFIG);
}

function isProviderReady(name) {
  const c = getProviderSyncConfig(name);
  if (!c) return false;
  try { c.getAuthHeaders(); return true; } catch(_) { return false; }
}

function getProvidersStatus() {
  return listSyncProviders().map(name => {
    const c = getProviderSyncConfig(name);
    let ready = false, error = null;
    try { c.getAuthHeaders(); ready = true; } catch(e) { error = e.message; }
    return { providerName:name, displayName:c.displayName, ready, error, baseUrl:c.baseUrl, timeoutMs:c.timeoutMs };
  });
}

function mapNetworkToProvider(providerName, yourNetworkId) {
  const c = getProviderSyncConfig(providerName);
  if (!c?.forwardNetMap) return Number(yourNetworkId);
  return c.forwardNetMap[Number(yourNetworkId)] ?? Number(yourNetworkId);
}

function mapNetworkFromProvider(providerName, theirNetworkId) {
  const c = getProviderSyncConfig(providerName);
  if (!c?.reverseNetMap) return Number(theirNetworkId);
  return c.reverseNetMap[Number(theirNetworkId)] ?? Number(theirNetworkId);
}

// ─── Exports ────────────────────────────────────────────
module.exports = {
  YOUR_NETWORKS,
  PROVIDER_SYNC_CONFIG,
  SYNC_SETTINGS,
  WARNING_TYPES,
  NOTIFICATION_TYPES,
  getProviderSyncConfig,
  listSyncProviders,
  isProviderReady,
  getProvidersStatus,
  mapNetworkToProvider,
  mapNetworkFromProvider,
  calculateVtuOwnerPrice,
  buildReverseMap,
  registry
};
