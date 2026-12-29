

// server/api247-plans.admin.js
'use strict';

const express = require('express');
const { types } = require('pg');
const path = require('path');
const router = express.Router();

// ─── Safe DB Loader ─────────────────────────────────────
let pool;
const dbPaths = ['../db', './db', '../../db', '../../../db', path.resolve(__dirname, '../db')];
for (const p of dbPaths) {
  try {
    const m = require(p);
    pool = m.pool || m;
    break;
  } catch (_) {}
}
if (!pool) {
  console.error('[plans-admin-api] CRITICAL: Cannot find db module. Tried:', dbPaths);
  throw new Error('Cannot find database module');
}

// ─── Dynamic Service Loader ─────────────────────────────
let syncService;
try {
  syncService = require('./pricing/services/plan-sync.service');
} catch (e) {
  console.warn('[plans-admin-api] plan-sync service not loaded:', e.message);
  syncService = {
    saveBulkSnapshot: async () => ({ id: null }),
    restoreFromSnapshot: async () => ({ success: false, restored: 0 }),
    runHealthChecks: async () => ({ total_plans_with_warnings: 0, all_warnings: [] })
  };
}

const { calculateVtuOwnerPrice, YOUR_NETWORKS } = require('./pricing/config');

types.setTypeParser(1700, v => v === null ? null : parseFloat(v));

function requireAdmin(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const toBool = v => {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'boolean') return v;
  return ['1', 'true', 'yes', 'y', 't'].includes(String(v).toLowerCase());
};

async function findPricingRule(client, provider, networkId, dataType) {
  const query = `
    SELECT * FROM public.provider_pricing_rules
     WHERE provider = $1 AND active = TRUE
       AND (network_id IS NULL OR network_id = $2)
       AND (data_type IS NULL OR data_type = $3)
     ORDER BY priority DESC, id ASC LIMIT 1
  `;
  const { rows } = await client.query(query, [provider, networkId || null, dataType || null]);
  return rows[0] || null;
}

// =========================================================================
//  SECTION 1: PLAN CRUD ENDPOINTS
// =========================================================================

