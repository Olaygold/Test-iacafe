const express = require('express');
const { pool } = require('../db');
const router = express.Router();

function ensureAuth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });
  next();
}

// ─────────────────────────────────────────────────────────────────────────────
// PROVIDER SWITCH
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULT_PROVIDER = (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').toLowerCase().trim();
const IS_AMAKSUB = DEFAULT_PROVIDER === 'amaksub';

// ─────────────────────────────────────────────────────────────────────────────
const DISCO_IDS = ['ikeja','eko','kano','portharcourt','jos','ibadan','kaduna','abuja','enugu','benin','aba','yola'].map(name=>name+'-electric');
router.get('/meta', (req, res) => {
  const r = req.rates;
  const byNetwork = Object.fromEntries(
    ['mtn', 'glo', 'airtel', '9mobile'].map((k) => [k, r['api_air_' + k]]),
  );
  const disco = Object.fromEntries(
    DISCO_IDS.map((k) => [
      k,
      k === 'jos-electric' ? r.api_jos : r.api_power,
    ]),
  );
  const pins = (pct) =>
    Object.fromEntries([100, 200, 500, 1000].map((a) => [a, +(a - (a * pct) / 100).toFixed(2)]));
  res
    .set('Cache-Control', 'no-store')
    .json({
      success: true,
      meta: {
        ticket: r.web_ticket,
        active_provider: IS_AMAKSUB ? 'amaksub' : 'legacy',
        airtime_discount_user: r.web_airtime,
        airtime_discount_api: r.api_air_mtn,
        airtime_api_discounts_by_network: byNetwork,
        airtime_min_amounts: { mtn: IS_AMAKSUB ? 50 : 10, airtel: 50, glo: 50, '9mobile': 50 },
        electricity_discount_user: r.web_power,
        electricity_discount_api: r.api_power,
        electricity_api_discounts_by_disco: disco,
        electricity_fee_user: 0,
        electricity_fee_api: 0,
        cable_discount_user: r.web_dstv,
        cable_discount_api: r.api_dstv,
        cable_discount_startimes: r.web_startimes,
        cable: ['dstv', 'gotv', 'startimes', 'showmax'].map((k) => [
          k.toUpperCase(),
          r['web_' + k] + '%',
          r['api_' + k] + '%',
        ]),
        epins_retail: pins(r.web_recharge),
        epins_api: pins(r.api_recharge),
        rate: r.web_recharge,
        withdrawal: { flat: r.web_small, threshold: r.web_cutoff, percent: r.web_withdraw },
        transfer: r.web_transfer,
        conversion: { rate: r.web_convert, flat: r.web_flat, threshold: r.web_limit },
      },
      updatedAt: new Date().toISOString(),
    });
});
router.get('/budget-data/plans', async (req, res) => {
  try {
    const networkId = req.query.network_id ? Number(req.query.network_id) : null;
    const params = [];
    const conds = ['active = TRUE'];
    if (Number.isFinite(networkId)) {
      params.push(networkId);
      conds.push(`network_id = $${params.length}`);
    }
    const where = `WHERE ${conds.join(' AND ')}`;
    const { rows } = await pool.query(
      `SELECT id, network_id, data_plan, name, user_price, api_user_price, network_name, data_type, validity FROM api247_data_plans ${where} ORDER BY network_id ASC, user_price ASC, name ASC`,
      params,
    );
    const items = rows.map((r) => ({
      id: r.id,
      network_id: r.network_id,
      network_name: r.network_name,
      data_plan: r.id,
      name: r.name,
      data_type: r.data_type,
      validity: r.validity,
      user_price: Number(r.user_price || 0),
      api_price: Number((r.api_user_price ?? r.user_price) || 0),
    }));
    res.json({ success: true, items, updatedAt: new Date().toISOString() });
  } catch (e) {
    console.error('pricing/budget-data/plans', e);
    res.status(500).json({ success: false, msg: 'Failed to load plans' });
  }
});
module.exports = router;
