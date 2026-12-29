// server/data-plans.admin.js — Admin Data Plans CRUD
const express = require('express');
const { pool } = require('../db');
const { types } = require('pg');
const router = express.Router();
types.setTypeParser(1700, v => (v === null ? null : parseFloat(v)));



function requireAdmin(req, _res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') return next({ code: 401 });
  next();
}
function allowSort(sort, allowed) {
  const [col, dirRaw] = String(sort || '').split(':');
  const column = allowed.includes(col) ? col : allowed[0];
  const dir = (dirRaw || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
  return { column, dir };
}
function paged(q) {
  const page = Math.max(1, parseInt(q.page || '1', 10));
  const pageSize = Math.min(200, Math.max(1, parseInt(q.pageSize || '20', 10)));
  const offset = (page - 1) * pageSize;
  return { page, pageSize, offset };
}

// List
// List
router.get('/', requireAdmin, async (req, res) => {
  const { q, service_id, variation_id, availability } = req.query;
  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, ['updated_at','price','service_id','variation_id','name']);
  const conds = [], params = [];
  if (q) { params.push(`%${q}%`); conds.push(`(name ILIKE $${params.length} OR service_id ILIKE $${params.length} OR variation_id ILIKE $${params.length})`); }
  if (service_id) { params.push(service_id); conds.push(`service_id = $${params.length}`); }
  if (variation_id) { params.push(variation_id); conds.push(`variation_id = $${params.length}`); }
  if (availability) { params.push(availability); conds.push(`availability = $${params.length}`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  try {
    const total = await pool.query(`SELECT COUNT(*)::int AS c FROM public.data_plans ${where}`, params);
    const data = await pool.query(
      `SELECT id, service_id, variation_id, name, price, reseller_price, availability, updated_at
       FROM public.data_plans ${where}
       ORDER BY ${column} ${dir}
       LIMIT $${params.length+1} OFFSET $${params.length+2}`, 
      [...params, pageSize, offset]
    );

    res.json({ success: true, data: data.rows, page, pageSize, total: total.rows[0].c });
  } catch (e) {
    console.error('DP list', e); 
    res.status(500).json({ success:false, msg:'Failed' });
  }
});  // ✅ closes router.get


// Create
router.post('/', requireAdmin, async (req, res) => {
  const { service_id, variation_id, name, price, availability } = req.body || {};
  if (!service_id || !variation_id || !name || price == null) return res.status(400).json({ success:false, msg:'Missing fields' });
  try {
    const r = await pool.query(
      `INSERT INTO public.data_plans (service_id, variation_id, name, price, availability)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [service_id, variation_id, name, Number(price), availability || 'Available']
    );
    res.json({ success: true, plan: r.rows[0] });
  } catch (e) {
    const msg = e.code === '23505' ? 'service_id + variation_id already exists' : 'Insert failed';
    res.status(400).json({ success:false, msg });
  }
});

// Update
router.patch('/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  const fields = ['service_id','variation_id','name','price','availability'];
  const set = [], params = [];
  for (const f of fields) if (req.body[f] !== undefined) set.push(`${f} = $${params.push(f === 'price' ? Number(req.body[f]) : req.body[f])}`);
  if (!set.length) return res.status(400).json({ success:false, msg:'No fields' });
  set.push(`updated_at = now()`);
  try {
    const r = await pool.query(`UPDATE public.data_plans SET ${set.join(', ')} WHERE id=$${params.push(id)} RETURNING *`, params);
    if (!r.rows.length) return res.status(404).json({ success:false, msg:'Not found' });
    res.json({ success:true, plan: r.rows[0] });
  } catch (e) {
    const msg = e.code === '23505' ? 'service_id + variation_id already exists' : 'Update failed';
    res.status(400).json({ success:false, msg });
  }
});

// Delete
router.delete('/:id', requireAdmin, async (req, res) => {
  const r = await pool.query(`DELETE FROM public.data_plans WHERE id=$1`, [req.params.id]);
  res.json({ success:true, deleted: r.rowCount });
});

module.exports = router;
