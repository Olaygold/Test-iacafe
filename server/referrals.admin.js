
// server/referrals.admin.js — referrals + referral transactions
const express = require('express');
const { pool } = require('../db');
const { types } = require('pg');
const router = express.Router();
types.setTypeParser(1700, v => (v===null?null:parseFloat(v)));

function requireAdmin(req,_res,next){
  if (req.staffGrant==='referrals') return next();
 if(!req.session?.admin||req.session.admin.role!=='admin') return next({code:401}); next(); }
function paged(q){ const page=Math.max(1,parseInt(q.page||'1',10)); const pageSize=Math.min(200,Math.max(1,parseInt(q.pageSize||'20',10))); const offset=(page-1)*pageSize; return {page,pageSize,offset}; }
function allowSort(sort,allowed){ const [c,d]=String(sort||'').split(':'); const column=allowed.includes(c)?c:allowed[0]; const dir=(d||'desc').toLowerCase()==='asc'?'asc':'desc'; return {column,dir}; }

// Referrals list
router.get('/', requireAdmin, async (req,res)=>{
  const { q, referrer_uid, referred_uid, claimed } = req.query;
  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, ['created_at','referrer_uid','referred_uid','claimed']);
  const conds=[], params=[];
  if (q) { params.push(`%${q}%`); conds.push(`(r.referrer_uid ILIKE $${params.length} OR r.referred_uid ILIKE $${params.length} OR COALESCE(ur.email,'') ILIKE $${params.length} OR COALESCE(ue.email,'') ILIKE $${params.length})`); }
  if (referrer_uid) { params.push(referrer_uid); conds.push(`r.referrer_uid = $${params.length}`); }
  if (referred_uid) { params.push(referred_uid); conds.push(`r.referred_uid = $${params.length}`); }
  if (claimed==='true'||claimed==='false') { params.push(claimed==='true'); conds.push(`r.claimed = $${params.length}`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  try {
    const total = await pool.query(
      `SELECT COUNT(*)::int AS c FROM public.referrals r LEFT JOIN public.users ur ON ur.uid=r.referrer_uid LEFT JOIN public.users ue ON ue.uid=r.referred_uid ${where}`, params
    );
    const data = await pool.query(
      `SELECT r.*, COALESCE(ur.email,'') AS referrer_email, COALESCE(ue.email,'') AS referred_email
       FROM public.referrals r
       LEFT JOIN public.users ur ON ur.uid=r.referrer_uid
       LEFT JOIN public.users ue ON ue.uid=r.referred_uid
       ${where} ORDER BY r.${column} ${dir} LIMIT $${params.length+1} OFFSET $${params.length+2}`, [...params, pageSize, offset]
    );
    res.json({ success:true, data:data.rows, page, pageSize, total: total.rows[0].c });
  } catch(e){ console.error('ref list',e); res.status(500).json({ success:false, msg:'Failed' }); }
});

// Referral transactions list
router.get('/transactions', requireAdmin, async (req,res)=>{
  const { q, uid, date_from, date_to, type } = req.query;
  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, ['created_at','uid','amount','type']);
  const conds=[], params=[];
  if (q) { params.push(`%${q}%`); conds.push(`(t.uid ILIKE $${params.length} OR COALESCE(u.email,'') ILIKE $${params.length} OR t.transaction_ref ILIKE $${params.length})`); }
  if (uid) { params.push(uid); conds.push(`t.uid = $${params.length}`); }
  if (type) { params.push(type); conds.push(`t.type = $${params.length}`); }
  if (date_from) { params.push(date_from); conds.push(`t.created_at >= $${params.length}::date`); }
  if (date_to)   { params.push(date_to); conds.push(`t.created_at <  $${params.length}::date + interval '1 day'`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  try {
    const total = await pool.query(`SELECT COUNT(*)::int AS c FROM public.referral_transactions t LEFT JOIN public.users u ON u.uid=t.uid ${where}`, params);
    const data = await pool.query(
      `SELECT t.*, COALESCE(u.email,'') AS email FROM public.referral_transactions t
       LEFT JOIN public.users u ON u.uid=t.uid
       ${where} ORDER BY t.${column} ${dir} LIMIT $${params.length+1} OFFSET $${params.length+2}`, [...params, pageSize, offset]
    );
    res.json({ success:true, data:data.rows, page, pageSize, total: total.rows[0].c });
  } catch(e){ console.error('ref txn list',e); res.status(500).json({ success:false, msg:'Failed' }); }
});

module.exports = router;
