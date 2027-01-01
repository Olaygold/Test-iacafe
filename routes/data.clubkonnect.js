// Retired website shop. Historical operations only.
// routes/data.clubkonnect.js
const express = require("express");
const router = express.Router();
const fetch = require("node-fetch"); // npm i node-fetch@2
const { pool } = require("../db");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const qs = require("querystring");

// ENV
const CK_USER_ID = process.env.CLUBKONNECT_USER_ID;
const CK_API_KEY = process.env.CLUBKONNECT_API_KEY;
const CK_CALLBACK_BASE = process.env.CLUBKONNECT_CALLBACK_BASE || "https://your-domain.com"; // e.g., https://iacafe.com.ng
const CK_BASE = "https://www.nellobytesystems.com";

// Limits
const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

// Auth
function auth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, msg: "Unauthorized" });
  next();
}

// Helpers
const isNgMobile = (s) => typeof s === "string" && /^0\d{10}$/.test(s.trim());
const now = () => new Date().toISOString();
const safeNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
// Build ClubKonnect GET URL
function buildCKUrl(path, params) {
  const url = `${CK_BASE}${path}?${qs.stringify(params)}`;
  return url;
}
// 5) Callback (GET or POST); provider appends query like:
// ?orderdate=..&orderid=..&statuscode=200&orderstatus=ORDER_COMPLETED&orderremark=...&requestid=...
router.use((req,res,next)=>{
 if(!require('../server/settlement/store').active())return next();
 return res.status(202).json({success:true,message:'Check the ledger. CK notices cannot directly settle orders.'});
});
router.all("/callback", async (req, res) => {
  try {
    const q = req.method === "GET" ? req.query : (req.body || {});
    const orderId = q.orderid || q.OrderID || q.orderId || null;
    const statusCode = String(q.statuscode || q.StatusCode || "").trim();
    const orderStatus = (q.orderstatus || q.OrderStatus || q.status || "").toString();
    const remark = (q.orderremark || q.OrderRemark || q.remark || "").toString();
    const requestId = q.requestid || q.RequestID || null;

    // Find by orderId (transaction_ref) or requestId
    const match = await pool.query(
      `SELECT id, uid, status, amount, fee, transaction_ref, request_id
       FROM transactions
       WHERE type='data' AND lower(provider) in ('clubkonnect','ck') AND (transaction_ref=$1 OR request_id=$2)
       ORDER BY created_at DESC LIMIT 1`,
      [orderId, requestId]
    );
    if (!match.rows.length) {
      // Ack anyway
      return res.status(200).send("OK");
    }
    const tx = match.rows[0];

    // Idempotent update
    if ((tx.status || "").toLowerCase() === "success") {
      return res.status(200).send("OK");
    }

    if (statusCode === "200" || orderStatus === "ORDER_COMPLETED") {
      await pool.query(
        `UPDATE transactions
         SET status='success', message=$1
         WHERE id=$2`,
        [remark || "ORDER_COMPLETED", tx.id]
      );
    } else if (orderStatus === "ORDER_CANCELLED" || statusCode === "400") {
      // Refund (amount only; fee was 0 for data)
      await pool.query("BEGIN");
      try {
        await pool.query(`UPDATE users SET balance = balance + $1 WHERE uid=$2`, [tx.amount, tx.uid]);
        await pool.query(
          `UPDATE transactions SET status='failed', message=$1 WHERE id=$2`,
          [remark || "ORDER_CANCELLED", tx.id]
        );
        await pool.query("COMMIT");
      } catch (e) {
        await pool.query("ROLLBACK");
        throw e;
      }
    } else {
      // keep pending with updated message
      await pool.query(
        `UPDATE transactions SET message=$1 WHERE id=$2`,
        [remark || orderStatus || "PENDING", tx.id]
      );
    }

    return res.status(200).send("OK");
  } catch (e) {
    console.error("CK callback:", e.message);
    return res.status(200).send("OK");
  }
});

// 6) Requery by orderid or request_id
router.get("/requery", auth, async (req, res) => {
  try {
    const orderId = req.query.orderid || "";
    const requestId = req.query.requestid || "";

    if (!orderId && !requestId) {
      return res.status(400).json({ success: false, msg: "orderid or requestid required" });
    }

    const url = buildCKUrl("/APIQueryV1.asp", {
      UserID: CK_USER_ID,
      APIKey: CK_API_KEY,
      ...(orderId ? { OrderID: orderId } : {}),
      ...(requestId ? { RequestID: requestId } : {}),
    });

    const resp = await fetch(url, { method: "GET", timeout: 20000 });
    const data = await resp.json().catch(() => ({}));
    // Sample success: {"date":"22th-Jul-2023","orderid":"...","statuscode":"200","status":"ORDER_COMPLETED", ...}

    // Update local transaction
    if (data?.orderid || requestId) {
      const tRes = await pool.query(
        `SELECT id, uid, status, amount FROM transactions
         WHERE type='data' AND lower(provider) in ('clubkonnect','ck') AND (transaction_ref=$1 OR request_id=$2)
         ORDER BY created_at DESC LIMIT 1`,
        [data.orderid || null, requestId || null]
      );
      if (tRes.rows.length) {
        const tx = tRes.rows[0];
        const sc = String(data.statuscode || "").trim();
        const st = (data.status || "").toString();

        if (sc === "200" || st === "ORDER_COMPLETED") {
          if ((tx.status || "").toLowerCase() !== "success") {
            await pool.query(
              `UPDATE transactions SET status='success', message=$1 WHERE id=$2`,
              [data.remark || data.orderremark || "ORDER_COMPLETED", tx.id]
            );
          }
        } else if (st === "ORDER_CANCELLED") {
          // refund
          await pool.query("BEGIN");
          try {
            await pool.query(`UPDATE users SET balance = balance + $1 WHERE uid=$2`, [tx.amount, tx.uid]);
            await pool.query(
              `UPDATE transactions SET status='failed', message=$1 WHERE id=$2`,
              [data.remark || data.orderremark || "ORDER_CANCELLED", tx.id]
            );
            await pool.query("COMMIT");
          } catch (e) {
            await pool.query("ROLLBACK");
            throw e;
          }
        } else {
          await pool.query(
            `UPDATE transactions SET message=$1 WHERE id=$2`,
            [data.remark || data.orderremark || st || "PENDING", tx.id]
          );
        }
      }
    }

    res.json({ success: true, provider: data });
  } catch (e) {
    console.error("CK requery:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

module.exports = router;
