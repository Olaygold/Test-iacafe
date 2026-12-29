// 
// ═══════════════════════════════════════════════════════════════════
//  Provider Sync API Routes
//
//  All endpoints for the provider sync system
//
//  Mount in your main app.js:
//  const syncRoutes = require('./pricing/routes/provider-sync.routes');
//  app.use('/api/admin/provider-sync', syncRoutes);
//
//  Endpoints:
//  GET  /providers                    → list all providers + status
//  GET  /providers/:name/ping         → ping one provider
//  GET  /networks                     → list your networks
//  GET  /fetch/:provider              → fetch live plans from provider
//  GET  /fetch/:provider/:networkId   → fetch for specific network
//  POST /sync-now                     → manual sync all providers
//  POST /sync-now/:provider           → manual sync one provider
//  GET  /compare                      → compare plans across providers
//  GET  /compare/:networkId           → compare for one network
//  POST /import                       → import one plan into your DB
//  POST /import-bulk                  → import many plans at once
//  GET  /notifications                → get unread notifications
//  GET  /notifications/count          → get unread count
//  POST /notifications/read           → mark notifications as read
//  POST /notifications/dismiss        → dismiss notifications
//  GET  /sync-log                     → sync history
//  GET  /health                       → pricing health warnings
//  GET  /snapshots                    → bulk action snapshot list
//  POST /snapshots/:id/restore        → restore from snapshot
//  DELETE /snapshots/:id              → delete a snapshot
//  GET  /scheduler/status             → scheduler status
// ═══════════════════════════════════════════════════════════════════

'use strict';

const express = require('express');
const router  = express.Router();
const { pool } = require('../../../db');

const {
  fetchProviderPlans,
  comparePlansWithDB,
  compareAcrossProviders,
  syncProvider,
  syncAllProviders,
  importPlan,
  saveBulkSnapshot,
  restoreFromSnapshot,
  getSnapshots,
  pruneOldSnapshots,
  getUnreadNotifications,
  getUnreadCount,
  markNotificationsRead,
  dismissNotifications,
  runHealthChecks,
  getProvidersOnlineStatus
} = require('../services/plan-sync.service');

const {
  getProvidersStatus,
  listSyncProviders,
  YOUR_NETWORKS,
  calculateVtuOwnerPrice
} = require('../config');

let scheduler;
try {
  scheduler = require('../services/sync-scheduler');
} catch (e) {
  console.warn('[provider-sync.routes] Scheduler not loaded:', e.message);
  scheduler = null;
}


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

// ─── Valid providers list ────────────────────────────────
const VALID_PROVIDERS = listSyncProviders(); // ['VTU 2', 'VTU 3']


// ═══════════════════════════════════════════════════════
//  GET /providers
//  List all configured providers with status
// ═══════════════════════════════════════════════════════
router.get('/providers', requireAdmin, wrap(async (req, res) => {
  // Get config status
  const configStatus = getProvidersStatus();

  // Get DB status (last sync, online status)
  const dbResult = await pool.query(
    `SELECT
       provider_name,
       display_name,
       base_url,
       sync_enabled,
       active,
       last_ping_at,
       is_online,
       last_synced_at,
       notes
     FROM public.provider_configs
     ORDER BY provider_name ASC`
  );

  const dbMap = {};
  for (const row of dbResult.rows) {
    dbMap[row.provider_name] = row;
  }

  // Merge config + DB info
  const providers = configStatus.map(config => ({
    ...config,
    sync_enabled:  dbMap[config.providerName]?.sync_enabled  ?? true,
    active:        dbMap[config.providerName]?.active        ?? true,
    last_ping_at:  dbMap[config.providerName]?.last_ping_at  || null,
    is_online:     dbMap[config.providerName]?.is_online     ?? null,
    last_synced_at: dbMap[config.providerName]?.last_synced_at || null,
    notes:         dbMap[config.providerName]?.notes         || null
  }));

  // Get plan counts per provider from DB
  const counts = await pool.query(
    `SELECT
       provider,
       COUNT(*)::int                                    AS total,
       COUNT(*) FILTER (WHERE active = TRUE)::int       AS active_count,
       COUNT(*) FILTER (WHERE active = FALSE)::int      AS inactive_count,
       COUNT(*) FILTER (WHERE provider_status = 'Inactive')::int AS provider_disabled
     FROM public.api247_data_plans
     GROUP BY provider`
  );

  const countMap = {};
  for (const row of counts.rows) {
    countMap[row.provider] = row;
  }

  for (const p of providers) {
    p.plan_counts = countMap[p.providerName] || {
      total: 0, active_count: 0, inactive_count: 0, provider_disabled: 0
    };
  }

  res.json({
    success:   true,
    providers,
    networks:  YOUR_NETWORKS,
    scheduler: scheduler ? scheduler.getStatus() : null
  });
}));


