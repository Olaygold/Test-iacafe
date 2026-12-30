
// /API/controllers/providers.js
const vtu = require('../utils/provider_vtu');

// All supported providers/services
const PROVIDERS = {
  airtime: {
    services: ['mtn', 'airtel', 'glo', '9mobile'],
    description: 'Mobile airtime top-up'
  },
  data: {
    services: ['mtn', 'airtel', 'glo', '9mobile', 'smile'],
    description: 'Mobile data bundles'
  },
  electricity: {
    services: [
      'ikeja-electric', 'eko-electric', 'kano-electric', 'portharcourt-electric',
      'jos-electric', 'ibadan-electric', 'kaduna-electric', 'abuja-electric',
      'enugu-electric', 'benin-electric', 'aba-electric', 'yola-electric'
    ],
    shortcuts: {
      'ikeja': 'ikeja-electric',
      'ikedc': 'ikeja-electric',
      'eko': 'eko-electric',
      'ekedc': 'eko-electric',
      'abuja': 'abuja-electric',
      'aedc': 'abuja-electric',
      'kano': 'kano-electric',
      'kedco': 'kano-electric',
      'ph': 'portharcourt-electric',
      'phed': 'portharcourt-electric',
      'ibadan': 'ibadan-electric',
      'ibedc': 'ibadan-electric',
      'enugu': 'enugu-electric',
      'eedc': 'enugu-electric',
      'benin': 'benin-electric',
      'bedc': 'benin-electric',
      'kaduna': 'kaduna-electric',
      'kaedco': 'kaduna-electric',
      'jos': 'jos-electric',
      'jedc': 'jos-electric',
      'yola': 'yola-electric',
      'yedc': 'yola-electric',
      'aba': 'aba-electric'
    },
    description: 'Electricity bill payment (prepaid/postpaid)'
  },
  cable: {
    services: ['dstv', 'gotv', 'startimes', 'showmax'],
    description: 'Cable TV subscription'
  },
  betting: {
    services: [
      '1xBet', 'BangBet', 'Bet9ja', 'BetKing', 'BetLand', 'BetLion',
      'BetWay', 'CloudBet', 'LiveScoreBet', 'MerryBet', 'NaijaBet', 'NairaBet', 'SupaBet'
    ],
    description: 'Betting wallet funding'
  },
  epins: {
    services: ['mtn', 'glo', 'airtel', '9mobile'],
    denominations: [100, 200, 500, 1000],
    description: 'Recharge card PINs'
  }
};

// Network ID mappings
const NETWORK_IDS = {
  'mtn': 1,
  'glo': 2,
  '9mobile': 3,
  'airtel': 4,
  'smile': 5
};

/**
 * Helper to get input from multiple sources
 */
function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) {
    return req.input;
  }
  return {
    ...req.query,
    ...req.params,
    ...req.body
  };
}

/**
 * Normalize service_id to standard format
 */
function normalizeServiceId(product, serviceId) {
  if (!serviceId) return null;
  
  const s = String(serviceId).toLowerCase().trim();
  
  // Check electricity shortcuts
  if (product === 'electricity' && PROVIDERS.electricity.shortcuts[s]) {
    return PROVIDERS.electricity.shortcuts[s];
  }
  
  // Handle numeric network IDs
  const numericMap = { '1': 'mtn', '2': 'glo', '3': '9mobile', '4': 'airtel', '5': 'smile' };
  if (numericMap[s]) return numericMap[s];
  
  // Handle etisalat -> 9mobile
  if (s === 'etisalat') return '9mobile';
  
  return s;
}

/**
 * Format service name for display
 */
function formatServiceName(sid) {
  const s = String(sid).toLowerCase();
  
  const map = {
    'mtn': 'MTN',
    'glo': 'Glo',
    'airtel': 'Airtel',
    '9mobile': '9mobile',
    'smile': 'Smile',
    'dstv': 'DStv',
    'gotv': 'GOtv',
    'startimes': 'StarTimes',
    'showmax': 'Showmax'
  };
  
  if (map[s]) return map[s];
  if (s.includes('electric')) {
    return s.split('-')[0].charAt(0).toUpperCase() + s.split('-')[0].slice(1) + ' Electric';
  }
  
  return sid;
}

/**
 * GET /providers - List all available service providers
 */
