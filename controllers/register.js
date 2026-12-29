
// controllers/register.js
const { admin } = require('../fire');
const { pool }  = require('../db');

module.exports = async (req, res) => {
  try {
    const { fullName, email, password, phone } = req.body;

    // 1. Create Firebase user
    const userRecord = await admin.auth().createUser({
      email,
      password,
      displayName: fullName
    });

    // 2. Save to PostgreSQL
    await pool.query(
      `INSERT INTO users(uid, full_name, email, phone, balance, is_admin)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [userRecord.uid, fullName, email, phone, 2.50, false]
    );

    // 3. Start session
    req.session.user = {
      uid: userRecord.uid,
      fullName,
      email,
      phone,
      balance: 2.50
    };

    req.session.save(err => {
      if (err) return res.redirect('/register?error=session');
      res.redirect('/dashboard');
    });

  } catch (err) {
    console.error('Register error:', err);
    res.redirect(`/register?error=${encodeURIComponent(err.message)}`);
  }
};