// ═══════════════════════════════════════════════════════
//  GET /providers/:name/ping
//  Ping one provider to check if online
// ═══════════════════════════════════════════════════════
router.get('/providers/:name/ping', requireAdmin, wrap(async (req, res) => {
  const providerName = decodeURIComponent(req.params.name);

  if (!VALID_PROVIDERS.includes(providerName)) {
    return res.status(400).json({
      success: false,
      msg:     `Invalid provider. Valid: ${VALID_PROVIDERS.join(', ')}`
    });
  }

  const results = await getProvidersOnlineStatus();
  const result  = results[providerName];

  if (!result) {
    return res.status(500).json({
      success: false,
      msg:     'Ping failed — no result returned'
    });
  }

  res.json({
    success:  true,
    provider: providerName,
    ...result
  });
}));


// ═══════════════════════════════════════════════════════
//  GET /networks
//  List your configured networks
// ═══════════════════════════════════════════════════════
router.get('/networks', requireAdmin, wrap(async (_req, res) => {
  const networks = Object.values(YOUR_NETWORKS);

  // Add plan counts from DB
  const counts = await pool.query(
    `SELECT
       network_id,
       COUNT(*)::int                               AS total,
       COUNT(*) FILTER (WHERE active = TRUE)::int  AS active_count
     FROM public.api247_data_plans
     GROUP BY network_id`
  );

  const countMap = {};
  for (const row of counts.rows) {
    countMap[row.network_id] = row;
  }

  const result = networks.map(n => ({
    ...n,
    total_plans:  countMap[n.id]?.total        || 0,
    active_plans: countMap[n.id]?.active_count || 0
  }));

  res.json({ success: true, networks: result });
}));


// ═══════════════════════════════════════════════════════
//  GET /fetch/:provider
//  GET /fetch/:provider/:networkId
//
//  Fetch LIVE plans from provider and compare with your DB
//  Does NOT save anything — just shows comparison
// ═══════════════════════════════════════════════════════
router.get('/fetch/:provider', requireAdmin, wrap(async (req, res) => {
  const providerName = decodeURIComponent(req.params.provider);
  const networkId    = req.query.networkId
    ? Number(req.query.networkId)
    : null;

  if (!VALID_PROVIDERS.includes(providerName)) {
    return res.status(400).json({
      success: false,
      msg:     `Invalid provider. Valid: ${VALID_PROVIDERS.join(', ')}`
    });
  }

  if (networkId && !YOUR_NETWORKS[networkId]) {
    return res.status(400).json({
      success: false,
      msg:     `Invalid networkId. Valid: ${Object.keys(YOUR_NETWORKS).join(', ')}`
    });
  }

  const comparison = await comparePlansWithDB(providerName, networkId);

  // Flatten all results into one array for the frontend table
  const allPlans = [
    ...comparison.results.matched.map(item => ({
      ...item,
      display_status: 'matched'
    })),
    ...comparison.results.price_changed.map(item => ({
      ...item,
      display_status: 'price_changed'
    })),
    ...comparison.results.new_plans.map(item => ({
      ...item,
      display_status: 'new'
    })),
    ...comparison.results.provider_disabled.map(item => ({
      ...item,
      display_status: 'provider_disabled'
    })),
    ...(comparison.results.not_in_provider || []).map(item => ({
      ...item,
      display_status: 'not_in_provider'
    }))
  ];

  res.json({
    success:    true,
    provider:   providerName,
    network_id: networkId,
    summary:    comparison.summary,
    plans:      allPlans
  });
}));

