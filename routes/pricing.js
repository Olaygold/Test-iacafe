const catalogue=require('../server/plans/orders');
const express = require('express');
const { pool } = require('../db');
const router = express.Router();

const { isProviderConfigured } = require('../API/utils/provider_registry');
router.get('/meta', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT key,value FROM cafe_ops.rates ORDER BY key');
    const all = Object.fromEntries(rows.map((r) => [r.key, Number(r.value)]));
    const get = (k) => {
      if (!Number.isFinite(all[k])) throw Error('Rate unavailable');
      return all[k];
    };
    const group = (prefix) =>
      Object.fromEntries(
        Object.keys(all)
          .filter((k) => k.startsWith(prefix))
          .map((k) => [k.slice(prefix.length), get(k)]),
      );
    const provider =
      (process.env.AIRTIME_DEFAULT_PROVIDER || 'amaksub').toLowerCase().trim() === 'amaksub'
        ? 'amaksub'
        : '247';
    const api = group('airtime.api.' + provider + '.');
    const meta = {
      active_provider: provider,
      airtime_discount_user: get('airtime.web.' + provider),
      airtime_api_discounts_by_network: api,
      airtime_discount_api: api.mtn,
      airtime_min_amounts: { mtn: provider === 'amaksub' ? 50 : 10, airtel: 50, glo: 50, '9mobile': 50 },
      electricity_discount_user: get('power.web'),
      electricity_api_discounts_by_disco: group('power.api.'),
      epins_retail: get('epins.web'),
      epins_api: get('epins.api'),
      conversion_user: group('conversion.web.'),
      conversion_api: group('conversion.api.'),
      withdrawal: group('withdrawal.web.'),
      transfer: get('transfer.web.fee'),
    };
    res
      .set('Cache-Control', 'no-store')
      .json({ success: true, meta, updatedAt: new Date().toISOString() });
  } catch {
    return require('../lib/unavailable')(req, res);
  }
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
      `SELECT provider,id, network_id, data_plan, name, user_price, to_jsonb(p)->>'api_user_price' as api_user_price, network_name, data_type, validity${catalogue.extra()} FROM ${catalogue.relation()} p ${where} ORDER BY network_id ASC, user_price ASC, name ASC`,
      params,
    );
    const items = rows
      .filter(catalogue.valid).filter((r) => r.data_plan && isProviderConfigured(r.provider) && Number(r.user_price) > 0)
      .map((r) => ({
        id: r.id,
        network_id: r.network_id,
        network_name: r.network_name,
        data_plan: r.id,
        name: r.name,
        data_type: r.data_type,
        validity: r.validity,
        user_price: Number(r.user_price || 0),
        api_price: Number(r.api_user_price) > 0 ? Number(r.api_user_price) : null,
      }));
    res.set('Cache-Control','no-store').json({ success: true, items, updatedAt: new Date().toISOString() });
  } catch (e) {
    console.error('pricing/budget-data/plans', e);
    res.status(500).json({ success: false, msg: 'Failed to load plans' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
router.get('/vtu-data/plans', require('../lib/unavailable'));
module.exports = router;
