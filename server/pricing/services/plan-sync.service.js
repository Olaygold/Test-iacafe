// server/pricing/services/plan-sync.service.js
'use strict';

const path = require('path');

// ─── Safe DB Loader ─────────────────────────────────────
let pool;
const dbPaths = ['../../../db', '../../db', '../db', '../../../../db', path.resolve(__dirname, '../../../db')];
for (const p of dbPaths) {
  try {
    const m = require(p);
    pool = m.pool || m;
    break;
  } catch (_) {}
}
if (!pool) {
  console.error('[plan-sync] CRITICAL: Cannot find db module. Tried:', dbPaths);
  throw new Error('Cannot find database module');
}

const {
  calculateVtuOwnerPrice,
  SYNC_SETTINGS,
  NOTIFICATION_TYPES,
  YOUR_NETWORKS,
  getProviderSyncConfig
} = require('../config');

// Logger
const DEBUG = String(process.env.DEVAPI_DEBUG || '').toLowerCase() === 'true';
function log(...a)  { if (DEBUG) console.log('[plan-sync]', ...a); }
function warn(...a) { console.warn('[plan-sync]', ...a); }
function err(...a)  { console.error('[plan-sync]', ...a); }

// Adapters
let vtu2 = null, vtu3 = null;
try { vtu2 = require('../adapters/vtu2.adapter'); } catch (e) { warn('VTU2 adapter:', e.message); }
try { vtu3 = require('../adapters/vtu3.adapter'); } catch (e) { warn('VTU3 adapter:', e.message); }

const ADAPTERS = {
  'VTU 2': vtu2,
  'VTU 3': vtu3,
  'VTU 4': {
    fetchAllPlans: async () => ({ plans: [], errors: [] }),
    fetchPlansByNetwork: async () => [],
    ping: async () => ({ online: true, latencyMs: 50 })
  }
};

async function findPricingRule(client, provider, networkId, dataType) {
  const { rows } = await client.query(
    `SELECT * FROM public.provider_pricing_rules
      WHERE provider = $1 AND active = TRUE
        AND (network_id IS NULL OR network_id = $2)
        AND (data_type IS NULL OR data_type = $3)
      ORDER BY priority DESC, id ASC LIMIT 1`,
    [provider, networkId || null, dataType || null]
  );
  return rows[0] || null;
}

async function fetchProviderPlans(providerName, networkId = null) {
  const adapter = ADAPTERS[providerName];
  if (!adapter) throw new Error(`No adapter for provider: ${providerName}`);

  if (networkId) {
    const plans = await adapter.fetchPlansByNetwork(networkId);
    return { plans: Array.isArray(plans) ? plans : [], errors: [] };
  }
  const result = await adapter.fetchAllPlans();
  if (Array.isArray(result)) return { plans: result, errors: [] };
  return result || { plans: [], errors: [] };
}

async function comparePlansWithDB(providerName, networkId = null) {
  const { plans: providerPlans, errors: fetchErrors } = await fetchProviderPlans(providerName, networkId);

  if (!providerPlans.length && fetchErrors?.length) {
    throw new Error(`Fetch failed for ${providerName}: ` + fetchErrors.map(e => e.error || e.message).join(', '));
  }

  const dbRes = await pool.query(
    `SELECT id, network_id, network_name, name, data_plan, data_type, validity, volume,
            provider_price, telecom_price, user_price, api_user_price, vtu_owner_price,
            provider_plan_id, provider_status, active, price_override, sync_protected
       FROM public.api247_data_plans WHERE provider = $1`,
    [providerName]
  );

  const dbByPlanId = {};
  for (const p of dbRes.rows) {
    if (p.provider_plan_id) dbByPlanId[String(p.provider_plan_id)] = p;
  }

  const results = { matched: [], price_changed: [], new_plans: [], provider_disabled: [], errors: fetchErrors || [] };

  for (const prov of providerPlans) {
    const db = dbByPlanId[String(prov.provider_plan_id)];
    if (!db) { results.new_plans.push({ status: 'new', providerPlan: prov, dbPlan: null }); continue; }
    if (prov.provider_status === 'Inactive') { results.provider_disabled.push({ status: 'provider_disabled', providerPlan: prov, dbPlan: db }); continue; }

    const oldP = Number(db.provider_price) || 0;
    const newP = Number(prov.provider_price) || 0;
    if (Math.abs(newP - oldP) >= (SYNC_SETTINGS.minPriceChangeForNotification || 5)) {
      results.price_changed.push({ status: 'price_changed', providerPlan: prov, dbPlan: db, oldPrice: oldP, newPrice: newP });
    } else {
      results.matched.push({ status: 'matched', providerPlan: prov, dbPlan: db });
    }
  }

  return {
    providerName,
    summary: { total_provider_plans: providerPlans.length, total_db_plans: dbRes.rows.length,
               matched: results.matched.length, price_changed: results.price_changed.length,
               new_plans: results.new_plans.length, provider_disabled: results.provider_disabled.length },
    results
  };
}