// Alias with networkId in path
router.get('/fetch/:provider/:networkId', requireAdmin, wrap(async (req, res) => {
  req.query.networkId = req.params.networkId;
  return router.handle(
    Object.assign(req, { url: `/fetch/${req.params.provider}` }),
    res,
    () => {}
  );
}));


// ═══════════════════════════════════════════════════════
//  POST /sync-now
//  Manually trigger sync for ALL providers
// ═══════════════════════════════════════════════════════
router.post('/sync-now', requireAdmin, wrap(async (req, res) => {
  const { background = false } = req.body || {};

  if (scheduler) {
    try {
      const result = await scheduler.triggerManualSync({ background: !!background });
      return res.json({ success: true, ...result });
    } catch (e) {
      // If scheduler says already running
      if (e.message.includes('already running')) {
        return res.status(409).json({
          success: false,
          msg:     e.message,
          status:  scheduler.getStatus()
        });
      }
      throw e;
    }
  }

  // Fallback if scheduler not available
  const result = await syncAllProviders({ triggerType: 'manual' });
  res.json({ success: true, result });
}));


// ═══════════════════════════════════════════════════════
//  POST /sync-now/:provider
//  Manually trigger sync for ONE provider
// ═══════════════════════════════════════════════════════
router.post('/sync-now/:provider', requireAdmin, wrap(async (req, res) => {
  const providerName = decodeURIComponent(req.params.provider);
  const { networkId } = req.body || {};

  if (!VALID_PROVIDERS.includes(providerName)) {
    return res.status(400).json({
      success: false,
      msg:     `Invalid provider. Valid: ${VALID_PROVIDERS.join(', ')}`
    });
  }

  const result = await syncProvider(providerName, {
    networkId:   networkId ? Number(networkId) : null,
    triggerType: 'manual'
  });

  res.json({ success: true, result });
}));


// ═══════════════════════════════════════════════════════
//  GET /compare
//  GET /compare/:networkId
//  Compare plans across all providers side by side
// ═══════════════════════════════════════════════════════
router.get('/compare', requireAdmin, wrap(async (req, res) => {
  const networkId = req.query.networkId
    ? Number(req.query.networkId)
    : null;

  const result = await compareAcrossProviders(networkId);

  res.json({
    success: true,
    ...result
  });
}));

router.get('/compare/:networkId', requireAdmin, wrap(async (req, res) => {
  const networkId = Number(req.params.networkId);

  if (!YOUR_NETWORKS[networkId]) {
    return res.status(400).json({
      success: false,
      msg:     `Invalid networkId. Valid: ${Object.keys(YOUR_NETWORKS).join(', ')}`
    });
  }

  const result = await compareAcrossProviders(networkId);
  res.json({ success: true, ...result });
}));


