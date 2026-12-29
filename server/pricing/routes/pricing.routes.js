// 
// ═══════════════════════════════════════════════════════════════════
//  Pricing API Routes
//
//  All endpoints for the pricing management system
//
//  Mount in your main app.js:
//  const pricingRoutes = require('./pricing/routes/pricing.routes');
//  app.use('/api/admin/pricing', pricingRoutes);
//
//  Endpoints:
//  GET  /                        → all plans with all 4 prices
//  GET  /warnings                → plans with pricing problems
//  GET  /summary                 → pricing overview stats
//  PATCH /:id                    → update prices for one plan
//  POST /bulk-margin             → set margin % or flat on many plans
//  POST /bulk-set-price          → set exact price on many plans
//  POST /auto-calculate          → recalculate vtu_owner_price for all
//  POST /copy-prices             → copy prices from one provider to another
//  GET  /export                  → export pricing as CSV
// ═══════════════════════════════════════════════════════════════════

'use strict';

const express  = require('express');
const router   = express.Router();
const { pool } = require('../../../db');
const { types } = require('pg');

const {
  calculateVtuOwnerPrice,
  WARNING_TYPES,
  YOUR_NETWORKS
} = require('../config');

// Parse PG numeric as float
types.setTypeParser(1700, v => v === null ? null : parseFloat(v));


// ─── Auth middleware ─────────────────────────────────────
function requireAdmin(req, _res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return next({ code: 401 });
  }
  next();
}

// ─── Async wrapper ───────────────────────────────────────
function wrap(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

// ─── Helpers ────────────────────────────────────────────
function toBool(v) {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'boolean') return v;
  return ['1', 'true', 't', 'yes', 'y'].includes(String(v).toLowerCase());
}

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function paged(q) {
  const page     = Math.max(1, parseInt(q.page     || '1',  10));
  const pageSize = Math.min(500, Math.max(1, parseInt(q.pageSize || '50', 10)));
  const offset   = (page - 1) * pageSize;
  return { page, pageSize, offset };
}

// Valid providers
const VALID_PROVIDERS = ['VTU 2', 'VTU 3', 'VTU 4'];