async function syncProvider(providerName, options = {}) {
  const { networkId = null, dryRun = false } = options;
  const client = await pool.connect();

  try {
    const comp = await comparePlansWithDB(providerName, networkId);
    if (dryRun) return comp.summary;
    await client.query('BEGIN');

    // ── Price Changes ──
    for (const item of comp.results.price_changed) {
      const { dbPlan, newPrice, oldPrice, providerPlan } = item;
      const tele = Number(providerPlan.telecom_price) || Number(newPrice);
      const disc = tele > 0 ? Number(((newPrice / tele) * 100).toFixed(2)) : 100;
      if (dbPlan.sync_protected) continue;

      if (dbPlan.price_override) {
        await client.query(
          `UPDATE public.api247_data_plans
              SET provider_price=$1, telecom_price=$2, provider_discount_pct=$3,
                  sync_provider_price=$4, last_synced_at=NOW(), last_updated=NOW()
            WHERE id::text=$5::text`,
          [newPrice, tele, disc, oldPrice, String(dbPlan.id)]
        );
      } else {
        const rule = await findPricingRule(client, providerName, dbPlan.network_id, dbPlan.data_type);
        if (rule && tele > 0) {
          const uP = Number(((tele * rule.user_price_pct) / 100).toFixed(2));
          const aP = Number(((tele * rule.api_price_pct) / 100).toFixed(2));
          const vP = rule.vtu_price_pct
            ? Number(((tele * rule.vtu_price_pct) / 100).toFixed(2))
            : calculateVtuOwnerPrice(newPrice, aP);
          await client.query(
            `UPDATE public.api247_data_plans
                SET provider_price=$1, telecom_price=$2, provider_discount_pct=$3,
                    user_price=$4, api_user_price=$5, vtu_owner_price=$6,
                    sync_provider_price=$7, last_synced_at=NOW(), last_updated=NOW()
              WHERE id::text=$8::text`,
            [newPrice, tele, disc, uP, aP, vP, oldPrice, String(dbPlan.id)]
          );
        } else {
          await client.query(
            `UPDATE public.api247_data_plans
                SET provider_price=$1, telecom_price=$2, provider_discount_pct=$3,
                    price_override=TRUE, sync_provider_price=$4, last_synced_at=NOW(), last_updated=NOW()
              WHERE id::text=$5::text`,
            [newPrice, tele, disc, oldPrice, String(dbPlan.id)]
          );
        }
      }

      await client.query(
        `INSERT INTO public.sync_notifications
           (provider, plan_id, plan_name, network_name, network_id, data_type, volume, old_price, new_price, notification_type)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [providerName, String(dbPlan.id), dbPlan.name, dbPlan.network_name, dbPlan.network_id,
         dbPlan.data_type, dbPlan.volume || providerPlan.volume, oldPrice, newPrice,
         newPrice > oldPrice ? NOTIFICATION_TYPES.PRICE_INCREASE : NOTIFICATION_TYPES.PRICE_DECREASE]
      );
    }

    // ── Matched Plans ──
    for (const item of comp.results.matched) {
      const { dbPlan, providerPlan } = item;
      const tele = Number(providerPlan.telecom_price) || Number(dbPlan.provider_price);
      const disc = tele > 0 ? Number(((dbPlan.provider_price / tele) * 100).toFixed(2)) : 100;
      await client.query(
        `UPDATE public.api247_data_plans
            SET last_synced_at=NOW(), telecom_price=$1, provider_discount_pct=$2, provider_status='Active'
          WHERE id::text=$3::text`,
        [tele, disc, String(dbPlan.id)]
      );
    }

    // ── Disabled Plans ──
    for (const item of comp.results.provider_disabled) {
      const { dbPlan } = item;
      if (dbPlan.sync_protected) continue;
      await client.query(
        `UPDATE public.api247_data_plans SET provider_status='Inactive', active=FALSE, last_synced_at=NOW() WHERE id::text=$1::text`,
        [String(dbPlan.id)]
      );
      await client.query(
        `INSERT INTO public.sync_notifications
           (provider, plan_id, plan_name, network_name, network_id, data_type, volume, old_price, new_price, notification_type)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [providerName, String(dbPlan.id), dbPlan.name, dbPlan.network_name, dbPlan.network_id,
         dbPlan.data_type, dbPlan.volume, dbPlan.provider_price, dbPlan.provider_price, NOTIFICATION_TYPES.PLAN_DISABLED]
      );
    }

    await client.query('COMMIT');
    return { success: true, summary: comp.summary };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    err(`Sync failed ${providerName}:`, e.message);
    throw e;
  } finally {
    client.release();
  }
}