router.get('/', requireAdmin, wrap(async (req, res) => {
  const { q, provider, network_id, data_type, active, price_override, sync_protected, is_fallback } = req.query;
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const limit = Math.min(200, Math.max(1, parseInt(req.query.pageSize || '20', 10)));
  const offset = (page - 1) * limit;

  const conds = [];
  const params = [];

  if (q) {
    params.push(`%${q}%`);
    conds.push(`(t.name ILIKE $${params.length} OR t.data_plan ILIKE $${params.length} OR t.provider_plan_id ILIKE $${params.length})`);
  }
  if (provider) {
    params.push(provider);
    conds.push(`t.provider = $${params.length}`);
  }
  if (network_id) {
    params.push(parseInt(network_id, 10));
    conds.push(`t.network_id = $${params.length}`);
  }
  if (data_type) {
    params.push(data_type);
    conds.push(`t.data_type = $${params.length}`);
  }
  if (active !== undefined) {
    params.push(toBool(active));
    conds.push(`t.active = $${params.length}`);
  }
  if (price_override !== undefined) {
    params.push(toBool(price_override));
    conds.push(`t.price_override = $${params.length}`);
  }
  if (sync_protected !== undefined) {
    params.push(toBool(sync_protected));
    conds.push(`t.sync_protected = $${params.length}`);
  }
  if (is_fallback !== undefined) {
    params.push(toBool(is_fallback));
    conds.push(`t.is_fallback = $${params.length}`);
  }

  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

  const totalRes = await pool.query(`SELECT COUNT(*)::int AS count FROM public.api247_data_plans t ${where}`, params);
  
  params.push(limit, offset);
  const dataRes = await pool.query(
    `SELECT t.*, 
            CASE 
              WHEN t.user_price > 0 AND t.provider_price > 0 THEN ROUND((t.user_price - t.provider_price)::numeric, 2) 
              ELSE 0 
            END AS user_margin
       FROM public.api247_data_plans t 
       ${where} 
       ORDER BY t.network_id, t.volume::bytea, t.id DESC 
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  res.json({ success: true, data: dataRes.rows, total: totalRes.rows[0].count, page, pageSize: limit });
}));

router.post('/', requireAdmin, wrap(async (req, res) => {
  const { network_id, network_name, data_plan, name, data_type, volume, validity, telecom_price, provider_price, user_price, api_user_price, vtu_owner_price, active, provider, sync_protected } = req.body;

  const r = await pool.query(
    `INSERT INTO public.api247_data_plans 
       (network_id, network_name, data_plan, name, data_type, volume, validity, telecom_price, provider_price, user_price, api_user_price, vtu_owner_price, active, provider, price_override, sync_protected) 
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, TRUE, $15) RETURNING *`,
    [network_id, network_name, data_plan, name, data_type, volume, validity, telecom_price, provider_price, user_price, api_user_price, vtu_owner_price, active !== false, provider, !!toBool(sync_protected)]
  );
  res.json({ success: true, plan: r.rows[0] });
}));

router.patch('/:id', requireAdmin, wrap(async (req, res) => {
  const { id } = req.params;
  const fields = ['network_id', 'network_name', 'data_plan', 'name', 'data_type', 'volume', 'validity', 'telecom_price', 'provider_price', 'user_price', 'api_user_price', 'vtu_owner_price', 'active', 'provider', 'price_override', 'sync_protected', 'is_fallback'];
  
  const set = [];
  const params = [];
  
  for (const f of fields) {
    if (req.body[f] !== undefined) {
      let val = req.body[f];
      if (['active', 'price_override', 'sync_protected', 'is_fallback'].includes(f)) {
        val = toBool(val);
      }
      params.push(val);
      set.push(`${f} = $${params.length}`);
    }
  }

  if (!set.length) return res.status(400).json({ success: false, msg: 'No fields provided to update.' });

  params.push(String(id));
  const r = await pool.query(`UPDATE public.api247_data_plans SET ${set.join(', ')}, last_updated = NOW() WHERE id::text = $${params.length} RETURNING *`, params);
  
  if (!r.rows.length) return res.status(404).json({ success: false, msg: 'Plan not found' });
  res.json({ success: true, plan: r.rows[0] });
}));

router.delete('/:id', requireAdmin, wrap(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM public.plan_merge_members WHERE plan_id::text = $1::text`, [String(req.params.id)]);
    const r = await client.query(`DELETE FROM public.api247_data_plans WHERE id::text = $1::text`, [String(req.params.id)]);
    await client.query('COMMIT');
    
    if (!r.rowCount) return res.status(404).json({ success: false, msg: 'Plan not found' });
    res.json({ success: true, deleted: r.rowCount });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

router.get('/meta/distincts', requireAdmin, wrap(async (_req, res) => {
  const [networks, dataTypes, providers] = await Promise.all([
    pool.query(`
      SELECT network_id, network_name, COUNT(*)::int AS count
        FROM public.api247_data_plans
       GROUP BY network_id, network_name
       ORDER BY network_id ASC
    `),
    pool.query(`
      SELECT COALESCE(data_type,'') AS data_type, COUNT(*)::int AS count
        FROM public.api247_data_plans
       GROUP BY COALESCE(data_type,'')
       ORDER BY 1
    `),
    pool.query(`
      SELECT provider,
             COUNT(*)::int                                    AS total_plans,
             COUNT(*) FILTER (WHERE active = TRUE)::int       AS active_plans,
             COUNT(*) FILTER (WHERE active = FALSE)::int      AS inactive_plans,
             MIN(provider_price)                              AS min_price,
             MAX(provider_price)                              AS max_price
        FROM public.api247_data_plans
       GROUP BY provider
       ORDER BY provider ASC
    `)
  ]);

  res.json({
    success: true,
    networks: networks.rows,
    data_types: dataTypes.rows,
    providers: providers.rows
  });
}));

// =========================================================================
//  SECTION 2: PRICING RULES ENDPOINTS
// =========================================================================

router.get('/rules', requireAdmin, wrap(async (_req, res) => {
  const r = await pool.query(`SELECT * FROM public.provider_pricing_rules ORDER BY provider, priority DESC, network_id`);
  res.json({ success: true, data: r.rows });
}));

router.post('/rules', requireAdmin, wrap(async (req, res) => {
  const { provider, network_id, data_type, user_price_pct, api_price_pct, vtu_price_pct, active } = req.body;
  
  let priority = 1;
  if (network_id) priority = 2;
  if (network_id && data_type) priority = 3;

  const query = `
    INSERT INTO public.provider_pricing_rules 
      (provider, network_id, data_type, user_price_pct, api_price_pct, vtu_price_pct, active, priority) 
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) 
    ON CONFLICT (provider, COALESCE(network_id, -1), COALESCE(data_type, '__ALL__')) 
    DO UPDATE SET 
      user_price_pct = EXCLUDED.user_price_pct, 
      api_price_pct = EXCLUDED.api_price_pct, 
      vtu_price_pct = EXCLUDED.vtu_price_pct, 
      active = EXCLUDED.active, 
      priority = EXCLUDED.priority,
      updated_at = NOW() 
    RETURNING *
  `;
  const r = await pool.query(query, [provider, network_id || null, data_type || null, user_price_pct, api_price_pct, vtu_price_pct || null, active !== false, priority]);
  res.json({ success: true, rule: r.rows[0] });
}));

router.delete('/rules/:id', requireAdmin, wrap(async (req, res) => {
  const r = await pool.query(`DELETE FROM public.provider_pricing_rules WHERE id = $1`, [req.params.id]);
  if (!r.rowCount) return res.status(404).json({ success: false, msg: 'Rule not found' });
  res.json({ success: true, deleted: r.rowCount });
}));

// =========================================================================
//  SECTION 3: PLAN MERGES ENDPOINTS
// =========================================================================

router.get('/merges', requireAdmin, wrap(async (_req, res) => {
  // Safe ::text JOIN cast prevents bigint = text operator errors
  const r = await pool.query(
    `SELECT pm.*, 
            json_agg(json_build_object('id', p.id, 'name', p.name, 'provider', p.provider, 'data_plan', p.data_plan, 'provider_price', p.provider_price)) AS plans
       FROM public.plan_merges pm
       LEFT JOIN public.plan_merge_members pmm ON pmm.merge_id = pm.id
       LEFT JOIN public.api247_data_plans p ON p.id::text = pmm.plan_id::text
      GROUP BY pm.id`
  );
  res.json({ success: true, data: r.rows });
}));

router.post('/merges', requireAdmin, wrap(async (req, res) => {
  const { merge_name, description, plan_ids, selected_main_plan_id, custom_plan_code } = req.body;

  if (!plan_ids || !Array.isArray(plan_ids) || plan_ids.length < 2) {
    return res.status(400).json({ success: false, msg: 'Merges require at least 2 database plans.' });
  }

  const primaryCode = custom_plan_code ? custom_plan_code : String(selected_main_plan_id);
  if (!primaryCode) return res.status(400).json({ success: false, msg: 'A Main Plan ID or Custom Plan Code is required.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const mRes = await client.query(
      `INSERT INTO public.plan_merges (merge_name, description, active, primary_plan_id, created_at, updated_at) 
       VALUES ($1, $2, TRUE, $3, NOW(), NOW()) RETURNING id`,
      [merge_name, description || '', primaryCode]
    );
    const mergeId = mRes.rows[0].id;

    for (let i = 0; i < plan_ids.length; i++) {
      const pId = String(plan_ids[i]);
      await client.query(`INSERT INTO public.plan_merge_members (merge_id, plan_id, priority) VALUES ($1, $2, $3)`, [mergeId, pId, i + 1]);
      await client.query(`UPDATE public.api247_data_plans SET is_fallback = TRUE WHERE id::text = $1::text`, [pId]);
    }

    if (selected_main_plan_id) {
      await client.query(`UPDATE public.api247_data_plans SET is_fallback = FALSE WHERE id::text = $1::text`, [String(selected_main_plan_id)]);
    }

    await client.query('COMMIT');
    res.json({ success: true, mergeId });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ success: false, msg: e.message });
  } finally {
    client.release();
  }
}));