// ═══════════════════════════════════════════════════════
//  POST /import
//  Import one plan from provider into your DB
//
//  Body:
//  {
//    provider:        "VTU 3",
//    provider_plan_id: "abc123",
//    user_price:       300,
//    api_user_price:   280,
//    vtu_owner_price:  265,   // optional — auto-calculated if not sent
//    active:           true
//  }
// ═══════════════════════════════════════════════════════
router.post('/import', requireAdmin, wrap(async (req, res) => {
  const {
    provider,
    provider_plan_id,
    user_price,
    api_user_price,
    vtu_owner_price,
    active = true
  } = req.body || {};

  if (!provider || !provider_plan_id) {
    return res.status(400).json({
      success: false,
      msg:     'provider and provider_plan_id are required'
    });
  }

  if (!VALID_PROVIDERS.includes(String(provider).trim())) {
    return res.status(400).json({
      success: false,
      msg:     `Invalid provider. Valid: ${VALID_PROVIDERS.join(', ')}`
    });
  }

  const plan = await importPlan(
    String(provider).trim(),
    String(provider_plan_id).trim(),
    {
      user_price:     user_price     !== undefined ? Number(user_price)     : null,
      api_user_price: api_user_price !== undefined ? Number(api_user_price) : null,
      vtu_owner_price: vtu_owner_price !== undefined ? Number(vtu_owner_price) : null,
      active: active !== false
    }
  );

  res.json({
    success: true,
    plan,
    msg: `Plan imported successfully. DB ID: ${plan.id}`
  });
}));


// ═══════════════════════════════════════════════════════
//  POST /import-bulk
//  Import many plans at once
//
//  Body:
//  {
//    provider: "VTU 3",
//    plans: [
//      {
//        provider_plan_id: "abc123",
//        user_price:       300,
//        api_user_price:   280,
//        active:           true
//      },
//      ...
//    ],
//    // Optional defaults applied to all plans
//    default_markup_percent: 20,   // add 20% to provider price
//    default_api_markup:     15,   // API price = provider + 15%
//    active: true
//  }
// ═══════════════════════════════════════════════════════
router.post('/import-bulk', requireAdmin, wrap(async (req, res) => {
  const {
    provider,
    plans,
    default_markup_percent,
    default_api_markup,
    active = true
  } = req.body || {};

  if (!provider) {
    return res.status(400).json({
      success: false,
      msg:     'provider is required'
    });
  }

  if (!Array.isArray(plans) || !plans.length) {
    return res.status(400).json({
      success: false,
      msg:     'plans must be a non-empty array'
    });
  }

  if (!VALID_PROVIDERS.includes(String(provider).trim())) {
    return res.status(400).json({
      success: false,
      msg:     `Invalid provider. Valid: ${VALID_PROVIDERS.join(', ')}`
    });
  }

  // Fetch all plans from provider once
  const { plans: providerPlans } = await fetchProviderPlans(
    String(provider).trim()
  );

  const providerPlanMap = {};
  for (const p of providerPlans) {
    providerPlanMap[String(p.provider_plan_id)] = p;
  }

  const results = {
    imported: [],
    failed:   [],
    skipped:  []
  };

  for (const planRequest of plans) {
    const planId    = String(planRequest.provider_plan_id || '').trim();
    const provPlan  = providerPlanMap[planId];

    if (!planId) {
      results.failed.push({
        provider_plan_id: planId,
        error: 'provider_plan_id is required'
      });
      continue;
    }

    if (!provPlan) {
      results.failed.push({
        provider_plan_id: planId,
        error: `Plan "${planId}" not found in ${provider} live plans`
      });
      continue;
    }

    // Calculate prices
    let userPrice   = planRequest.user_price     !== undefined
      ? Number(planRequest.user_price)
      : null;
    let apiPrice    = planRequest.api_user_price  !== undefined
      ? Number(planRequest.api_user_price)
      : null;
    let vtuPrice    = planRequest.vtu_owner_price !== undefined
      ? Number(planRequest.vtu_owner_price)
      : null;

    // Apply default markup if no price specified
    if (userPrice === null && default_markup_percent) {
      userPrice = Math.round(
        provPlan.provider_price * (1 + Number(default_markup_percent) / 100) * 100
      ) / 100;
    }

    if (apiPrice === null && default_api_markup) {
      apiPrice = Math.round(
        provPlan.provider_price * (1 + Number(default_api_markup) / 100) * 100
      ) / 100;
    }

    // Auto-calculate vtu_owner_price
    if (vtuPrice === null && apiPrice) {
      vtuPrice = calculateVtuOwnerPrice(provPlan.provider_price, apiPrice);
    }

    try {
      // Check if already exists
      const existing = await pool.query(
        `SELECT id FROM public.api247_data_plans
          WHERE provider = $1 AND provider_plan_id = $2`,
        [String(provider).trim(), planId]
      );

      if (existing.rows.length) {
        results.skipped.push({
          provider_plan_id: planId,
          existing_id:      existing.rows[0].id,
          reason:           'Already in database'
        });
        continue;
      }

      // Insert
      const inserted = await pool.query(
        `INSERT INTO public.api247_data_plans
           (network_id, network_name, data_plan, name, data_type, validity,
            volume, provider_price, user_price, api_user_price, vtu_owner_price,
            active, provider, provider_plan_id, provider_status,
            last_synced_at, sync_provider_price, last_updated)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),$16,now())
         RETURNING id, name, provider, network_name`,
        [
          provPlan.network_id,
          provPlan.network_name,
          planId,
          provPlan.plan_name,
          provPlan.data_type    || null,
          provPlan.validity     || null,
          provPlan.volume       || null,
          provPlan.provider_price,
          userPrice,
          apiPrice,
          vtuPrice,
          planRequest.active !== undefined ? !!planRequest.active : !!active,
          String(provider).trim(),
          planId,
          provPlan.provider_status || 'Active',
          provPlan.provider_price
        ]
      );

      results.imported.push(inserted.rows[0]);

    } catch (e) {
      results.failed.push({
        provider_plan_id: planId,
        error:            e.message
      });
    }
  }

  res.json({
    success:  true,
    summary: {
      total:    plans.length,
      imported: results.imported.length,
      skipped:  results.skipped.length,
      failed:   results.failed.length
    },
    results
  });
}));