async function syncAllProviders(options = {}) {
  const results = {};
  for (const name of ['VTU 2', 'VTU 3']) {
    try { results[name] = await syncProvider(name, options); }
    catch (e) { results[name] = { success: false, error: e.message }; }
  }
  return { success: true, results };
}

async function importPlan(providerName, providerPlanId, pricing = {}) {
  const { user_price, api_user_price, vtu_owner_price: vtuOv, active = true } = pricing;
  const { plans } = await fetchProviderPlans(providerName);
  const prov = plans.find(p => String(p.provider_plan_id) === String(providerPlanId));
  if (!prov) throw new Error(`Plan "${providerPlanId}" not found in ${providerName}`);

  const existing = await pool.query(
    `SELECT id FROM public.api247_data_plans WHERE provider=$1 AND provider_plan_id=$2`,
    [providerName, String(providerPlanId)]
  );
  if (existing.rows.length) throw new Error(`Plan already exists (ID: ${existing.rows[0].id})`);

  let vtu = vtuOv || null;
  if (!vtu && user_price && api_user_price) vtu = calculateVtuOwnerPrice(prov.provider_price, api_user_price);

  const r = await pool.query(
    `INSERT INTO public.api247_data_plans
       (network_id, network_name, data_plan, name, data_type, validity, volume,
        telecom_price, provider_price, user_price, api_user_price, vtu_owner_price,
        active, provider, provider_plan_id, provider_status, last_synced_at, sync_provider_price, last_updated)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NOW(),$17,NOW()) RETURNING *`,
    [prov.network_id, prov.network_name, String(prov.provider_plan_id), prov.plan_name,
     prov.data_type||null, prov.validity||null, prov.volume||null,
     prov.telecom_price||null, prov.provider_price, user_price||null, api_user_price||null, vtu,
     active, providerName, String(prov.provider_plan_id), prov.provider_status||'Active', prov.provider_price]
  );
  return r.rows[0];
}

// ─── Bulk Snapshots (Safe ::text[] casting) ─────────────
async function saveBulkSnapshot(actionName, description, filters, affectedIds) {
  const plans = await pool.query(
    `SELECT id, active, provider, network_id, name, telecom_price, provider_price,
            user_price, api_user_price, vtu_owner_price, price_override, sync_protected
       FROM public.api247_data_plans WHERE id::text = ANY($1::text[])`,
    [affectedIds.map(String)]
  );
  const r = await pool.query(
    `INSERT INTO public.bulk_snapshots (action_name, description, target, filters, plan_states, affected)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`,
    [actionName, description||null, filters?.target||null, JSON.stringify(filters||{}), JSON.stringify(plans.rows), plans.rows.length]
  );
  return r.rows[0];
}

