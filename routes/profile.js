
// routes/profile.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const bcrypt = require('bcrypt');




// Ensure schema: phone_locked once-only update flag
// Provisioned by migrations/002_platform.sql.

function auth(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// GET /api/profile/me
router.get('/me', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;

    const u = await pool.query(
      `SELECT uid, full_name, email, phone, balance, COALESCE(phone_locked,false) AS phone_locked
       FROM users WHERE uid=$1`,
      [uid]
    );
    if (!u.rows[0]) return res.status(404).json({ success: false, msg: 'User not found' });

    const dep = await pool.query(
  `SELECT COALESCE(SUM(amount::numeric),0) AS total
     FROM transactions
    WHERE uid=$1
      AND status ILIKE $2
      AND (LOWER(type) LIKE 'fund%' OR LOWER(type) LIKE 'deposit%')`,
  [uid, 'success%']
);

    res.json({
      success: true,
      user: {
        uid: u.rows[0].uid,
        full_name: u.rows[0].full_name,
        email: u.rows[0].email,
        phone: u.rows[0].phone,
        balance: u.rows[0].balance,
        phone_locked: u.rows[0].phone_locked,
        deposit_total: dep.rows[0]?.total || 0
      }
    });
  } catch (err) {
    console.error('GET /api/profile/me error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// POST /api/profile/password
// body: { old_password, new_password, confirm_password }
router.post('/password', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { old_password, new_password, confirm_password } = req.body;

    if (!old_password || !new_password || !confirm_password) {
      return res.status(400).json({ success: false, msg: 'All fields are required' });
    }
    if (new_password !== confirm_password) {
      return res.status(400).json({ success: false, msg: 'Passwords do not match' });
    }
    if (typeof new_password!=='string'||new_password.length<10||Buffer.byteLength(new_password)>72) {
      return res.status(400).json({ success: false, msg: 'New password must be at least 10 characters and at most 72 bytes' });
    }

    const r = await pool.query('SELECT password FROM users WHERE uid=$1', [uid]);
    if (!r.rows[0]) return res.status(404).json({ success: false, msg: 'User not found' });

    const ok = await bcrypt.compare(old_password, r.rows[0].password);
    if (!ok) return res.status(400).json({ success: false, msg: 'Old password is incorrect' });

    const hashed = await bcrypt.hash(new_password, 12);
    const changed=await pool.query('UPDATE users SET password=$1,auth_revision=auth_revision+1,reset_token=NULL,reset_expiry=NULL WHERE uid=$2 AND password=$3 RETURNING auth_revision',[hashed,uid,r.rows[0].password]);
    if(!changed.rowCount)return res.status(409).json({success:false,msg:'Password changed. Please sign in again.'});

    const user={...req.session.user,revision:changed.rows[0].auth_revision};
    await new Promise((resolve,reject)=>req.session.regenerate(e=>e?reject(e):resolve()));req.session.user=user;
    await new Promise((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));
    res.json({ success: true, msg: 'Password updated successfully' });
  } catch (err) {
    console.error('POST /api/profile/password error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// POST /api/profile/pin/update
// body: { old_pin, new_pin, confirm_pin }  (4-digit)
router.post('/pin/update', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { old_pin, new_pin, confirm_pin } = req.body;

    if (!old_pin || !new_pin || !confirm_pin) {
      return res.status(400).json({ success: false, msg: 'All fields are required' });
    }
    if (!/^\d{4}$/.test(old_pin) || !/^\d{4}$/.test(new_pin) || !/^\d{4}$/.test(confirm_pin)) {
      return res.status(400).json({ success: false, msg: 'PINs must be 4 digits' });
    }
    if (new_pin !== confirm_pin) {
      return res.status(400).json({ success: false, msg: 'New PIN and confirmation do not match' });
    }

    const r = await pool.query('SELECT pin FROM users WHERE uid=$1', [uid]);
    if (!r.rows[0]) return res.status(404).json({ success: false, msg: 'User not found' });
    if (!r.rows[0].pin) {
      return res.status(400).json({ success: false, msg: 'No PIN set yet. Please create a PIN first.' });
    }

    const ok = await bcrypt.compare(old_pin, r.rows[0].pin);
    if (!ok) return res.status(400).json({ success: false, msg: 'Old PIN is incorrect' });

    const hashed = await bcrypt.hash(new_pin, 10);
    await pool.query('UPDATE users SET pin=$1 WHERE uid=$2', [hashed, uid]);

    res.json({ success: true, msg: 'PIN updated successfully' });
  } catch (err) {
    console.error('POST /api/profile/pin/update error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// POST /api/profile/phone   (user can update phone ONCE; then phone_locked=true)
// body: { new_phone, password }
router.post('/phone', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { new_phone, password } = req.body;

    if (!new_phone || !password) {
      return res.status(400).json({ success: false, msg: 'New phone and password are required' });
    }

    const r = await pool.query(
      'SELECT password, COALESCE(phone_locked,false) AS phone_locked FROM users WHERE uid=$1',
      [uid]
    );
    if (!r.rows[0]) return res.status(404).json({ success: false, msg: 'User not found' });

    if (r.rows[0].phone_locked) {
      return res.status(403).json({
        success: false,
        msg: 'Phone update locked. Please contact admin to change again.'
      });
    }

    const ok = await bcrypt.compare(password, r.rows[0].password);
    if (!ok) return res.status(400).json({ success: false, msg: 'Password is incorrect' });

    if(!/^0[789][01]\d{8}$/.test(new_phone))return res.status(400).json({msg:'Invalid number'});
    const changed=await require('../lib/settle').atomic(pool,async c=>{await c.query('select pg_advisory_xact_lock(hashtextextended($1,2))',[new_phone]);const result=await c.query('update users set phone=$1,phone_locked=true where uid=$2 and phone_locked is not true and not exists(select 1 from users where phone=$1 and uid<>$2)',[new_phone,uid]);if(result.rowCount)await c.query("delete from cafe_ops.hub_identities where uid=$1 and provider='phone'",[uid]);return result.rowCount});if(!changed)return res.status(409).json({msg:'Phone unavailable'});
    if (req.session.user) req.session.user.phone = new_phone;

    res.json({ success: true, msg: 'Phone updated. Future changes require admin approval.' });
  } catch (err) {
    console.error('POST /api/profile/phone error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
