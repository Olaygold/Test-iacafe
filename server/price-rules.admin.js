// server/price-rules.admin.js — Admin Price Rules CRUD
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
router.get('/', requireAdmin, async (req, res) => {
  const { q, active, scope, category, service_id, variation_id } = req.query;
  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, ['created_at','value','category','service_id','scope']);
  const conds = [], params = [];
  if (q) { params.push(`%${q}%`); conds.push(`(category ILIKE $${params.length} OR service_id ILIKE $${params.length} OR COALESCE(variation_id,'') ILIKE $${params.length})`); }
  if (active === 'true' || active === 'false') { params.push(active === 'true'); conds.push(`active = $${params.length}`); }
  if (scope) { params.push(scope); conds.push(`scope = $${params.length}`); }
  if (category) { params.push(category); conds.push(`category = $${params.length}`); }
  if (service_id) { params.push(service_id); conds.push(`service_id = $${params.length}`); }
  if (variation_id) { params.push(variation_id); conds.push(`variation_id = $${params.length}`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const fields = `id, scope, uid, category, service_id, variation_id, price_mode, value, active, created_at`;
  try {
    const total = await pool.query(`SELECT COUNT(*)::int AS c FROM public.api_price_rules ${where}`, params);
    const data = await pool.query(
      `SELECT ${fields} FROM public.api_price_rules ${where}
       ORDER BY ${column} ${dir}
       LIMIT $${params.length+1} OFFSET $${params.length+2}`, [...params, pageSize, offset]
    );
    res.json({ success:true, data: data.rows, page, pageSize, total: total.rows[0].c });
  } catch (e) {
    console.error('PR list', e); res.status(500).json({ success:false, msg:'Failed' });
  }
});

// Create
router.post('/', requireAdmin, async (req, res) => {
  const { scope='global', uid=null, category, service_id=null, variation_id=null, price_mode, value, active=true } = req.body || {};
  if (!category || !price_mode || value == null) return res.status(400).json({ success:false, msg:'Missing fields' });
  try {
    const r = await pool.query(
      `INSERT INTO public.api_price_rules (scope, uid, category, service_id, variation_id, price_mode, value, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [scope, uid, category, service_id, variation_id, price_mode, Number(value), !!active]
    );
    res.json({ success:true, rule: r.rows[0] });
  } catch (e) {
    console.error('PR create', e); res.status(400).json({ success:false, msg:'Insert failed' });
  }
});

// Update
router.patch('/:id', requireAdmin, async (req, res) => {
  const id = req.params.id;
  const allowed = ['scope','uid','category','service_id','variation_id','price_mode','value','active'];
  const set=[], params=[];
  for (const k of allowed) if (req.body[k] !== undefined) set.push(`${k} = $${params.push(k==='value' ? Number(req.body[k]) : req.body[k])}`);
  if (!set.length) return res.status(400).json({ success:false, msg:'No fields' });
  try {
    const r = await pool.query(`UPDATE public.api_price_rules SET ${set.join(', ')} WHERE id=$${params.push(id)} RETURNING *`, params);
    if (!r.rows.length) return res.status(404).json({ success:false, msg:'Not found' });
    res.json({ success:true, rule: r.rows[0] });
  } catch (e) {
    console.error('PR update', e); res.status(400).json({ success:false, msg:'Update failed' });
  }
});

// Delete
router.delete('/:id', requireAdmin, async (req, res) => {
  const r = await pool.query(`DELETE FROM public.api_price_rules WHERE id=$1`, [req.params.id]);
  res.json({ success:true, deleted: r.rowCount });
});

module.exports = router;
