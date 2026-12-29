// server/system.admin.js — simple system health
const express = require('express');
const { pool } = require('../db');
const router = express.Router();

function requireAdmin(req,_res,next){ if(!req.session?.admin||req.session.admin.role!=='admin') return next({code:401}); next(); }

router.get('/health', requireAdmin, async (_req,res)=>{
  try {
    const [users, tx, pending] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS n FROM public.users`),
      pool.query(`SELECT COUNT(*)::int AS n FROM public.transactions`),
      pool.query(`SELECT COUNT(*)::int AS n FROM public.transactions WHERE LOWER(status) IN ('pending','processing-api','queued-api','initiated-api','on-hold')`)
    ]);
    res.json({
      success:true,
      db:{ ok:true },
      counts:{ users: users.rows[0].n, transactions: tx.rows[0].n, pending: pending.rows[0].n },
      time: new Date().toISOString()
    });
  } catch(e){
    console.error('system health', e);
    res.status(500).json({ success:false, db:{ok:false}, msg:'DB error' });
  }
});

module.exports = router;
