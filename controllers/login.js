// controllers/login.js
const { pool }  = require('../db');
const { admin } = require('../fire');

module.exports = async (req, res) => {
  try {
    const { idToken } = req.body;
    if (!idToken) {
      return res.status(400).json({ success: false, message: "No token provided" });
    }

    // 1️⃣ Verify Firebase ID token
    const decodedToken = await admin.auth().verifyIdToken(idToken);
    const uid = decodedToken.uid;

    // 2️⃣ Get user from PostgreSQL
    const result = await pool.query("SELECT * FROM users WHERE uid=$1", [uid]);
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: "User not found in PostgreSQL" });
    }

    const user = result.rows[0];

    // 3️⃣ Store user in session
    req.session.user = {
      uid: user.uid,
      fullName: user.full_name,
      email: user.email,
      phone: user.phone,
      balance: user.balance
    };

    req.session.save(err => {
      if (err) {
        console.error("Session save error:", err);
        return res.status(500).json({ success: false, message: "Session failed" });
      }

      console.log("✅ User logged in:", user.email);
      // 🔥 return JSON instead of redirect
      res.json({ success: true, redirect: "/dashboard" });
    });

  } catch (error) {
    console.error("Login Error:", error.message);
    res.status(401).json({ success: false, message: "Invalid login credentials" });
  }
};
