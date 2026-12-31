
// server/smm.admin.js
const express = require('express');
const router = express.Router();
const axios = require('axios');
const qs = require('qs');
const cron = require('node-cron');
const { pool } = require('../db');

const EXO_API_URL = process.env.EXO_API_URL;
const EXO_API_KEY = process.env.EXO_API_KEY;

// ─────────────────────────────────────────────
// ADMIN GUARD
// ─────────────────────────────────────────────
function ensureAdmin(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// ─────────────────────────────────────────────
// PROFIT RATES
// ─────────────────────────────────────────────
const ADMIN_PROFIT_PCT  = 10; // 10% markup for regular users
const API_USER_PROFIT_PCT = 8; // 8% markup for API users (cheaper)

// ─────────────────────────────────────────────
// GET LIVE NGN/USD EXCHANGE RATE
// Uses exchangerate-api.com (free tier)
// You can swap with any other free FX API
// ─────────────────────────────────────────────
async function getLiveNGNRate() {
  try {
    // Option 1: exchangerate-api (free, no key needed for basic)
    const resp = await axios.get(
      'https://open.er-api.com/v6/latest/USD',
      { timeout: 10000 }
    );
    const rate = resp.data?.rates?.NGN;
    if (rate && Number(rate) > 0) {
      console.log(`[FX] Live USD→NGN rate: ${rate}`);
      return Number(rate);
    }
    throw new Error('Rate not found in response');
  } catch (err) {
    console.error('[FX] Failed to get live rate, using fallback 1600:', err.message);
    return 1600; // fallback if API fails
  }
}

// ─────────────────────────────────────────────
// COMPUTE NGN PRICE PER 1000 UNITS
// provider_rate = USD per 1000 units
// fx            = NGN per 1 USD
// profitPct     = profit percentage to add
// ─────────────────────────────────────────────
function computeNGNPrice(providerRateUSD, fxRate, profitPct) {
  const baseNGN  = Number(providerRateUSD) * Number(fxRate);
  const profit   = baseNGN * (Number(profitPct) / 100);
  const total    = baseNGN + profit;
  // Round to nearest 10 naira (clean price)
  return Math.ceil(total / 10) * 10;
}

// ─────────────────────────────────────────────
// CALL PROVIDER API
// ─────────────────────────────────────────────
async function providerCall(payload) {
  if (!EXO_API_URL || !EXO_API_KEY) {
    throw new Error('Provider credentials missing. Check EXO_API_URL and EXO_API_KEY in .env');
  }
  const data = qs.stringify({ key: EXO_API_KEY, ...payload });
  const resp = await axios.post(EXO_API_URL, data, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 30000,
  });
  return resp.data;
}