async function restoreFromSnapshot(snapshotId) {
  const snap = await pool.query(`SELECT * FROM public.bulk_snapshots WHERE id=$1`, [snapshotId]);
  if (!snap.rows.length) throw new Error(`Snapshot ${snapshotId} not found`);
  const states = Array.isArray(snap.rows[0].plan_states) ? snap.rows[0].plan_states : JSON.parse(snap.rows[0].plan_states||'[]');
  const client = await pool.connect();
  let restored = 0;
  try {
    await client.query('BEGIN');
    for (const s of states) {
      await client.query(
        `UPDATE public.api247_data_plans
            SET active=$1, telecom_price=$2, provider_price=$3, user_price=$4,
                api_user_price=$5, vtu_owner_price=$6, price_override=$7, sync_protected=$8, last_updated=NOW()
          WHERE id::text=$9::text`,
        [s.active, s.telecom_price, s.provider_price, s.user_price, s.api_user_price, s.vtu_owner_price, s.price_override, s.sync_protected, String(s.id)]
      );
      restored++;
    }
    await client.query('COMMIT');
    return { success: true, restored, snapshot: { id: snap.rows[0].id, action_name: snap.rows[0].action_name } };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

async function getSnapshots(limit = 20) {
  const r = await pool.query(
    `SELECT id, action_name, description, target, filters, affected, created_at
       FROM public.bulk_snapshots ORDER BY created_at DESC LIMIT $1`, [limit]
  );
  return r.rows;
}

async function pruneOldSnapshots(keep = 10) {
  const r = await pool.query(
    `DELETE FROM public.bulk_snapshots WHERE id NOT IN (SELECT id FROM public.bulk_snapshots ORDER BY created_at DESC LIMIT $1)`, [keep]
  );
  return r.rowCount;
}

async function runHealthChecks() {
  const res = await pool.query(`SELECT * FROM public.api247_data_plans`);
  const warnings = [];
  for (const p of res.rows) {
    const w = [];
    const pp = Number(p.provider_price)||0, up = Number(p.user_price)||0;
    const ap = Number(p.api_user_price)||0, vp = Number(p.vtu_owner_price)||0;
    if (p.active) {
      if (!p.telecom_price) w.push('NO_TELECOM_PRICE');
      if (!up) w.push('NO_USER_PRICE');
      if (pp > 0 && up > 0 && pp > up) w.push('LOSS_USER');
      if (pp > 0 && ap > 0 && pp > ap) w.push('LOSS_API');
      if (pp > 0 && vp > 0 && pp > vp) w.push('LOSS_VTU');
      if (ap > 0 && up > 0 && ap > up) w.push('API_HIGHER_THAN_USER');
      if (vp > 0 && ap > 0 && vp > ap) w.push('VTU_HIGHER_THAN_API');
    }
    if (w.length) warnings.push({ ...p, warnings: w, warning_count: w.length });
  }
  const grouped = {};
  for (const item of warnings) for (const c of item.warnings) { if (!grouped[c]) grouped[c]=[]; grouped[c].push(item); }
  return { total_plans_with_warnings: warnings.length, warnings_by_type: grouped, all_warnings: warnings };
}

async function getProvidersOnlineStatus() {
  const results = {};
  for (const [name, adapter] of Object.entries(ADAPTERS)) {
    try {
      if (adapter && typeof adapter.ping === 'function') results[name] = await adapter.ping();
      else results[name] = { online: true, latencyMs: 50 };
    } catch (e) { results[name] = { online: false, error: e.message }; }
  }
  return results;
}

module.exports = {
  fetchProviderPlans,
  comparePlansWithDB,
  syncProvider,
  syncAllProviders,
  importPlan,
  saveBulkSnapshot,
  restoreFromSnapshot,
  getSnapshots,
  pruneOldSnapshots,
  runHealthChecks,
  getProvidersOnlineStatus
};
