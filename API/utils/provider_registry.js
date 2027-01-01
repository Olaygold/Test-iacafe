
// /API/utils/provider_registry.js
// Central registry for all data providers
// DB/Display uses: VTU 2, VTU 3, VTU 4
// Internal API code is hidden from users

const a247    = require('./provider_247');
const amaksub = require('./provider_amaksub');
const rbs     = require('./provider_rbs');

const PROVIDERS = {

  // ─── VTU 2 (a247) ───────────────────────────────────
  'VTU 2': {
    name:         'VTU 2',
    internalName: 'a247',
    displayName:  'VTU 2',
    envKey:       'A247_API_KEY',
    envKeyAlt:    'API_247_API_KEY',

    // YOUR network_id → a247's network_id (same mapping)
    networkMap: {
      1: 1,   // MTN     → 1
      2: 2,   // Glo     → 2
      3: 3,   // 9mobile → 3
      4: 4    // Airtel  → 4
    },

    async buyData({ network, phone, data_plan, request_id, bypass }) {
      return a247.data({
        network:    Number(network),
        phone:      String(phone),
        data_plan:  Number(data_plan),
        request_id: String(request_id),
        bypass:     Boolean(bypass)
      });
    }
  },

  // ─── VTU 3 (amaksub) ────────────────────────────────
  'VTU 3': {
    name:         'VTU 3',
    internalName: 'amaksub',
    displayName:  'VTU 3',
    envKey:       'AMAKSUB_CONTRACT_ID',
    envKeyAlt:    null,

    // YOUR network_id → amaksub's network_id
    networkMap: {
      1: 1,   // MTN     → 1
      2: 3,   // Glo     → 3
      3: 4,   // 9mobile → 4
      4: 2    // Airtel  → 2
    },

    async buyData({ network, phone, data_plan, request_id }) {
      return amaksub.data({
        networkId:   String(network),
        phoneNumber: String(phone),
        planId:      String(data_plan),
        reference:   String(request_id)
      });
    }
  },

  // ─── VTU 4 (rbs) ────────────────────────────────────
  'VTU 4': {
    name:         'VTU 4',
    internalName: 'rbs',
    displayName:  'VTU 4',
    envKey:       'RBS_API_KEY',
    envKeyAlt:    null,

    // YOUR network_id → RBS's network_id
    // yours: 1=MTN, 2=Glo, 3=9mobile, 4=Airtel
    // rbs:   1=MTN, 2=Airtel, 3=Glo, 4=9mobile
    networkMap: {
      1: 1,   // MTN     → 1 (same)
      2: 3,   // Glo     → 3
      3: 4,   // 9mobile → 4
      4: 2    // Airtel  → 2
    },

    async buyData({ network, phone, data_plan, request_id, bypass }) {
      return rbs.data({
        network:    Number(network),
        phone:      String(phone),
        data_plan:  Number(data_plan),
        request_id: String(request_id),
        bypass:     Boolean(bypass)
      });
    }
  },

  // ─── VTU 5: future ──────────────────────────────────
  // 'VTU 5': {
  //   name:         'VTU 5',
  //   internalName: 'newprovider',
  //   displayName:  'VTU 5',
  //   envKey:       'NEWPROVIDER_API_KEY',
  //   envKeyAlt:    null,
  //   networkMap: { 1: ??, 2: ??, 3: ??, 4: ?? },
  //   async buyData({ network, phone, data_plan, request_id, bypass }) { ... }
  // },

};

// ─── Helper Functions ────────────────────────────────

function getProvider(name) {
  const key = String(name || '').trim();
  return PROVIDERS[key] || null;
}

function listProviders() {
  return Object.keys(PROVIDERS);
}

function isProviderConfigured(providerName) {
  const p = getProvider(providerName);
  if (!p) return false;
  if(providerName==='VTU 3')return !!String(process.env.TWOFAST_API_KEY||process.env.AMAKSUB_API_KEY||process.env.AMAKSUB_CONTRACT_ID||'').trim();
  return !!(process.env[p.envKey] || (p.envKeyAlt && process.env[p.envKeyAlt]));
}

function mapNetwork(providerName, yourNetworkId) {
  const p = getProvider(providerName);
  if (!p || !p.networkMap) return yourNetworkId;
  const mapped = p.networkMap[Number(yourNetworkId)];
  if (mapped === undefined) {
    console.warn(`[registry] No network map for network_id=${yourNetworkId} provider=${providerName}`);
    return yourNetworkId;
  }
  return mapped;
}

module.exports = {
  PROVIDERS,
  getProvider,
  listProviders,
  isProviderConfigured,
  mapNetwork
};
