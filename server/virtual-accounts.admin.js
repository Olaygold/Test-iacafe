// server/virtual-accounts.admin.js — list VAs
const express = require('express');
const { pool } = require('../db');
const router = express.Router();
function requireAdmin(req,_res,next){ if(!req.session?.admin||req.session.admin.role!=='admin') return next({code:401}); next(); }
function paged(q){ const page=Math.max(1,parseInt(q.page||'1',10)); const pageSize=Math.min(200,Math.max(1,parseInt(q.pageSize||'20',10))); const offset=(page-1)*pageSize; return {page,pageSize,offset}; }
function allowSort(sort,allowed){ const [c,d]=String(sort||'').split(':'); const column=allowed.includes(c)?c:allowed[0]; const dir=(d||'desc').toLowerCase()==='asc'?'asc':'desc'; return {column,dir}; }

router.get('/', requireAdmin, async (req,res)=>{
  const { q, uid, bank_name } = req.query;
  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, ['created_at','uid','bank_name']);
  const conds=[], params=[];
  if (q) { params.push(`%${q}%`); conds.push(`(v.account_number ILIKE $${params.length} OR v.account_name ILIKE $${params.length} OR v.bank_name ILIKE $${params.length} OR v.uid ILIKE $${params.length} OR COALESCE(u.email,'') ILIKE $${params.length})`); }
  if (uid) { params.push(uid); conds.push(`v.uid = $${params.length}`); }
  if (bank_name) { params.push(bank_name); conds.push(`v.bank_name = $${params.length}`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  try {
    const total = await pool.query(`SELECT COUNT(*)::int AS c FROM public.virtual_accounts v LEFT JOIN public.users u ON u.uid=v.uid ${where}`, params);
    const data = await pool.query(
      `SELECT v.*, COALESCE(u.email,'') AS email FROM public.virtual_accounts v
       LEFT JOIN public.users u ON u.uid=v.uid
       ${where} ORDER BY v.${column} ${dir} LIMIT $${params.length+1} OFFSET $${params.length+2}`, [...params, pageSize, offset]
    );
    res.json({ success:true, data:data.rows, page, pageSize, total: total.rows[0].c });
  } catch(e){ console.error('va list',e); res.status(500).json({ success:false, msg:'Failed' }); }
});

module.exports = router;