router.delete('/merges/:id', requireAdmin, wrap(async (req, res) => {
  const { id } = req.params;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const members = await client.query(`SELECT plan_id FROM public.plan_merge_members WHERE merge_id = $1`, [id]);
    const memberIds = members.rows.map(r => String(r.plan_id)).filter(Boolean);

    await client.query(`DELETE FROM public.plan_merge_members WHERE merge_id = $1`, [id]);
    await client.query(`DELETE FROM public.plan_merges WHERE id = $1`, [id]);

    if (memberIds.length) {
      await client.query(`UPDATE public.api247_data_plans SET is_fallback = FALSE WHERE id::text = ANY($1::text[])`, [memberIds]);
    }

    await client.query('COMMIT');
    res.json({ success: true, msg: 'Merged group dissolved successfully' });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ success: false, msg: e.message });
  } finally {
    client.release();
  }
}));

// =========================================================================
//  SECTION 4: UNIVERSAL BULK ACTIONS SYSTEM
// =========================================================================

router.post('/bulk-action', requireAdmin, wrap(async (req, res) => {
  const { filters, action, actionValue, excludePlanIds } = req.body;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const conds = [];
    const params = [];

    // Safe ::text[] array casting prevents bigint = text error
    if (filters?.ids && Array.isArray(filters.ids) && filters.ids.length > 0) {
      params.push(filters.ids.map(String));
      conds.push(`id::text = ANY($${params.length}::text[])`);
    }
    if (filters?.provider) {
      params.push(filters.provider);
      conds.push(`provider = $${params.length}`);
    }
    if (filters?.network_id) {
      params.push(parseInt(filters.network_id, 10));
      conds.push(`network_id = $${params.length}`);
    }
    if (filters?.data_type) {
      params.push(filters.data_type);
      conds.push(`data_type = $${params.length}`);
    }
    if (filters?.active !== undefined && filters?.active !== '') {
      params.push(toBool(filters.active));
      conds.push(`active = $${params.length}`);
    }
    if (excludePlanIds && Array.isArray(excludePlanIds) && excludePlanIds.length > 0) {
      params.push(excludePlanIds.map(String));
      conds.push(`id::text != ANY($${params.length}::text[])`);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const { rows: affectedPlans } = await client.query(`SELECT * FROM public.api247_data_plans ${where} FOR UPDATE`, params);

    if (!affectedPlans.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, msg: 'No plans matched selection criteria.' });
    }

    const affectedIds = affectedPlans.map(p => String(p.id));

    // Save snapshot state
    await syncService.saveBulkSnapshot(
      `Bulk Action: ${action}`,
      `Mutated ${affectedIds.length} plans. Value: ${actionValue || 'N/A'}`,
      { target: filters?.target || 'custom', ...filters },
      affectedIds
    );

    let updatedCount = 0;

    for (const plan of affectedPlans) {
      let updateFields = [];
      let upParams = [];

      switch (action) {
        case 'enable':
          updateFields.push('active = TRUE');
          break;
        case 'disable':
          updateFields.push('active = FALSE');
          break;
        case 'lock':
          updateFields.push('sync_protected = TRUE');
          break;
        case 'unlock':
          updateFields.push('sync_protected = FALSE');
          break;
        case 'set_override':
          updateFields.push('price_override = TRUE');
          break;
        case 'unset_override':
          updateFields.push('price_override = FALSE');
          break;
        case 'delete':
          await client.query(`DELETE FROM public.api247_data_plans WHERE id::text = $1::text`, [String(plan.id)]);
          updatedCount++;
          continue;

        case 'set_price_fixed':
          const fAmt = Number(actionValue);
          if (!isNaN(fAmt)) {
            updateFields.push('user_price = $1', 'price_override = TRUE');
            upParams.push(fAmt);
          }
          break;

        case 'set_price_margin_fixed':
          const mFixed = Number(actionValue);
          if (!isNaN(mFixed) && plan.provider_price) {
            const uPrice = Number((Number(plan.provider_price) + mFixed).toFixed(2));
            updateFields.push('user_price = $1', 'price_override = TRUE');
            upParams.push(uPrice);
          }
          break;

        case 'set_price_margin_pct':
          const mPct = Number(actionValue);
          if (!isNaN(mPct) && plan.provider_price) {
            const uPrice = Number((Number(plan.provider_price) * (1 + mPct / 100)).toFixed(2));
            updateFields.push('user_price = $1', 'price_override = TRUE');
            upParams.push(uPrice);
          }
          break;

        case 'recalculate':
          if (!plan.price_override && plan.telecom_price > 0) {
            const rule = await findPricingRule(client, plan.provider, plan.network_id, plan.data_type);
            if (rule) {
              const telePrice = Number(plan.telecom_price);
              const uPrice = Number(((telePrice * rule.user_price_pct) / 100).toFixed(2));
              const aPrice = Number(((telePrice * rule.api_price_pct) / 100).toFixed(2));
              const vPrice = rule.vtu_price_pct 
                ? Number(((telePrice * rule.vtu_price_pct) / 100).toFixed(2))
                : calculateVtuOwnerPrice(plan.provider_price, aPrice);

              updateFields.push('user_price = $1', 'api_user_price = $2', 'vtu_owner_price = $3');
              upParams.push(uPrice, aPrice, vPrice);
            }
          }
          break;
      }

      if (updateFields.length) {
        upParams.push(String(plan.id));
        await client.query(`UPDATE public.api247_data_plans SET ${updateFields.join(', ')}, last_updated = NOW() WHERE id::text = $${upParams.length}::text`, upParams);
        updatedCount++;
      }
    }

    await client.query('COMMIT');
    res.json({ success: true, updated: updatedCount });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ success: false, msg: e.message });
  } finally {
    client.release();
  }
}));

router.post('/bulk-action/undo', requireAdmin, wrap(async (req, res) => {
  const { snapshotId } = req.body;
  if (!snapshotId) return res.status(400).json({ success: false, msg: 'Snapshot ID required' });
  const result = await syncService.restoreFromSnapshot(snapshotId);
  res.json(result);
}));

// =========================================================================
//  SECTION 5: DIAGNOSTICS & SYSTEM CONTROL ENDPOINTS
// =========================================================================

router.post('/sync-manual', requireAdmin, wrap(async (_req, res) => {
  const scheduler = require('./pricing/services/sync-scheduler');
  scheduler.triggerManual({ background: true });
  res.json({ success: true, msg: 'Sync job kicked off successfully in background.' });
}));

router.get('/diagnostics', requireAdmin, wrap(async (_req, res) => {
  const data = await syncService.runHealthChecks();
  res.json(data);
}));

module.exports = router;
