// server/users.search.admin.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');

function ensureAdmin(req,res,next){
  if (!req.session?.admin || req.session.admin.role!=='admin')
    return res.status(401).json({ success:false, msg:'Unauthorized' });
  next();
}

/**
 * GET /api/admin/users-search
 * Query:
 *   q?            = free text (name/email/phone/uid). Phone must include your stored prefix format.
 *   hasPin?       = yes|no
 *   minBalance?   = number
 *   maxBalance?   = number
 *   activeDays?   = number (users with a tx within N days)
 *   limit?        = 50 (max 100)
 */
router.get('/', ensureAdmin, async (req, res) => {
  const q = (req.query.q || '').trim().toLowerCase();
  const hasPin = (req.query.hasPin || '').toLowerCase();
  const minBalance = req.query.minBalance ? Number(req.query.minBalance) : null;
  const maxBalance = req.query.maxBalance ? Number(req.query.maxBalance) : null;
  const activeDays = req.query.activeDays ? Number(req.query.activeDays) : null;
  const limit = Math.min(parseInt(req.query.limit || '50', 10), 100);

  const cond = [];
  const params = [];
  let i = 1;

  if (q){
    cond.push(`(lower(u.full_name) LIKE $${i} OR lower(u.email) LIKE $${i} OR u.phone LIKE $${i} OR lower(u.uid::text) LIKE $${i})`);
    params.push(`%${q}%`); i++;
  }
  if (hasPin === 'yes'){ cond.push(`u.pin IS NOT NULL`); }
  if (hasPin === 'no'){  cond.push(`u.pin IS NULL`); }
  if (minBalance !== null){ cond.push(`u.balance >= $${i++}`); params.push(minBalance); }
  if (maxBalance !== null){ cond.push(`u.balance <= $${i++}`); params.push(maxBalance); }

  // Last activity join (max tx date)
  const activeJoin = `
    LEFT JOIN LATERAL (
      SELECT MAX(t.created_at) AS last_tx
      FROM transactions t
      WHERE t.uid = u.uid
    ) tx ON TRUE
  `;
  if (activeDays && activeDays > 0){
    cond.push(`tx.last_tx > NOW() - ($${i}::text || ' days')::interval`);
    params.push(String(activeDays)); i++;
  }

  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';

  const sql = `
    SELECT u.uid::text AS uid, u.full_name, u.email, u.phone, u.balance, tx.last_tx
    FROM users u
    ${activeJoin}
    ${where}
    ORDER BY COALESCE(tx.last_tx, '1970-01-01') DESC, u.full_name ASC
    LIMIT ${limit}
  `;

  try{
    const { rows } = await pool.query(sql, params);
    res.json({ success:true, rows });
  } catch (e){
    console.error('Admin users-search error:', e);
    res.status(500).json({ success:false, msg:'Server error' });
  }
});

module.exports = router;
