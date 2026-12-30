
/* routes/spin.js */
const express = require("express");
const router = express.Router();
const { pool } = require("../db");



/**
 * WHEEL SEGMENTS - amounts and weights (weights determine probability)
 * Larger amounts should be rarer -> give them smaller weights.
 * Adjust weights to tune odds. Sum of weights can be any positive number.
 */
const WHEEL_SEGMENTS = [
  { amount: 10, weight: 30 },
  { amount: 20, weight: 25 },
  { amount: 50, weight: 18 },
  { amount: 100, weight: 10},
  { amount: 200, weight: 2 },
  { amount: 500, weight: 0.1 },   // rare
  { amount: 1500, weight: 0 },  // very rare
];

// Helper: pick weighted index
function pickWeightedIndex(segments) {
  const total = segments.reduce((s, x) => s + x.weight, 0);
  let r = Math.random() * total;
  for (let i = 0; i < segments.length; i++) {
    r -= segments[i].weight;
    if (r <= 0) return i;
  }
  return segments.length - 1;
}

// Ensure spin columns exist (safe to call multiple times)
async function ensureColumns() {
  try {
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='spin_chances') THEN
          ALTER TABLE users ADD COLUMN spin_chances INTEGER DEFAULT 0;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='last_daily_spin_at') THEN
          ALTER TABLE users ADD COLUMN last_daily_spin_at DATE;
        END IF;
      END$$;
    `);
  } catch (e) {
    // If users table doesn't exist or permission issues, log and continue
    console.error("ensureColumns error (non-fatal):", e.message || e);
  }
}
ensureColumns().catch(err => console.error("ensureColumns failed:", err));

// Helper: award one daily chance if user hasn't spun today
/*. async function maybeGiveDailyChance(uid) {
  // Compare dates in UTC to avoid timezone issues — store DATE (without time)
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const u = await client.query("SELECT last_daily_spin_at, spin_chances FROM users WHERE uid=$1 FOR UPDATE", [uid]);
    if (!u.rows[0]) {
      await client.query("COMMIT");
      return;
    }
    const row = u.rows[0];
    const lastDate = row.last_daily_spin_at; // null or date
    const now = new Date();
    const todayStr = now.toISOString().slice(0,10); // YYYY-MM-DD
    const lastStr = lastDate ? lastDate.toISOString().slice(0,10) : null;

    if (lastStr !== todayStr) {
      // Give one chance for today and update last_daily_spin_at to today
      const newChances = (Number(row.spin_chances || 0) + 1);
      await client.query("UPDATE users SET spin_chances=$1, last_daily_spin_at=$2 WHERE uid=$3", [newChances, todayStr, uid]);
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("maybeGiveDailyChance error:", e);
  } finally {
    client.release();
  }
}

/* -----------------------------------
   GET /spin/status
   - Returns spin chances, recent wins, wheel segments for frontend
   - Auto-awards daily chance (1/day)
------------------------------------ */
router.get("/status", async (req, res) => {
  try {
    if (!req.session || !req.session.user) return res.status(401).json({ success: false, msg: "Unauthorized" });
    const uid = req.session.user.uid;

    // Attempt to grant daily chance if eligible
    await maybeGiveDailyChance(uid);

    // Read user chances + balance
    const userQ = await pool.query("SELECT spin_chances, balance FROM users WHERE uid=$1", [uid]);
    if (!userQ.rows[0]) return res.status(404).json({ success: false, msg: "User not found" });

    const chances = Number(userQ.rows[0].spin_chances || 0);

    // Recent wins (type spinwin)
    const txQ = await pool.query(
      `SELECT amount, status, created_at
       FROM transactions
       WHERE uid=$1 AND type='spinwin'
       ORDER BY created_at DESC
       LIMIT 10`,
      [uid]
    );

    res.json({
      success: true,
      chances,
      recent_wins: txQ.rows.map(r => ({ amount: Number(r.amount), status: r.status, created_at: r.created_at })),
      wheel: { segments: WHEEL_SEGMENTS.map(s => s.amount) },
      message: "OK",
    });
  } catch (err) {
    console.error("Spin status error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* -----------------------------------
   POST /spin/spin
   - Consumes 1 chance
   - Picks prize server-side (weighted)
   - Credits user immediately
   - Logs transaction type='spinwin'
------------------------------------ */
router.post("/spin", async (req, res) => {
  const client = await pool.connect();
  try {
    if (!req.session || !req.session.user) {
      client.release();
      return res.status(401).json({ success: false, msg: "Unauthorized" });
    }
    const uid = req.session.user.uid;

    await client.query("BEGIN");

    // Lock user row for safety
    const ures = await client.query("SELECT balance, spin_chances FROM users WHERE uid=$1 FOR UPDATE", [uid]);
    if (!ures.rows[0]) {
      await client.query("ROLLBACK");
      client.release();
      return res.status(404).json({ success: false, msg: "User not found" });
    }

    let chances = Number(ures.rows[0].spin_chances || 0);
    const balanceBefore = Number(ures.rows[0].balance || 0);

    if (chances <= 0) {
      await client.query("ROLLBACK");
      client.release();
      return res.status(400).json({ success: false, msg: "no_chances_left" });
    }

    // Pick weighted index and prize
    const index = pickWeightedIndex(WHEEL_SEGMENTS);
    const prize = WHEEL_SEGMENTS[index].amount;

    // Consume chance and add prize to balance
    chances -= 1;
    const balanceAfter = balanceBefore + prize;

    await client.query("UPDATE users SET spin_chances=$1, balance=$2 WHERE uid=$3", [chances, balanceAfter, uid]);

    // Insert transaction record (type spinwin)
    await client.query(
      `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee, balance_before, balance_after,
          customer_id, service_id, reference, order_id, message, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())`,
      [
        `spin_${uid}_${Date.now()}`,
        uid,
        "spinwin",
        "success",
        prize,
        0,
        balanceBefore,
        balanceAfter,
        null,
        null,
        null,
        null,
        JSON.stringify({ reason: "Spin & Win prize" }),
      ]
    );

    await client.query("COMMIT");
    client.release();

    // Return prize and index so frontend animates correctly
    res.json({
      success: true,
      prize,
      segmentIndex: index,
      chances_left: chances,
      msg: `You won ₦${prize.toLocaleString()}!`,
    });
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    client.release();
    console.error("Spin spin error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});


/* -----------------------------------
   POST /spin/buy
   - Purchase 1 spin chance for ₦50
------------------------------------ */
router.post("/buy", async (req, res) => {
  const client = await pool.connect();
  try {
    if (!req.session || !req.session.user) {
      client.release();
      return res.status(401).json({ success: false, msg: "Unauthorized" });
    }

    const uid = req.session.user.uid;
    const price = 50; // cost per spin chance

    await client.query("BEGIN");

    // Lock user row
    const ures = await client.query("SELECT balance, spin_chances FROM users WHERE uid=$1 FOR UPDATE", [uid]);
    if (!ures.rows[0]) {
      await client.query("ROLLBACK");
      client.release();
      return res.status(404).json({ success: false, msg: "User not found" });
    }

    let balance = Number(ures.rows[0].balance || 0);
    let chances = Number(ures.rows[0].spin_chances || 0);

    if (balance < price) {
      await client.query("ROLLBACK");
      client.release();
      return res.status(400).json({ success: false, msg: "insufficient_balance" });
    }

    // Deduct money & add 1 spin chance
    balance -= price;
    chances += 1;

    await client.query(
      "UPDATE users SET balance=$1, spin_chances=$2 WHERE uid=$3",
      [balance, chances, uid]
    );

    // Log transaction
    await client.query(
      `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee, balance_before, balance_after,
          customer_id, service_id, reference, order_id, message, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())`,
      [
        `buy_spin_${uid}_${Date.now()}`,
        uid,
        "buy_spin",
        "success",
        price,
        0,
        balance + price,
        balance,
        null,
        null,
        null,
        null,
        JSON.stringify({ reason: "Purchased 1 spin chance" }),
      ]
    );

    await client.query("COMMIT");
    client.release();

    res.json({ success: true, chances, balance, msg: "Spin chance purchased successfully!" });
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch (_) {}
    client.release();
    console.error("Buy spin error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});


/* -----------------------------------
   Optional: redeem referral promo (grant extra chances)
   Example: POST /spin/redeem-referral { promo_code:'Wizia', proof: '...' }
------------------------------------ */
router.post("/redeem-referral", async (req, res) => {
  try {
    if (!req.session || !req.session.user) return res.status(401).json({ success: false, msg: "Unauthorized" });
    const uid = req.session.user.uid;
    const { promo_code } = req.body;
    if (!promo_code || promo_code.toLowerCase() !== "wizia") return res.status(400).json({ success: false, msg: "invalid_promo" });

    // NOTE: production should validate 'proof' or referral counts
    const grant = 5; // example grant
    const q = await pool.query("UPDATE users SET spin_chances = COALESCE(spin_chances,0) + $1 WHERE uid=$2 RETURNING spin_chances", [grant, uid]);
    res.json({ success: true, msg: `Granted ${grant} chances`, chances: q.rows[0].spin_chances });
  } catch (err) {
    console.error("Redeem referral error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

module.exports = router;