// ═══════════════════════════════════════════════════════
//  GET /
//  All plans with all 4 prices
//  Full filtering + sorting + pagination
// ═══════════════════════════════════════════════════════
router.get('/', requireAdmin, wrap(async (req, res) => {
  const {
    q,
    network_id,
    provider,
    data_type,
    warnings_only,
    no_user_price,
    no_api_price,
    sort = 'network_id:asc'
  } = req.query;

  const active = req.query.active !== undefined
    ? toBool(req.query.active)
    : undefined;

  const { page, pageSize, offset } = paged(req.query);

  // ── Build WHERE ────────────────────────────────────
  const conds  = [];
  const params = [];

  const push = (cond, val) => {
    params.push(val);
    conds.push(cond.replace('?', `$${params.length}`));
  };

  if (q) {
    params.push(`%${q}%`);
    conds.push(`(
      name         ILIKE $${params.length} OR
      network_name ILIKE $${params.length} OR
      data_type    ILIKE $${params.length} OR
      provider     ILIKE $${params.length} OR
      volume       ILIKE $${params.length}
    )`);
  }

  if (network_id)  push('network_id = ?',  Number(network_id));
  if (provider)    push('provider = ?',     String(provider).trim());
  if (data_type)   push('data_type = ?',    String(data_type).trim());
  if (active !== undefined) push('active = ?', active);

  // Warnings only filter
  if (toBool(warnings_only)) {
    conds.push(`(
      (provider_price IS NOT NULL AND user_price IS NOT NULL
        AND provider_price > user_price)
      OR (provider_price IS NOT NULL AND api_user_price IS NOT NULL
        AND provider_price > api_user_price)
      OR (provider_price IS NOT NULL AND vtu_owner_price IS NOT NULL
        AND provider_price > vtu_owner_price)
      OR (api_user_price IS NOT NULL AND user_price IS NOT NULL
        AND api_user_price > user_price)
      OR user_price IS NULL
      OR api_user_price IS NULL
      OR (provider_price IS NOT NULL AND user_price IS NOT NULL
        AND (user_price - provider_price) < 10
        AND (user_price - provider_price) >= 0)
      OR (provider_status = 'Inactive' AND active = TRUE)
    )`);
  }

  if (toBool(no_user_price))  conds.push('user_price IS NULL');
  if (toBool(no_api_price))   conds.push('api_user_price IS NULL');

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

  // ── Sort ───────────────────────────────────────────
  const ALLOWED_SORT = [
    'network_id', 'network_name', 'name', 'provider',
    'provider_price', 'user_price', 'api_user_price',
    'vtu_owner_price', 'active', 'last_updated', 'data_type'
  ];

  const [sortCol, sortDirRaw] = String(sort).split(':');
  const column  = ALLOWED_SORT.includes(sortCol) ? sortCol : 'network_id';
  const dir     = sortDirRaw?.toLowerCase() === 'desc' ? 'DESC' : 'ASC';

  // ── Query ──────────────────────────────────────────
  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS c FROM public.api247_data_plans ${where}`,
    params
  );

  const dataResult = await pool.query(
    `SELECT
       id,
       network_id,
       network_name,
       name,
       provider,
       data_plan,
       provider_plan_id,
       data_type,
       validity,
       volume,
       provider_price,
       user_price,
       api_user_price,
       vtu_owner_price,
       active,
       provider_status,
       last_synced_at,
       sync_provider_price,
       last_updated,

       -- Calculated fields
       CASE
         WHEN provider_price IS NOT NULL AND user_price IS NOT NULL
         THEN ROUND((user_price - provider_price)::numeric, 2)
         ELSE NULL
       END AS user_margin,

       CASE
         WHEN provider_price IS NOT NULL AND api_user_price IS NOT NULL
         THEN ROUND((api_user_price - provider_price)::numeric, 2)
         ELSE NULL
       END AS api_margin,

       CASE
         WHEN provider_price IS NOT NULL AND user_price IS NOT NULL
              AND provider_price > 0
         THEN ROUND(
               ((user_price - provider_price) / provider_price * 100)::numeric,
               1
             )
         ELSE NULL
       END AS user_margin_pct,

       -- Warning flags (fast inline check)
       CASE
         WHEN provider_price IS NOT NULL AND user_price IS NOT NULL
              AND provider_price > user_price                          THEN TRUE
         WHEN provider_price IS NOT NULL AND api_user_price IS NOT NULL
              AND provider_price > api_user_price                      THEN TRUE
         WHEN api_user_price IS NOT NULL AND user_price IS NOT NULL
              AND api_user_price > user_price                          THEN TRUE
         WHEN user_price IS NULL                                       THEN TRUE
         WHEN api_user_price IS NULL                                   THEN TRUE
         WHEN provider_status = 'Inactive' AND active = TRUE           THEN TRUE
         ELSE FALSE
       END AS has_warning

     FROM public.api247_data_plans
     ${where}
     ORDER BY ${column} ${dir}
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset]
  );

  const total      = countResult.rows[0].c;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  res.json({
    success:    true,
    data:       dataResult.rows,
    page,
    pageSize,
    total,
    totalPages,
    networks:   Object.values(YOUR_NETWORKS),
    providers:  VALID_PROVIDERS
  });
}));


