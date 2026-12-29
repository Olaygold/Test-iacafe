// This legacy UI historically used 247 plan codes, not registry row IDs.
// Translate only an unambiguous 247 plan, then use the common purchase path.
const router = require('express').Router();
const { pool } = require('../db');
const { isProviderConfigured } = require('../API/utils/provider_registry');
router.use((req, res, next) => {
  if (!req.session?.user?.uid) return res.sendStatus(401);
  if (!isProviderConfigured('VTU 2')) return require('../lib/unavailable')(req, res);
  next();
});
router.get('/plans', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id,network_id,data_plan,name,user_price,network_name,data_type,validity FROM api247_data_plans WHERE active AND provider='VTU 2' AND user_price>0 AND ($1::int IS NULL OR network_id=$1) ORDER BY user_price,name`,
      [req.query.network_id || null],
    );
    res.json({ success: true, data: rows });
  } catch {
    res.sendStatus(503);
  }
});
router.post('/purchase', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id FROM api247_data_plans WHERE active AND provider='VTU 2' AND user_price>0 AND network_id=$1 AND data_plan=$2 LIMIT 2`,
      [req.body.network, req.body.data_plan],
    );
    if (rows.length !== 1)
      return res.status(400).json({ success: false, msg: 'Refresh your plan list.' });
    req.body.data_plan = rows[0].id;
    next();
  } catch {
    res.sendStatus(503);
  }
});
module.exports = router;
