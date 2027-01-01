// Retired website shop. Historical operations only.
// routes/airtime-cash.js
const express = require("express");
const router = express.Router();
const { pool } = require("../db");
const crypto = require("crypto");
function auth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, msg: "Unauthorized" });
  next();
}

router.post("/i-sent", auth, async (req, res) => {
  try {
    const { request_id } = req.body || {};
    const uid = req.session.user.uid;
    if (!request_id) return res.status(400).json({ success: false, msg: "request_id required" });

    const { rows } = await pool.query(
      `UPDATE airtime_sales
       SET status = CASE WHEN status='awaiting_transfer' THEN 'user_sent' ELSE status END,
           user_sent_at = CASE WHEN status='awaiting_transfer' THEN NOW() ELSE user_sent_at END,
           updated_at = NOW()
       WHERE request_id=$1 AND uid=$2 AND status IN ('awaiting_transfer','user_sent','verifying')
       RETURNING request_id, status, network, expected_amount, payout_amount, recipient_number, expected_sender`,
      [request_id, uid]
    );
    if (!rows.length) return res.status(404).json({ success: false, msg: "Sale not found" });

    res.json({ success: true, sale: rows[0], msg:require('../server/settlement/store').active()?'Marked as sent. Awaiting review.':'Marked as sent. We’ll verify automatically via SMS.' });
  } catch (e) {
    console.error("aircash i-sent:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

// USER: Status
// GET /api/airtime-cash/status?request_id=...
router.get("/status", auth, async (req, res) => {
  try {
    const { request_id } = req.query || {};
    const uid = req.session.user.uid;
    if (!request_id) return res.status(400).json({ success: false, msg: "request_id required" });

    const { rows } = await pool.query(
      `SELECT request_id, network, expected_amount, payout_amount, expected_sender,
              recipient_number, status, message, created_at, updated_at, completed_at
       FROM airtime_sales WHERE request_id=$1 AND uid=$2`,
      [request_id, uid]
    );
    if (!rows.length) return res.status(404).json({ success: false, msg: "Not found" });
    res.json({ success: true, sale: rows[0] });
  } catch (e) {
    console.error("aircash status:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* ================= ADMIN APIs ================= */

function adminAuth(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== "admin") {
    return res.status(401).json({ success: false, msg: "Unauthorized" });
  }
  next();
}

// List sales
// GET /api/admin/airtime-cash?s=awaiting_transfer|user_sent|completed|rejected&q=phone|request_id
router.get("/admin", adminAuth, async (req, res) => {
  try {
    const { s, q, page = 1, pageSize = 50 } = req.query || {};
    const vals = [];
    let where = "WHERE 1=1";
    if (s) { vals.push(s); where += ` AND status=$${vals.length}`; }
    if (q) {
      vals.push(`%${q}%`);
      where += ` AND (request_id ILIKE $${vals.length} OR expected_sender ILIKE $${vals.length} OR uid ILIKE $${vals.length})`;
    }
    const limit = Math.min(Number(pageSize) || 50, 200);
    const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

    const { rows } = await pool.query(
      `SELECT id, request_id, uid, network, expected_amount, payout_amount, discount_percent,
              expected_sender, recipient_number, status, message, matched_sms_id, created_at, updated_at, completed_at
       FROM airtime_sales
       ${where}
       ORDER BY created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      vals
    );
    res.json({ success: true, data: rows });
  } catch (e) {
    console.error("aircash admin list:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

// List unmatched SMS inbox
// GET /api/admin/airtime-cash/sms?unmatched=1&q=
router.get("/admin/sms", adminAuth, async (req, res) => {
  try {
    const { unmatched, q, page = 1, pageSize = 50 } = req.query || {};
    const vals = [];
    let where = "WHERE 1=1";
    if (unmatched === "1") where += " AND matched=FALSE";
    if (q) {
      vals.push(`%${q}%`);
      where += ` AND (sender ILIKE $${vals.length} OR body ILIKE $${vals.length})`;
    }
    const limit = Math.min(Number(pageSize) || 50, 200);
    const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

    const { rows } = await pool.query(
      `SELECT id, sender, body, sim, message_time, received_at, parsed_amount, network, matched
       FROM sms_inbox
       ${where}
       ORDER BY received_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      vals
    );
    res.json({ success: true, data: rows });
  } catch (e) {
    console.error("aircash admin sms:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

// Admin: Approve (manual credit) if auto-match failed
// POST /api/admin/airtime-cash/approve { id }
router.post("/admin/approve", adminAuth, async (req, res) => {
  try {
    const { id } = req.body || {};
    if (!id) return res.status(400).json({ success: false, msg: "id required" });

    const sRes = await pool.query(
      `SELECT * FROM airtime_sales WHERE id=$1 FOR UPDATE`,
      [id]
    );
    if (!sRes.rows.length) return res.status(404).json({ success: false, msg: "Sale not found" });
    const sale = sRes.rows[0];
    if (sale.status === "completed") return res.json({ success: true, msg: "Already completed" });

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current=await client.query('select status,payout_amount,uid from airtime_sales where id=$1 for update',[id]);
      if(!['awaiting_transfer','user_sent','verifying'].includes(current.rows[0]?.status)||current.rows[0].uid!==sale.uid||Number(current.rows[0].payout_amount)!==Number(sale.payout_amount)){await client.query('ROLLBACK');return res.status(409).json({success:false,msg:'Sale changed. Refresh.'})}
      // lock user row
      const u = await client.query(`SELECT balance FROM users WHERE uid=$1 FOR UPDATE`, [sale.uid]);
      if (!u.rows.length) { await client.query("ROLLBACK"); return res.status(404).json({ success: false, msg: "User not found" }); }
      const before = Number(u.rows[0].balance || 0);
      const after = +(before + Number(sale.payout_amount)).toFixed(2);

      await client.query(`UPDATE users SET balance=$1 WHERE uid=$2`, [after, sale.uid]);

      const fee = Math.max(0, Number(sale.expected_amount) - Number(sale.payout_amount));
      await client.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee, balance_before, balance_after,
          product, phone, transaction_ref, message, created_at)
         VALUES ($1,$2,'airtime_cash','success',$3,$4,$5,$6,
                 $7,$8,$9,$10,NOW())`,
        [
          sale.request_id,
          sale.uid,
          sale.payout_amount,
          fee,
          before,
          after,
          `Airtime→Cash ${sale.network} ₦${Number(sale.expected_amount).toLocaleString()}`,
          sale.expected_sender,
          sale.matched_sms_id ? `SMS${sale.matched_sms_id}` : sale.request_id,
          "Manual approval",
        ]
      );

      await client.query(
        `UPDATE airtime_sales SET status='completed', message=$1, completed_at=NOW(), updated_at=NOW() WHERE id=$2`,
        ["Approved by admin", sale.id]
      );
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }

    res.json({ success: true, msg: "Approved and credited" });
  } catch (e) {
    console.error("aircash admin approve:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

// Admin: Reject sale
// POST /api/admin/airtime-cash/reject { id, reason }
router.post("/admin/reject", adminAuth, async (req, res) => {
  try {
    const { id, reason } = req.body || {};
    if (!id) return res.status(400).json({ success: false, msg: "id required" });
    await pool.query(
      `UPDATE airtime_sales SET status='rejected', message=$1, updated_at=NOW() WHERE id=$2 AND status<>'completed'`,
      [reason || "Rejected by admin", id]
    );
    res.json({ success: true, msg: "Rejected" });
  } catch (e) {
    console.error("aircash admin reject:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

// Admin: Manually link an SMS to a sale (optional)
// POST /api/admin/airtime-cash/link { sale_id, sms_id }
router.post("/admin/link", adminAuth, async (req, res) => {
  try {
    const { sale_id, sms_id } = req.body || {};
    if (!sale_id || !sms_id) return res.status(400).json({ success: false, msg: "sale_id and sms_id required" });

    const sRes = await pool.query(`SELECT * FROM airtime_sales WHERE id=$1`, [sale_id]);
    const mRes = await pool.query(`SELECT * FROM sms_inbox WHERE id=$1`, [sms_id]);
    if (!sRes.rows.length || !mRes.rows.length) return res.status(404).json({ success: false, msg: "Not found" });
    await pool.query(`UPDATE airtime_sales SET matched_sms_id=$1, updated_at=NOW() WHERE id=$2`, [sms_id, sale_id]);
    await pool.query(`UPDATE sms_inbox SET matched=TRUE WHERE id=$1`, [sms_id]);

    res.json({ success: true, msg: "Linked" });
  } catch (e) {
    console.error("aircash admin link:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

module.exports = router;