// ═══════════════════════════════════════════════════════
//  GET /notifications
//  Get unread price change notifications
// ═══════════════════════════════════════════════════════
router.get('/notifications', requireAdmin, wrap(async (req, res) => {
  const limit = Math.min(100, parseInt(req.query.limit || '50', 10));
  const notifications = await getUnreadNotifications(limit);

  res.json({
    success: true,
    count:   notifications.length,
    data:    notifications
  });
}));


// ═══════════════════════════════════════════════════════
//  GET /notifications/count
//  Get unread notification count (for bell badge)
// ═══════════════════════════════════════════════════════
router.get('/notifications/count', requireAdmin, wrap(async (_req, res) => {
  const count = await getUnreadCount();
  res.json({ success: true, count });
}));


// ═══════════════════════════════════════════════════════
//  POST /notifications/read
//  Mark notifications as read
//
//  Body: { ids: [1, 2, 3] }  OR  {} to mark ALL read
// ═══════════════════════════════════════════════════════
router.post('/notifications/read', requireAdmin, wrap(async (req, res) => {
  const { ids = [] } = req.body || {};
  const count = await markNotificationsRead(ids);
  res.json({ success: true, marked_read: count });
}));


// ═══════════════════════════════════════════════════════
//  POST /notifications/dismiss
//  Dismiss notifications (hide from list)
//
//  Body: { ids: [1, 2, 3] }  OR  {} to dismiss ALL
// ═══════════════════════════════════════════════════════
router.post('/notifications/dismiss', requireAdmin, wrap(async (req, res) => {
  const { ids = [] } = req.body || {};
  const count = await dismissNotifications(ids);
  res.json({ success: true, dismissed: count });
}));