// ─────────────────────────────────────────────
// CORE SYNC FUNCTION
// Called by both the cron job and manual button
// ─────────────────────────────────────────────
async function runSync() {
  const client = await pool.connect();
  try {
    console.log('[SYNC] Starting provider sync...');

    // 1. Fetch live FX rate
    const fxRate = await getLiveNGNRate();

    // 2. Fetch services from Exo provider
    const data = await providerCall({ action: 'services' });
    if (!Array.isArray(data)) {
      throw new Error(`Invalid response from provider. Expected array, got: ${typeof data}`);
    }

    console.log(`[SYNC] Fetched ${data.length} services from provider`);

    await client.query('BEGIN');

    // 3. Mark all services inactive before sync
    // (ones not returned by provider will stay inactive)
    if(!Array.isArray(data)||!data.length||data.some(x=>!x.service||!(+x.rate>0)))throw Error('Incomplete feed');
    const {rates}=await require('./rate-book').book(client,'FOR SHARE');const ADMIN_PROFIT_PCT=rates.web_smm,API_USER_PROFIT_PCT=rates.api_smm;
    await client.query('UPDATE smm_services SET active=false WHERE NOT(provider_service_id::text=ANY($1::text[]))',[data.map(x=>String(x.service))]);

    let inserted = 0;
    let updated  = 0;

    for (const svc of data) {
      const {
        service: provider_service_id,
        category,
        name,
        type,
        min,
        max,
        rate,        // USD per 1000 — this is the provider rate
        cancel,
        refill,
        dripfeed,
      } = svc;

      const providerRateUSD = Number(rate || 0);

      // Calculate both price tiers
      const priceNGN        = computeNGNPrice(providerRateUSD, fxRate, ADMIN_PROFIT_PCT);
      const priceNGN_api    = computeNGNPrice(providerRateUSD, fxRate, API_USER_PROFIT_PCT);

      const result = await client.query(
        `
        INSERT INTO smm_services (
          provider_service_id,
          category,
          name,
          type,
          min,
          max,
          cancelable,
          refill,
          dripfeed,
          provider_rate_usd_per_1k,
          fx_rate_used,
          price_ngn_per_1k,
          price_ngn_per_1k_api,
          active,
          last_synced_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,FALSE,NOW())

        ON CONFLICT (provider_service_id) DO UPDATE SET
          category                 = EXCLUDED.category,
          name                     = EXCLUDED.name,
          type                     = EXCLUDED.type,
          min                      = EXCLUDED.min,
          max                      = EXCLUDED.max,
          cancelable               = EXCLUDED.cancelable,
          refill                   = EXCLUDED.refill,
          dripfeed                 = EXCLUDED.dripfeed,
          provider_rate_usd_per_1k = EXCLUDED.provider_rate_usd_per_1k,
          fx_rate_used             = EXCLUDED.fx_rate_used,
          price_ngn_per_1k         = EXCLUDED.price_ngn_per_1k,
          price_ngn_per_1k_api     = EXCLUDED.price_ngn_per_1k_api,
          active                   = smm_services.active,
          last_synced_at           = NOW(),
          updated_at               = NOW()

        RETURNING (xmax = 0) AS is_insert
        `,
        [
          String(provider_service_id),
          category  || 'Uncategorized',
          name      || '',
          type      || '',
          Number(min  || 0),
          Number(max  || 0),
          !!cancel,
          !!refill,
          !!dripfeed,
          providerRateUSD,
          fxRate,
          priceNGN,
          priceNGN_api,
        ]
      );

      if (result.rows[0]?.is_insert) inserted++;
      else updated++;
    }

    // 4. Save sync log
    await client.query(
      `
      INSERT INTO smm_sync_log (fx_rate, total_services, inserted, updated, synced_at)
      VALUES ($1, $2, $3, $4, NOW())
      `,
      [fxRate, data.length, inserted, updated]
    );

    await client.query('COMMIT');

    console.log(`[SYNC] Done. Total: ${data.length} | New: ${inserted} | Updated: ${updated} | FX: ${fxRate}`);

    return {
      success      : true,
      total        : data.length,
      inserted,
      updated,
      fx_rate_used : fxRate,
      synced_at    : new Date().toISOString(),
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[SYNC] Error:', err.message);
    throw err;
  } finally {
    client.release();
  }
}

// ─────────────────────────────────────────────
// DAILY CRON — runs every day at 3:00 AM
// ─────────────────────────────────────────────
cron.schedule('0 3 * * *', async () => {
  console.log('[CRON] Daily sync triggered');
  try {
    await runSync();
  } catch (err) {
    console.error('[CRON] Daily sync failed:', err.message);
  }
});

console.log('[CRON] Daily sync scheduled — runs every day at 3:00 AM');

// ─────────────────────────────────────────────
// ALL ROUTES BELOW REQUIRE ADMIN
// ─────────────────────────────────────────────
router.use(ensureAdmin);

// ── MANUAL SYNC BUTTON ──────────────────────
// POST /api/smm-admin/sync
// Hit this from your admin panel "Sync Now" button
router.post('/sync', async (req, res) => {
  try {
    const result = await runSync();
    res.json(result);
  } catch (err) {
    res.status(500).json({
      success : false,
      msg     : `Sync failed: ${err.message}`,
    });
  }
});

// ── GET CURRENT LIVE FX RATE ────────────────
// GET /api/smm-admin/fx-rate
router.get('/fx-rate', async (req, res) => {
  try {
    const rate = await getLiveNGNRate();
    res.json({ success: true, usd_to_ngn: rate });
  } catch (err) {
    res.status(500).json({ success: false, msg: 'Failed to get FX rate' });
  }
});

// ── GET LAST SYNC LOG ───────────────────────
// GET /api/smm-admin/sync-log
router.get('/sync-log', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM smm_sync_log ORDER BY synced_at DESC LIMIT 10`
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, msg: 'Failed to load sync log' });
  }
});

// ── LIST SERVICES ───────────────────────────
// GET /api/smm-admin/services
router.get('/services', async (req, res) => {
  try {
    const page     = Math.max(1, Number(req.query.page     || 1));
    const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize || 50)));
    const q        = (req.query.q        || '').trim();
    const category = (req.query.category || '').trim();
    const active   = req.query.active === 'true'
                      ? true
                      : req.query.active === 'false'
                        ? false
                        : null;

    const where  = [];
    const params = [];

    if (q) {
      params.push(`%${q.toLowerCase()}%`);
      where.push(`(LOWER(name) LIKE $${params.length} OR LOWER(category) LIKE $${params.length})`);
    }
    if (category) {
      params.push(category);
      where.push(`category = $${params.length}`);
    }
    if (active !== null) {
      params.push(active);
      where.push(`active = $${params.length}`);
    }

    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS n FROM smm_services ${whereSql}`,
      params
    );

    params.push(pageSize, (page - 1) * pageSize);

    const { rows } = await pool.query(
      `
      SELECT
        id,
        provider_service_id,
        category,
        name,
        type,
        min,
        max,
        cancelable,
        refill,
        dripfeed,
        provider_rate_usd_per_1k,
        fx_rate_used,
        price_ngn_per_1k,
        price_ngn_per_1k_api,
        active,
        last_synced_at,
        updated_at
      FROM smm_services
      ${whereSql}
      ORDER BY category, name
      LIMIT $${params.length - 1} OFFSET $${params.length}
      `,
      params
    );

    res.json({
      success  : true,
      total    : countRes.rows[0].n,
      page,
      pageSize,
      data     : rows,
    });
  } catch (err) {
    console.error('[SERVICES] List error:', err.message);
    res.status(500).json({ success: false, msg: 'Failed to load services' });
  }
});

// ── TOGGLE SERVICE ACTIVE/INACTIVE ──────────
// PATCH /api/smm-admin/services/:id
router.patch('/services/:id', async (req, res) => {
  try {
    const id     = Number(req.params.id);
    const { active } = req.body;

    if (active === undefined) {
      return res.status(400).json({ success: false, msg: 'Nothing to update' });
    }

    const { rows } = await pool.query(
      `UPDATE smm_services
       SET active = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [!!active, id]
    );

    if (!rows[0]) {
      return res.status(404).json({ success: false, msg: 'Service not found' });
    }

    res.json({ success: true, service: rows[0] });
  } catch (err) {
    console.error('[SERVICES] Update error:', err.message);
    res.status(500).json({ success: false, msg: 'Update failed' });
  }
});

// ── GET CATEGORIES LIST ──────────────────────
// GET /api/smm-admin/categories
router.get('/categories', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT category FROM smm_services WHERE active = TRUE ORDER BY category`
    );
    res.json({ success: true, data: rows.map(r => r.category) });
  } catch (err) {
    res.status(500).json({ success: false, msg: 'Failed to load categories' });
  }
});

module.exports = router;