exports.list = async (req, res) => {
  try {
    const input = getInput(req);
    
    // Debug log
    if (process.env.DEBUG_API === 'true') {
      console.log('[Providers] list - Method:', req.method);
      console.log('[Providers] list - Input:', input);
    }

    // ✅ Extract optional filter parameters
    const {
      product,
      category,
      type,
      service,
      detailed,
      include_ids
    } = input;

    const filterProduct = product || category || type || service;
    const showDetailed = detailed === 'true' || detailed === '1' || detailed === true;
    const showIds = include_ids === 'true' || include_ids === '1' || include_ids === true;

    // If filtering by product
    if (filterProduct) {
      const productKey = String(filterProduct).toLowerCase();
      const providerData = PROVIDERS[productKey];
      
      if (!providerData) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'invalid_product',
            message: 'Invalid product category'
          },
          received: filterProduct,
          valid_products: Object.keys(PROVIDERS),
          hint: 'Use one of: airtime, data, electricity, cable, betting, epins'
        });
      }

      const response = {
        success: true,
        product: productKey,
        description: providerData.description,
        services: providerData.services
      };

      if (showIds && ['airtime', 'data', 'epins'].includes(productKey)) {
        response.network_ids = {};
        providerData.services.forEach(s => {
          if (NETWORK_IDS[s]) {
            response.network_ids[s] = NETWORK_IDS[s];
          }
        });
      }

      if (productKey === 'electricity' && providerData.shortcuts) {
        response.shortcuts = providerData.shortcuts;
      }

      if (productKey === 'epins' && providerData.denominations) {
        response.denominations = providerData.denominations;
      }

      return res.json(response);
    }

    // Return all providers
    if (showDetailed) {
      return res.json({
        success: true,
        message: 'All service providers retrieved',
        data: PROVIDERS,
        network_ids: NETWORK_IDS
      });
    }

    // Simple format (backward compatible)
    res.json({
      success: true,
      message: 'All service providers retrieved',
      data: {
        airtime: PROVIDERS.airtime.services,
        data: PROVIDERS.data.services,
        electricity: PROVIDERS.electricity.services,
        cable: PROVIDERS.cable.services,
        betting: PROVIDERS.betting.services,
        epins: PROVIDERS.epins.services
      }
    });

  } catch (e) {
    console.error('providers.list', e);
    res.status(500).json({
      success: false,
      error: {
        code: 'server_error',
        message: 'Server error'
      }
    });
  }
};

/**
 * GET /variations - Get available plans/variations for a product
 */
