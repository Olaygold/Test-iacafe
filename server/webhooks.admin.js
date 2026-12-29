// server/webhooks.admin.js — List + edit/toggle webhooks
const express = require('express');
const { pool } = require('../db');
const router = express.Router();


function requireAdmin(req,_res,next){ if(!req.session?.admin||req.session.admin.role!=='admin') return next({code:401}); next(); }
function paged(q){ const page=Math.max(1,parseInt(q.page||'1',10)); const pageSize=Math.min(200,Math.max(1,parseInt(q.pageSize||'20',10))); const offset=(page-1)*pageSize; return {page,pageSize,offset}; }
function allowSort(sort,allowed){ const [col,dirRaw]=String(sort||'').split(':'); const column=allowed.includes(col)?col:allowed[0]; const dir=(dirRaw||'desc').toLowerCase()==='asc'?'asc':'desc'; return {column,dir}; }

router.get('/', requireAdmin, async (req,res)=>{
  const { q, uid, active, version } = req.query;
  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, ['created_at','last_delivery_at','uid','version','active']);
  const conds=[], params=[];
  if (q) { params.push(`%${q}%`); conds.push(`(w.url ILIKE $${params.length} OR w.uid ILIKE $${params.length} OR COALESCE(u.email,'') ILIKE $${params.length})`); }
  if (uid) { params.push(uid); conds.push(`w.uid = $${params.length}`); }
  if (active==='true'||active==='false') { params.push(active==='true'); conds.push(`w.active = $${params.length}`); }
  if (version) { params.push(version); conds.push(`w.version = $${params.length}`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  try {
    const total = await pool.query(`SELECT COUNT(*)::int AS c FROM public.user_webhooks w LEFT JOIN public.users u ON u.uid=w.uid ${where}`, params);
    const data = await pool.query(
      `SELECT w.id,w.uid,w.url,w.events,w.version,w.active,w.created_at,w.last_delivery_at, COALESCE(u.email,'') AS email
       FROM public.user_webhooks w LEFT JOIN public.users u ON u.uid=w.uid
       ${where}
       ORDER BY w.${column} ${dir}
       LIMIT $${params.length+1} OFFSET $${params.length+2}`, [...params, pageSize, offset]
    );
    res.json({ success:true, data:data.rows, page, pageSize, total: total.rows[0].c });
  } catch(e) { console.error('wh list', e); res.status(500).json({ success:false, msg:'Failed' }); }
});

router.patch('/:id', requireAdmin, async (req,res)=>{
  const id = req.params.id;
  const fields = ['url','events','version','active'];
  const set=[], params=[];
  for (const f of fields) if (req.body[f] !== undefined) set.push(`${f} = $${params.push(f==='events' && Array.isArray(req.body[f]) ? req.body[f] : req.body[f])}`);
  if (!set.length) return res.status(400).json({ success:false, msg:'No fields' });
  try {
    const r = await pool.query(`UPDATE public.user_webhooks SET ${set.join(', ')} WHERE id=$${params.push(id)} RETURNING *`, params);
    if (!r.rows.length) return res.status(404).json({ success:false, msg:'Not found' });
    res.json({ success:true, webhook:r.rows[0] });
  } catch(e){ res.status(500).json({ success:false, msg:'Update failed' }); }
});

module.exports = router;
