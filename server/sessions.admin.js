// server/sessions.admin.js — list/delete sessions (connect-pg-simple table "session")
const express = require('express');
const { pool } = require('../db');
const router = express.Router();

function requireAdmin(req,_res,next){ if(!req.session?.admin||req.session.admin.role!=='admin') return next({code:401}); next(); }
function paged(q){ const page=Math.max(1,parseInt(q.page||'1',10)); const pageSize=Math.min(200,Math.max(1,parseInt(q.pageSize||'20',10))); const offset=(page-1)*pageSize; return {page,pageSize,offset}; }
function allowSort(sort,allowed){ const [c,d]=String(sort||'').split(':'); const column=allowed.includes(c)?c:allowed[0]; const dir=(d||'desc').toLowerCase()==='asc'?'asc':'desc'; return {column,dir}; }

router.get('/', requireAdmin, async (req,res)=>{
  const { q } = req.query;
  const { page, pageSize, offset } = paged(req.query);
  const { column, dir } = allowSort(req.query.sort, ['expire','sid']);
  let rows = [];
  try {
    const r = await pool.query(`SELECT sid, sess, expire FROM public.session ORDER BY ${column} ${dir} LIMIT $1 OFFSET $2`, [pageSize, offset]);
    rows = r.rows.map(x => {
      let info = {};
      try { info = typeof x.sess === 'string' ? JSON.parse(x.sess) : x.sess; } catch {}
      const user = info.user || null;
      return { sid: x.sid, expire: x.expire, user: user ? { uid: user.uid, email: user.email, fullName: user.fullName } : null, raw: info };
    });
    if (q) {
      const Q = q.toLowerCase();
      rows = rows.filter(r => (r.user?.uid||'').toLowerCase().includes(Q) || (r.user?.email||'').toLowerCase().includes(Q) || r.sid.toLowerCase().includes(Q));
    }
    res.json({ success:true, data: rows, page, pageSize, total: rows.length });
  } catch(e){ console.error('sessions list',e); res.status(500).json({ success:false, msg:'Failed' }); }
});

router.delete('/:sid', requireAdmin, async (req,res)=>{
  try {
    const r = await pool.query(`DELETE FROM public.session WHERE sid=$1`, [req.params.sid]);
    res.json({ success:true, deleted: r.rowCount });
  } catch(e){ res.status(500).json({ success:false, msg:'Failed' }); }
});

module.exports = router;