// ═══════════════════════════════════════════════════════
//  GET /warnings
//  All plans with pricing problems
// ═══════════════════════════════════════════════════════
router.get('/warnings', requireAdmin, wrap(async (req, res) => {
  const { network_id, provider } = req.query;

  const conds  = [];
  const params = [];

  if (network_id) {
    params.push(Number(network_id));
    conds.push(`network_id = $${params.length}`);
  }
  if (provider) {
    params.push(String(provider).trim());
    conds.push(`provider = $${params.length}`);
  }

  const extraWhere = conds.length
    ? `AND ${conds.join(' AND ')}`
    : '';

  const result = await pool.query(
    `SELECT
       id,
       network_id,
       network_name,
       name,
       provider,
       data_type,
       volume,
       provider_price,
       user_price,
       api_user_price,
       vtu_owner_price,
       active,
       warnings,
       warning_count
     FROM public.pricing_warnings
     WHERE 1=1 ${extraWhere}
     ORDER BY warning_count DESC, network_id ASC`,
    params
  );

  // Group by warning type for summary
  const byType = {};
  for (const plan of result.rows) {
    for (const code of (plan.warnings || [])) {
      if (!byType[code]) {
        byType[code] = {
          code,
          label:    WARNING_TYPES[code]?.label    || code,
          severity: WARNING_TYPES[code]?.severity || 'info',
          message:  WARNING_TYPES[code]?.message  || code,
          count:    0,
          plans:    []
        };
      }
      byType[code].count++;
      byType[code].plans.push({
        id:            plan.id,
        name:          plan.name,
        provider:      plan.provider,
        network_name:  plan.network_name,
        provider_price: plan.provider_price,
        user_price:    plan.user_price,
        api_user_price: plan.api_user_price
      });
    }
  }

  // Sort by severity: critical first
  const severityOrder = { critical: 0, warning: 1, info: 2 };
  const warningTypes  = Object.values(byType).sort(
    (a, b) =>
      (severityOrder[a.severity] ?? 3) - (severityOrder[b.severity] ?? 3) ||
      b.count - a.count
  );

  res.json({
    success:                   true,
    total_plans_with_warnings: result.rows.length,
    warning_types:             warningTypes,
    all_plans:                 result.rows
  });
}));


// ═══════════════════════════════════════════════════════
//  GET /summary
//  Pricing overview stats
// ═══════════════════════════════════════════════════════
router.get('/summary', requireAdmin, wrap(async (_req, res) => {
  const result = await pool.query(`
    SELECT
      COUNT(*)::int                                       AS total_plans,
      COUNT(*) FILTER (WHERE active = TRUE)::int          AS active_plans,

      COUNT(*) FILTER (WHERE user_price IS NULL)::int     AS missing_user_price,
      COUNT(*) FILTER (WHERE api_user_price IS NULL)::int AS missing_api_price,
      COUNT(*) FILTER (WHERE vtu_owner_price IS NULL)::int AS missing_vtu_price,

      COUNT(*) FILTER (
        WHERE provider_price IS NOT NULL
          AND user_price IS NOT NULL
          AND provider_price > user_price
      )::int AS selling_at_loss,

      COUNT(*) FILTER (
        WHERE api_user_price IS NOT NULL
          AND user_price IS NOT NULL
          AND api_user_price > user_price
      )::int AS api_higher_than_user,

      COUNT(*) FILTER (
        WHERE provider_status = 'Inactive'
          AND active = TRUE
      )::int AS provider_disabled_but_active,

      COUNT(*) FILTER (
        WHERE provider_price IS NOT NULL
          AND user_price IS NOT NULL
          AND (user_price - provider_price) < 10
          AND (user_price - provider_price) >= 0
      )::int AS low_margin,

      ROUND(AVG(
        CASE WHEN user_price IS NOT NULL AND provider_price IS NOT NULL
             THEN user_price - provider_price
        END
      )::numeric, 2) AS avg_user_margin,

      ROUND(AVG(
        CASE WHEN api_user_price IS NOT NULL AND provider_price IS NOT NULL
             THEN api_user_price - provider_price
        END
      )::numeric, 2) AS avg_api_margin,

      MIN(provider_price)::numeric AS min_provider_price,
      MAX(provider_price)::numeric AS max_provider_price,
      MIN(user_price)::numeric     AS min_user_price,
      MAX(user_price)::numeric     AS max_user_price

    FROM public.api247_data_plans
  `);

  // Per provider summary
  const byProvider = await pool.query(`
    SELECT
      provider,
      COUNT(*)::int                               AS total,
      COUNT(*) FILTER (WHERE active = TRUE)::int  AS active,
      COUNT(*) FILTER (
        WHERE provider_price IS NOT NULL
          AND user_price IS NOT NULL
          AND provider_price > user_price
      )::int AS at_loss,
      ROUND(AVG(user_price - provider_price)
        FILTER (WHERE user_price IS NOT NULL
          AND provider_price IS NOT NULL)::numeric, 2
      ) AS avg_margin
    FROM public.api247_data_plans
    GROUP BY provider
    ORDER BY provider
  `);

  // Per network summary
  const byNetwork = await pool.query(`
    SELECT
      network_id,
      network_name,
      COUNT(*)::int                               AS total,
      COUNT(*) FILTER (WHERE active = TRUE)::int  AS active,
      COUNT(*) FILTER (WHERE user_price IS NULL)::int AS no_price
    FROM public.api247_data_plans
    GROUP BY network_id, network_name
    ORDER BY network_id
  `);

  res.json({
    success:     true,
    overview:    result.rows[0],
    by_provider: byProvider.rows,
    by_network:  byNetwork.rows
  });
}));


