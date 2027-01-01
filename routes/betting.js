// Retired website shop. Historical operations only.
const express = require("express");
const router = express.Router();
const fetch = require("node-fetch"); // npm i node-fetch@2
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { pool } = require("../db"); // same pool as airtime
function auth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, code: "rest_forbidden", msg: "Unauthorized" });
  next();
}

router.get("/recent", auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { rows } = await pool.query(
      `SELECT request_id, status, amount, fee, balance_before, balance_after,
              customer_id, service_id, message, created_at
       FROM transactions
       WHERE uid=$1 AND type='betting'
       ORDER BY created_at DESC
       LIMIT 5`,
      [uid]
    );

    const txs = rows.map((tx) => {
      let customer_name = tx.customer_id;
      try {
        const obj = JSON.parse(tx.message || "{}");
        if (obj.customerName) customer_name = obj.customerName;
      } catch {}
      return { ...tx, customer_name };
    });

    res.json({ success: true, transactions: txs });
  } catch (err) {
    console.error("Recent betting transactions error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* 3) Status (for polling) */
router.get("/status", auth, async (req, res) => {
  try {
    const { request_id } = req.query || {};
    const { uid } = req.session.user;
    if (!request_id) return res.status(400).json({ success: false, msg: "missing request_id" });

    const { rows } = await pool.query(
      `SELECT status FROM transactions WHERE uid=$1 AND type='betting' AND request_id=$2 LIMIT 1`,
      [uid, String(request_id)]
    );
    if (!rows.length) return res.status(404).json({ success: false, msg: "not found" });
    res.json({ success: true, status: rows[0].status });
  } catch (err) {
    console.error("status error:", err);
    res.status(500).json({ success: false, msg: "server error" });
  }
});

/* 4) Webhook (optional) */
router.post("/webhook", express.json(), async (req, res) => {
  try {
    if(require('../server/settlement/store').active())return res.status(202).json({ok:true});
    const ev = req.body || {};
    const request_id = ev?.data?.request_id || ev?.request_id;
    const order_id = ev?.data?.order_id || ev?.order_id;
    const msg = String(ev?.message || ev?.data?.status || "").toLowerCase();

    if (!request_id && !order_id) {
      return res.status(400).json({ ok: false, msg: "missing identifiers" });
    }

    let mapped = "pending";
    if (msg.includes("order completed") || msg.includes("completed-api")) mapped = "success";
    else if (msg.includes("order processing") || msg.includes("processing-api") || msg.includes("processing")) mapped = "pending";
    else if (msg.includes("order refunded") || msg.includes("refunded")) mapped = "refunded";
    else if (msg.includes("failed") || msg.includes("error") || msg.includes("declined")) mapped = "failed";

    const sql = request_id
      ? "SELECT uid, amount, fee, status FROM transactions WHERE request_id=$1 AND type='betting' LIMIT 1"
      : "SELECT uid, amount, fee, status FROM transactions WHERE order_id=$1 AND type='betting' LIMIT 1";
    const { rows } = await pool.query(sql, [request_id || order_id]);
    if (!rows.length) return res.json({ ok: true });

    const { uid, amount, fee, status: currentStatus } = rows[0];

    if(!['pending','processing'].includes(currentStatus))return res.json({ok:true});
    await pool.query(
      `UPDATE transactions SET status=$1, message=$2
       WHERE type='betting' AND ${request_id ? "request_id" : "order_id"}=$3`,
      [mapped, ev?.message || mapped, request_id || order_id]
    );

    const shouldRefund =
      (mapped === "refunded" || mapped === "failed") &&
      (currentStatus === "pending" || currentStatus === "success");

    if (shouldRefund) {
      const addBack = Number((Number(amount) + Number(fee)).toFixed(2));
      await pool.query("UPDATE users SET balance = balance + $1 WHERE uid=$2", [addBack, uid]);
      await pool.query(
        `UPDATE transactions
           SET balance_after = balance_before,
               message = CONCAT(COALESCE(message,''), ' | Auto-refund (webhook)')
         WHERE ${request_id ? "request_id" : "order_id"}=$1`,
        [request_id || order_id]
      );
    }

    res.json({ ok: true });
  } catch (err) {
    console.error("Betting webhook error:", err);
    res.status(500).json({ ok: false });
  }
});

module.exports = router;
