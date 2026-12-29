// server/api-keys.admin.js — List + toggle API keys
const express = require('express');
const { pool } = require('../db');
const router = express.Router();


function requireAdmin(req, _res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') return next({ code: 401 });
  next();
}
function paged(q){ const page=Math.max(1,parseInt(q.page||'1',10)); const pageSize=Math.min(200,Math.max(1,parseInt(q.pageSize||'20',10))); const offset=(page-1)*pageSize; return {page,pageSize,offset}; }
function allowSort(sort,allowed){ const [col,dirRaw]=String(sort||'').split(':'); const column=allowed.includes(col)?col:allowed[0]; const dir=(dirRaw||'desc').toLowerCase()==='asc'?'asc':'desc'; return {column,dir}; }

router.get('/', requireAdmin, async (req,res)=>{
  const { q, uid, active } = req.query;
  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, ['created_at','last_used_at','name','uid','active']);
  const conds=['k.revoked_at IS NULL'], params=[];
  if (q) { params.push(`%${q}%`); conds.push(`(k.name ILIKE $${params.length} OR k.uid ILIKE $${params.length} OR COALESCE(u.email,'') ILIKE $${params.length})`); }
  if (uid) { params.push(uid); conds.push(`k.uid = $${params.length}`); }
  if (active === 'true' || active === 'false') { params.push(active==='true'); conds.push(`k.active = $${params.length}`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  try {
    const total = await pool.query(`SELECT COUNT(*)::int AS c FROM public.user_api_keys k LEFT JOIN public.users u ON u.uid=k.uid ${where}`, params);
    const data = await pool.query(
      `SELECT k.id, k.uid, k.name, k.last4, k.prefix, k.scopes, k.active, k.created_at, k.last_used_at, COALESCE(u.email,'') AS email, COALESCE(u.full_name,'') AS full_name
       FROM public.user_api_keys k
       LEFT JOIN public.users u ON u.uid=k.uid
       ${where}
       ORDER BY k.${column} ${dir}
       LIMIT $${params.length+1} OFFSET $${params.length+2}`, [...params, pageSize, offset]
    );
    res.json({ success:true, data:data.rows, page, pageSize, total: total.rows[0].c });
  } catch(e) {
    console.error('keys list', e); res.status(500).json({ success:false, msg:'Failed' });
  }
});

router.patch('/:id', requireAdmin, async (req,res)=>{
  const id = req.params.id;
  if(req.body.active!==undefined&&typeof req.body.active!=='boolean')return res.status(400).json({success:false});
  const set=[], params=[];
  if (req.body.active !== undefined) set.push(`active = $${params.push(!!req.body.active)}`);
  if (req.body.name !== undefined) set.push(`name = $${params.push(req.body.name)}`);
  if (!set.length) return res.status(400).json({ success:false, msg:'No fields' });
  try {
    const r = await pool.query(`UPDATE public.user_api_keys SET ${set.join(', ')} WHERE id=$${params.push(id)} AND revoked_at IS NULL RETURNING id,name,active,last4,scopes`, params);
    if (!r.rows.length) return res.status(404).json({ success:false, msg:'Not found' });
    res.json({ success:true, key:r.rows[0] });
  } catch(e) { res.status(500).json({ success:false, msg:'Update failed' }); }
});

module.exports = router;