// ═══════════════════════════════════════════════════════
//  PATCH /:id
//  Update prices for one plan
//
//  Body (send only fields you want to change):
//  {
//    user_price:      700,
//    api_user_price:  680,
//    vtu_owner_price: 665,   // or omit to auto-calculate
//    provider_price:  650,
//    confirm_provider_price: 650,  // required if changing provider_price
//    auto_vtu: true   // auto-calculate vtu_owner_price from api price
//  }
// ═══════════════════════════════════════════════════════
router.patch('/:id', requireAdmin, wrap(async (req, res) => {
  const { id } = req.params;
  const {
    user_price,
    api_user_price,
    vtu_owner_price,
    provider_price,
    confirm_provider_price,
    auto_vtu = true    // auto-calculate vtu_owner_price by default
  } = req.body || {};

  // Provider price requires double confirm
  if (provider_price !== undefined) {
    const p = Number(provider_price);
    const c = Number(confirm_provider_price);
    if (!Number.isFinite(p) || !Number.isFinite(c) || p !== c) {
      return res.status(400).json({
        success: false,
        msg:     'confirm_provider_price must match provider_price exactly'
      });
    }
  }

  // Build update
  const set    = [];
  const params = [];

  const push = (col, val) => {
    params.push(val);
    set.push(`${col} = $${params.length}`);
  };

  if (provider_price   !== undefined) push('provider_price',   Number(provider_price));
  if (user_price       !== undefined) push('user_price',       Number(user_price));
  if (api_user_price   !== undefined) push('api_user_price',   Number(api_user_price));

  // Handle vtu_owner_price
  if (vtu_owner_price !== undefined) {
    push('vtu_owner_price', Number(vtu_owner_price));
  } else if (toBool(auto_vtu) && api_user_price !== undefined) {
    // Auto-calculate from new api_user_price
    // Need current provider_price from DB
    const current = await pool.query(
      `SELECT provider_price FROM public.api247_data_plans WHERE id = $1`,
      [id]
    );
    if (current.rows.length) {
      const pp = provider_price !== undefined
        ? Number(provider_price)
        : Number(current.rows[0].provider_price);
      const vtu = calculateVtuOwnerPrice(pp, Number(api_user_price));
      if (vtu !== null) push('vtu_owner_price', vtu);
    }
  }

  if (!set.length) {
    return res.status(400).json({
      success: false,
      msg:     'No price fields to update'
    });
  }

  set.push(`last_updated = now()`);
  params.push(id);

  const result = await pool.query(
    `UPDATE public.api247_data_plans
        SET ${set.join(', ')}
      WHERE id = $${params.length}
      RETURNING
        id, name, provider, network_name,
        provider_price, user_price, api_user_price,
        vtu_owner_price, active, last_updated`,
    params
  );

  if (!result.rows.length) {
    return res.status(404).json({ success: false, msg: 'Plan not found' });
  }

  // Return with calculated margins
  const plan       = result.rows[0];
  plan.user_margin = plan.provider_price !== null && plan.user_price !== null
    ? Math.round((plan.user_price - plan.provider_price) * 100) / 100
    : null;

  res.json({ success: true, plan });
}));