// ═══════════════════════════════════════════════════════
//  GET /sync-log
//  Get sync history
// ═══════════════════════════════════════════════════════
router.get('/sync-log', requireAdmin, wrap(async (req, res) => {
  const limit  = Math.min(100, parseInt(req.query.limit   || '50', 10));
  const offset = Math.max(0,   parseInt(req.query.offset  || '0',  10));
  const provider = req.query.provider || null;

  const params = [limit, offset];
  const where  = provider ? `WHERE provider = $3` : '';
  if (provider) params.push(provider);

  const result = await pool.query(
    `SELECT
       id,
       provider,
       network_id,
       network_name,
       plans_checked,
       plans_matched,
       plans_changed,
       plans_new,
       plans_disabled,
       trigger_type,
       duration_ms,
       success,
       error_message,
       created_at
     FROM public.sync_log
     ${where}
     ORDER BY created_at DESC
     LIMIT $1 OFFSET $2`,
    params
  );

  const total = await pool.query(
    `SELECT COUNT(*)::int AS c FROM public.sync_log ${where}`,
    provider ? [provider] : []
  );

  res.json({
    success: true,
    data:    result.rows,
    total:   total.rows[0].c,
    limit,
    offset
  });
}));


// ═══════════════════════════════════════════════════════
//  GET /health
//  Run pricing health checks
// ═══════════════════════════════════════════════════════
router.get('/health', requireAdmin, wrap(async (_req, res) => {
  const health = await runHealthChecks();
  res.json({ success: true, ...health });
}));


// ═══════════════════════════════════════════════════════
//  GET /snapshots
//  List bulk action snapshots (for undo)
// ═══════════════════════════════════════════════════════
router.get('/snapshots', requireAdmin, wrap(async (req, res) => {
  const limit = Math.min(50, parseInt(req.query.limit || '20', 10));
  const snapshots = await getSnapshots(limit);
  res.json({ success: true, data: snapshots, count: snapshots.length });
}));


// ═══════════════════════════════════════════════════════
//  POST /snapshots/:id/restore
//  Restore plans to state before bulk action
// ═══════════════════════════════════════════════════════
router.post('/snapshots/:id/restore', requireAdmin, wrap(async (req, res) => {
  const snapshotId = parseInt(req.params.id, 10);

  if (!Number.isFinite(snapshotId)) {
    return res.status(400).json({
      success: false,
      msg:     'Invalid snapshot ID'
    });
  }

  const result = await restoreFromSnapshot(snapshotId);
  res.json(result);
}));


// ═══════════════════════════════════════════════════════
//  DELETE /snapshots/:id
//  Delete a specific snapshot
// ═══════════════════════════════════════════════════════
router.delete('/snapshots/:id', requireAdmin, wrap(async (req, res) => {
  const snapshotId = parseInt(req.params.id, 10);

  if (!Number.isFinite(snapshotId)) {
    return res.status(400).json({
      success: false,
      msg:     'Invalid snapshot ID'
    });
  }

  const result = await pool.query(
    `DELETE FROM public.bulk_snapshots WHERE id = $1`,
    [snapshotId]
  );

  if (!result.rowCount) {
    return res.status(404).json({
      success: false,
      msg:     'Snapshot not found'
    });
  }

  res.json({ success: true, deleted: result.rowCount });
}));


// ═══════════════════════════════════════════════════════
//  GET /scheduler/status
//  Get scheduler status + next run time
// ═══════════════════════════════════════════════════════
router.get('/scheduler/status', requireAdmin, wrap(async (_req, res) => {
  if (!scheduler) {
    return res.json({
      success:   true,
      available: false,
      msg:       'Scheduler not loaded — check node-cron installation'
    });
  }

  res.json({
    success:   true,
    available: true,
    status:    scheduler.getStatus()
  });
}));


// ═══════════════════════════════════════════════════════
//  Error handler
// ═══════════════════════════════════════════════════════
router.use((err, _req, res, _next) => {
  if (err?.code === 401) {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  console.error('[provider-sync.routes]', err);
  res.status(500).json({
    success: false,
    msg:     err.message || 'Internal server error'
  });
});


module.exports = router;