exports.variations = async (req, res) => {
  try {
    // ✅ Use getInput() to support all request formats
    const input = getInput(req);
    
    // Debug log
    if (process.env.DEBUG_API === 'true') {
      console.log('[Providers] variations - Method:', req.method);
      console.log('[Providers] variations - Input:', input);
    }

    // ✅ Extract parameters with fallback names
    const {
      product,
      category,       // Alternative name
      type,           // Alternative name
      service_id,
      serviceId,      // Alternative camelCase
      service,        // Alternative short name
      network,        // Alternative name
      network_id,     // Alternative name
      provider        // Alternative name
    } = input;

    const productValue = product || category || type;
    const serviceValue = service_id || serviceId || service || network || network_id || provider;

    // Validate product
    if (!productValue) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'missing_product',
          message: 'product parameter is required'
        },
        hint: 'Send parameters via: query string (?product=data), JSON body, or form-data',
        example: {
          query: '/variations?product=data&service_id=mtn',
          json: '{"product":"data","service_id":"mtn"}'
        },
        valid_products: ['data', 'cable'],
        alternative_names: {
          product: ['category', 'type'],
          service_id: ['serviceId', 'service', 'network', 'network_id', 'provider']
        }
      });
    }

    const productKey = String(productValue).toLowerCase();

    // Handle DATA variations
    if (productKey === 'data') {
      const sid = serviceValue ? normalizeServiceId('data', serviceValue) : undefined;
      
      // Validate service_id if provided
      if (sid && !PROVIDERS.data.services.includes(sid)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'invalid_service_id',
            message: 'Invalid network/service_id for data'
          },
          received: serviceValue,
          valid_services: PROVIDERS.data.services,
          hint: 'Use network name (mtn, airtel, glo, 9mobile, smile) or ID (1, 2, 3, 4, 5)'
        });
      }

      try {
        const response = await vtu.variationsData(sid);
        const variations = response.data || response.variations || response;

        return res.json({
          success: true,
          code: 'success',
          message: sid 
            ? `${formatServiceName(sid)} data plans retrieved` 
            : 'All data plans retrieved',
          product: 'data',
          service_id: sid || 'all',
          service_name: sid ? formatServiceName(sid) : 'All Networks',
          count: Array.isArray(variations) ? variations.length : 0,
          data: variations
        });
      } catch (e) {
        const msg = e?.body?.message || e?.message || 'Failed to fetch data variations';
        return res.status(502).json({
          success: false,
          error: {
            code: 'upstream_error',
            message: msg
          },
          product: 'data',
          service_id: sid || 'all'
        });
      }
    }

    // Handle CABLE variations
    if (productKey === 'cable' || productKey === 'tv') {
      const sid = serviceValue ? String(serviceValue).toLowerCase() : undefined;
      
      // Validate service_id if provided
      if (sid && !PROVIDERS.cable.services.includes(sid)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'invalid_service_id',
            message: 'Invalid cable service_id'
          },
          received: serviceValue,
          valid_services: PROVIDERS.cable.services,
          hint: 'Use: dstv, gotv, startimes, or showmax'
        });
      }

      try {
        const response = await vtu.variationsTV(sid);
        const variations = response.data || response.variations || response;

        return res.json({
          success: true,
          code: 'success',
          message: sid 
            ? `${formatServiceName(sid)} plans retrieved` 
            : 'All TV plans retrieved',
          product: 'cable',
          service_id: sid || 'all',
          service_name: sid ? formatServiceName(sid) : 'All Providers',
          count: Array.isArray(variations) ? variations.length : 0,
          data: variations
        });
      } catch (e) {
        const msg = e?.body?.message || e?.message || 'Failed to fetch cable variations';
        return res.status(502).json({
          success: false,
          error: {
            code: 'upstream_error',
            message: msg
          },
          product: 'cable',
          service_id: sid || 'all'
        });
      }
    }

    // Handle ELECTRICITY variations (meter types)
    if (productKey === 'electricity' || productKey === 'power') {
      const sid = serviceValue ? normalizeServiceId('electricity', serviceValue) : undefined;
      
      // Validate service_id if provided
      if (sid && !PROVIDERS.electricity.services.includes(sid)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'invalid_service_id',
            message: 'Invalid electricity disco'
          },
          received: serviceValue,
          valid_services: PROVIDERS.electricity.services,
          shortcuts: PROVIDERS.electricity.shortcuts,
          hint: 'Use full name (ikeja-electric) or shortcut (ikeja, ikedc)'
        });
      }

      // Electricity only has prepaid/postpaid variations
      const variations = [
        { variation_id: 'prepaid', name: 'Prepaid Meter', description: 'Pay before use' },
        { variation_id: 'postpaid', name: 'Postpaid Meter', description: 'Pay after use' }
      ];

      return res.json({
        success: true,
        code: 'success',
        message: sid 
          ? `${formatServiceName(sid)} meter types` 
          : 'Electricity meter types',
        product: 'electricity',
        service_id: sid || 'all',
        service_name: sid ? formatServiceName(sid) : 'All Discos',
        data: variations,
        available_discos: PROVIDERS.electricity.services,
        shortcuts: PROVIDERS.electricity.shortcuts
      });
    }

    // Handle EPINS variations (denominations)
    if (productKey === 'epins' || productKey === 'recharge' || productKey === 'pins') {
      const sid = serviceValue ? normalizeServiceId('epins', serviceValue) : undefined;
      
      // Validate service_id if provided
      if (sid && !PROVIDERS.epins.services.includes(sid)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'invalid_service_id',
            message: 'Invalid network for ePINs'
          },
          received: serviceValue,
          valid_services: PROVIDERS.epins.services,
          hint: 'Use: mtn, glo, airtel, or 9mobile'
        });
      }

      const variations = PROVIDERS.epins.denominations.map(d => ({
        value: d,
        name: `₦${d} PIN`,
        description: `${d} Naira recharge card PIN`
      }));

      return res.json({
        success: true,
        code: 'success',
        message: sid 
          ? `${formatServiceName(sid)} ePIN denominations` 
          : 'Available ePIN denominations',
        product: 'epins',
        service_id: sid || 'all',
        service_name: sid ? formatServiceName(sid) : 'All Networks',
        data: variations,
        available_networks: PROVIDERS.epins.services,
        max_quantity: 200
      });
    }

    // Invalid product
    return res.status(400).json({
      success: false,
      error: {
        code: 'invalid_product',
        message: 'Invalid or unsupported product for variations'
      },
      received: productValue,
      valid_products: ['data', 'cable', 'electricity', 'epins'],
      hint: 'Use product=data or product=cable for dynamic variations from provider'
    });

  } catch (e) {
    console.error('providers.variations', e);
    const msg = e?.body?.message || e?.message || 'Server error';
    res.status(500).json({
      success: false,
      error: {
        code: 'server_error',
        message: msg
      }
    });
  }
};