// ═══════════════════════════════════════════════════════
//  POST /bulk-margin
//  Set margin % or flat Naira markup on many plans
//
//  Body:
//  {
//    // Target filters (all optional — combine as needed)
//    network_id:  1,          // only MTN
//    provider:    "VTU 2",    // only VTU 2
//    data_type:   "SME",      // only SME
//    ids:         ["1","2"],  // specific IDs only
//
//    // Price to set (choose ONE method):
//    method: "percent",       // "percent" | "flat" | "exact"
//    amount: 20,              // for percent: add 20% markup
//                             // for flat: add ₦20 to provider_price
//                             // for exact: set user_price = 20 exactly
//
//    // Which price to update
//    price_field: "user_price",  // "user_price" | "api_user_price" | "all"
//
//    // Auto recalculate vtu_owner_price after setting prices
//    auto_vtu: true
//  }
// ═══════════════════════════════════════════════════════
router.post('/bulk-margin', requireAdmin, wrap(async (req, res) => {
  const {
    network_id,
    provider,
    data_type,
    ids,
    method      = 'percent',
    amount,
    price_field = 'user_price',
    auto_vtu    = true
  } = req.body || {};

  // Validate
  if (amount === undefined || amount === null) {
    return res.status(400).json({
      success: false,
      msg:     'amount is required'
    });
  }

  const numAmount = Number(amount);
  if (!Number.isFinite(numAmount)) {
    return res.status(400).json({
      success: false,
      msg:     'amount must be a valid number'
    });
  }

  if (!['percent', 'flat', 'exact'].includes(method)) {
    return res.status(400).json({
      success: false,
      msg:     'method must be "percent", "flat", or "exact"'
    });
  }

  if (!['user_price', 'api_user_price', 'all'].includes(price_field)) {
    return res.status(400).json({
      success: false,
      msg:     'price_field must be "user_price", "api_user_price", or "all"'
    });
  }

  // Build WHERE
  const conds  = [];
  const params = [];

  if (Array.isArray(ids) && ids.length) {
    params.push(ids.map(String));
    conds.push(`id = ANY($${params.length}::text[])`);
  } else {
    if (network_id) {
      params.push(Number(network_id));
      conds.push(`network_id = $${params.length}`);
    }
    if (provider) {
      params.push(String(provider).trim());
      conds.push(`provider = $${params.length}`);
    }
    if (data_type) {
      params.push(String(data_type).trim());
      conds.push(`data_type = $${params.length}`);
    }
  }

  // For percent and flat methods we need provider_price
  if (method !== 'exact') {
    conds.push('provider_price IS NOT NULL');
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

  // Fetch affected plans
  const plans = await pool.query(
    `SELECT id, provider_price, user_price, api_user_price, vtu_owner_price
       FROM public.api247_data_plans ${where}`,
    params
  );

  if (!plans.rows.length) {
    return res.status(400).json({
      success: false,
      msg:     'No plans match the given filters'
    });
  }

  // Calculate new prices and update
  let updated = 0;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    for (const plan of plans.rows) {
      const pp = Number(plan.provider_price) || 0;

      // Calculate new price
      let newPrice;
      if (method === 'percent') {
        newPrice = Math.round(pp * (1 + numAmount / 100) * 100) / 100;
      } else if (method === 'flat') {
        newPrice = Math.round((pp + numAmount) * 100) / 100;
      } else {
        // exact
        newPrice = Math.round(numAmount * 100) / 100;
      }

      // Build SET clause
      const sets   = [];
      const pArgs  = [];

      if (price_field === 'user_price' || price_field === 'all') {
        pArgs.push(newPrice);
        sets.push(`user_price = $${pArgs.length}`);
      }
      if (price_field === 'api_user_price' || price_field === 'all') {
        // API price slightly less than user price
        const apiPrice = price_field === 'all'
          ? Math.round(newPrice * 0.97 * 100) / 100  // 3% less than user
          : newPrice;
        pArgs.push(apiPrice);
        sets.push(`api_user_price = $${pArgs.length}`);
      }

      // Auto-calculate vtu_owner_price
      if (toBool(auto_vtu)) {
        const apiForVtu = price_field === 'api_user_price' || price_field === 'all'
          ? newPrice
          : (Number(plan.api_user_price) || null);

        if (apiForVtu) {
          const vtu = calculateVtuOwnerPrice(pp, apiForVtu);
          if (vtu !== null) {
            pArgs.push(vtu);
            sets.push(`vtu_owner_price = $${pArgs.length}`);
          }
        }
      }

      sets.push(`last_updated = now()`);
      pArgs.push(String(plan.id));

      await client.query(
        `UPDATE public.api247_data_plans
            SET ${sets.join(', ')}
          WHERE id = $${pArgs.length}`,
        pArgs
      );
      updated++;
    }

    await client.query('COMMIT');

  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  res.json({
    success:  true,
    updated,
    method,
    amount:   numAmount,
    price_field,
    filters: {
      network_id: network_id || null,
      provider:   provider   || null,
      data_type:  data_type  || null,
      ids:        Array.isArray(ids) ? ids : null
    }
  });
}));


// ═══════════════════════════════════════════════════════
//  POST /auto-calculate
//  Recalculate vtu_owner_price for all plans
//  Formula: provider_price + (api_user_price - provider_price) / 2
// ═══════════════════════════════════════════════════════
router.post('/auto-calculate', requireAdmin, wrap(async (req, res) => {
  const { network_id, provider, ids } = req.body || {};

  const conds  = [];
  const params = [];

  // Must have both provider_price and api_user_price to calculate
  conds.push('provider_price IS NOT NULL');
  conds.push('api_user_price IS NOT NULL');

  if (Array.isArray(ids) && ids.length) {
    params.push(ids.map(String));
    conds.push(`id = ANY($${params.length}::text[])`);
  } else {
    if (network_id) {
      params.push(Number(network_id));
      conds.push(`network_id = $${params.length}`);
    }
    if (provider) {
      params.push(String(provider).trim());
      conds.push(`provider = $${params.length}`);
    }
  }

  const where = `WHERE ${conds.join(' AND ')}`;

  // Update using SQL formula directly for performance
  const result = await pool.query(
    `UPDATE public.api247_data_plans
        SET vtu_owner_price = ROUND(
              (provider_price + (api_user_price - provider_price) / 2.0)::numeric,
              2
            ),
            last_updated = now()
      ${where}
      RETURNING id`,
    params
  );

  res.json({
    success:  true,
    updated:  result.rowCount,
    msg:      `Recalculated vtu_owner_price for ${result.rowCount} plans`
  });
}));


// ═══════════════════════════════════════════════════════
//  POST /copy-prices
//  Copy user/api prices from one provider to another
//  for plans with matching volume + network + type
//
//  Body:
//  {
//    from_provider: "VTU 2",
//    to_provider:   "VTU 3",
//    network_id:    1,         // optional — limit to one network
//    copy_fields:  ["user_price", "api_user_price"],
//    auto_vtu:     true
//  }
// ═══════════════════════════════════════════════════════
router.post('/copy-prices', requireAdmin, wrap(async (req, res) => {
  const {
    from_provider,
    to_provider,
    network_id,
    copy_fields = ['user_price', 'api_user_price'],
    auto_vtu    = true
  } = req.body || {};

  if (!from_provider || !to_provider) {
    return res.status(400).json({
      success: false,
      msg:     'from_provider and to_provider are required'
    });
  }

  if (from_provider === to_provider) {
    return res.status(400).json({
      success: false,
      msg:     'from_provider and to_provider must be different'
    });
  }

  // Validate copy fields
  const validFields = ['user_price', 'api_user_price', 'vtu_owner_price'];
  const fieldsToСopy = copy_fields.filter(f => validFields.includes(f));
  if (!fieldsToСopy.length) {
    return res.status(400).json({
      success: false,
      msg:     `copy_fields must include at least one of: ${validFields.join(', ')}`
    });
  }

  // Fetch source plans (from_provider)
  const sourceWhere = network_id
    ? 'WHERE provider = $1 AND network_id = $2'
    : 'WHERE provider = $1';
  const sourceParams = network_id
    ? [String(from_provider).trim(), Number(network_id)]
    : [String(from_provider).trim()];

  const sourcePlans = await pool.query(
    `SELECT
       network_id, data_type, volume,
       user_price, api_user_price, vtu_owner_price,
       provider_price
     FROM public.api247_data_plans
     ${sourceWhere}
     AND volume IS NOT NULL`,
    sourceParams
  );

  if (!sourcePlans.rows.length) {
    return res.status(400).json({
      success: false,
      msg:     `No plans found for ${from_provider}`
        + (network_id ? ` network_id=${network_id}` : '')
    });
  }

  // Build lookup: network_id + volume + data_type → prices
  const priceMap = {};
  for (const p of sourcePlans.rows) {
    const key = `${p.network_id}__${(p.volume || '').toLowerCase()}__${(p.data_type || '').toLowerCase()}`;
    priceMap[key] = p;
  }

  // Fetch target plans (to_provider)
  const targetWhere = network_id
    ? 'WHERE provider = $1 AND network_id = $2'
    : 'WHERE provider = $1';

  const targetPlans = await pool.query(
    `SELECT id, network_id, data_type, volume, provider_price
       FROM public.api247_data_plans
       ${targetWhere}
       AND volume IS NOT NULL`,
    sourceParams.map((v, i) => i === 0 ? String(to_provider).trim() : v)
  );

  let updated  = 0;
  let skipped  = 0;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    for (const target of targetPlans.rows) {
      const key    = `${target.network_id}__${(target.volume || '').toLowerCase()}__${(target.data_type || '').toLowerCase()}`;
      const source = priceMap[key];

      if (!source) {
        skipped++;
        continue;
      }

      const sets   = [];
      const pArgs  = [];

      for (const field of fieldsToСopy) {
        if (source[field] !== null && source[field] !== undefined) {
          pArgs.push(Number(source[field]));
          sets.push(`${field} = $${pArgs.length}`);
        }
      }

      // Auto vtu
      if (toBool(auto_vtu) && !fieldsToСopy.includes('vtu_owner_price')) {
        const apiP = fieldsToСopy.includes('api_user_price')
          ? Number(source.api_user_price)
          : Number(target.api_user_price || source.api_user_price);
        const vtu = calculateVtuOwnerPrice(
          Number(target.provider_price),
          apiP
        );
        if (vtu !== null) {
          pArgs.push(vtu);
          sets.push(`vtu_owner_price = $${pArgs.length}`);
        }
      }

      if (!sets.length) { skipped++; continue; }

      sets.push(`last_updated = now()`);
      pArgs.push(String(target.id));

      await client.query(
        `UPDATE public.api247_data_plans
            SET ${sets.join(', ')}
          WHERE id = $${pArgs.length}`,
        pArgs
      );
      updated++;
    }

    await client.query('COMMIT');

  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  res.json({
    success:       true,
    updated,
    skipped,
    from_provider,
    to_provider,
    fields_copied: fieldsToСopy,
    msg: `Copied prices from ${from_provider} to ${to_provider} — ${updated} plans updated`
  });
}));


// ═══════════════════════════════════════════════════════
//  GET /export
//  Export pricing as CSV
// ═══════════════════════════════════════════════════════
router.get('/export', requireAdmin, wrap(async (req, res) => {
  const { network_id, provider } = req.query;

  const conds  = [];
  const params = [];

  if (network_id) {
    params.push(Number(network_id));
    conds.push(`network_id = $${params.length}`);
  }
  if (provider) {
    params.push(String(provider).trim());
    conds.push(`provider = $${params.length}`);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

  const result = await pool.query(
    `SELECT
       id,
       network_id,
       network_name,
       name,
       provider,
       data_plan,
       data_type,
       validity,
       volume,
       provider_price,
       user_price,
       api_user_price,
       vtu_owner_price,
       active,
       provider_status,
       last_updated
     FROM public.api247_data_plans
     ${where}
     ORDER BY network_id, provider, name`,
    params
  );

  // Build CSV
  const headers = [
    'ID', 'Network ID', 'Network', 'Plan Name', 'Provider',
    'Plan Code', 'Type', 'Validity', 'Volume',
    'Provider Price', 'User Price', 'API Price', 'VTU Owner Price',
    'Active', 'Provider Status', 'Last Updated'
  ];

  const escape = v => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n')
      ? `"${s.replace(/"/g, '""')}"`
      : s;
  };

  const rows = result.rows.map(r => [
    r.id, r.network_id, r.network_name, r.name, r.provider,
    r.data_plan, r.data_type, r.validity, r.volume,
    r.provider_price, r.user_price, r.api_user_price, r.vtu_owner_price,
    r.active, r.provider_status, r.last_updated
  ].map(escape).join(','));

  const csv = [headers.join(','), ...rows].join('\n');

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="pricing-export-${Date.now()}.csv"`
  );
  res.send(csv);
}));


// ═══════════════════════════════════════════════════════
//  Error handler
// ═══════════════════════════════════════════════════════
router.use((err, _req, res, _next) => {
  if (err?.code === 401) {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  console.error('[pricing.routes]', err);
  res.status(500).json({
    success: false,
    msg:     err.message || 'Internal server error'
  });
});


module.exports = router;
