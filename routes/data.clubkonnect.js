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

// ========== SQL: plans table structure expected ==========
/*
CREATE TABLE IF NOT EXISTS clubkonnect_data_plans (
  id BIGSERIAL PRIMARY KEY,
  network_code TEXT NOT NULL,           -- '01' MTN, '02' Glo, '03' 9mobile, '04' Airtel
  plan_code TEXT NOT NULL,              -- DataPlan value to send to API (e.g. '1000.0', '500.01')
  name TEXT NOT NULL,                   -- Display name (e.g. '1 GB - 30 days (SME)')
  validity TEXT,                        -- Optional text e.g. '30 days'
  category TEXT,                        -- Optional e.g. 'SME', 'Awoof', 'Direct'
  provider_price NUMERIC(14,2) NOT NULL,
  sell_price NUMERIC(14,2),             -- Your price (if NULL, charge provider_price)
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_refreshed TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (network_code, plan_code)
);
CREATE INDEX IF NOT EXISTS idx_ck_plans_net ON clubkonnect_data_plans (network_code);
*/

// 1) Get plans by network (01-04)
router.get("/plans", auth, async (req, res) => {
  try {
    const network = String(req.query.network || "").trim();
    if (!["01", "02", "03", "04"].includes(network)) {
      return res.status(400).json({ success: false, msg: "Invalid network code. Use 01,02,03,04" });
    }
    const { rows } = await pool.query(
      `SELECT id, network_code, plan_code, name, validity, category,
              provider_price, COALESCE(sell_price, provider_price) AS price, active
       FROM clubkonnect_data_plans
       WHERE network_code=$1 AND active=TRUE
       ORDER BY provider_price ASC, name ASC`,
      [network]
    );
    res.json({ success: true, plans: rows });
  } catch (e) {
    console.error("CK plans:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

// 2) Admin: upsert a plan (for your own price/maintenance)
// POST body: { network_code, plan_code, name, provider_price, sell_price, validity?, category?, active? }
router.post("/plans/upsert", auth, limiter, async (req, res) => {
  try {
    // Optional: restrict to admin by checking req.session.admin
    const {
      network_code, plan_code, name, provider_price, sell_price, validity, category, active
    } = req.body || {};
    if (!["01","02","03","04"].includes(network_code) || !plan_code || !name || !provider_price) {
      return res.status(400).json({ success: false, msg: "Missing required fields" });
    }
    const pp = Number(provider_price);
    const sp = sell_price == null ? null : Number(sell_price);
    if (!Number.isFinite(pp) || pp <= 0) {
      return res.status(400).json({ success: false, msg: "Invalid provider_price" });
    }
    if (sp != null && (!Number.isFinite(sp) || sp <= 0)) {
      return res.status(400).json({ success: false, msg: "Invalid sell_price" });
    }

    const { rows } = await pool.query(
      `INSERT INTO clubkonnect_data_plans
         (network_code, plan_code, name, validity, category, provider_price, sell_price, active, last_refreshed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8,TRUE), NOW())
       ON CONFLICT (network_code, plan_code)
       DO UPDATE SET
         name=EXCLUDED.name,
         validity=EXCLUDED.validity,
         category=EXCLUDED.category,
         provider_price=EXCLUDED.provider_price,
         sell_price=EXCLUDED.sell_price,
         active=COALESCE($8, clubkonnect_data_plans.active),
         last_refreshed=NOW()
       RETURNING id`,
      [network_code, plan_code, name, validity || null, category || null, pp, sp, active]
    );
    res.json({ success: true, id: rows[0].id });
  } catch (e) {
    console.error("CK upsert plan:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

// 3) Fee meta to show on UI (from env bump + flat)
router.get("/fee-meta", auth, async (req, res) => {
  try {
    // Expose only display help (you can adjust)
    res.json({
      status: true,
      info: {
        provider: "ClubKonnect",
        base_url: CK_BASE,
      }
    });
  } catch (e) {
    res.json({ status: false });
  }
});

// Build ClubKonnect GET URL
function buildCKUrl(path, params) {
  const url = `${CK_BASE}${path}?${qs.stringify(params)}`;
  return url;
}

// 4) Purchase data (debit first, pending, call provider, finalize via callback/requery)
router.post("/buy", auth, limiter, async (req, res) => {
  const uid = req.session.user.uid;
  try {
    const { mobile_network, data_plan, mobile_number, pin } = req.body || {};
    if (!["01","02","03","04"].includes(String(mobile_network))) {
      return res.status(400).json({ success: false, msg: "Invalid network code" });
    }
    if (!data_plan) return res.status(400).json({ success: false, msg: "Select a data plan" });
    if (!isNgMobile(mobile_number)) {
      return res.status(400).json({ success: false, msg: "Enter valid 11-digit Nigerian number" });
    }
    if (!pin) return res.status(400).json({ success: false, msg: "PIN required" });

    // Get plan
    const planRes = await pool.query(
      `SELECT name, provider_price, COALESCE(sell_price, provider_price) AS price
       FROM clubkonnect_data_plans
       WHERE network_code=$1 AND plan_code=$2 AND active=TRUE`,
      [mobile_network, data_plan]
    );
    if (!planRes.rows.length) {
      return res.status(400).json({ success: false, msg: "Plan not found or inactive" });
    }
    const plan = planRes.rows[0];

    // PIN + balance check + reserve funds
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const usr = await client.query("SELECT balance, pin FROM users WHERE uid=$1 FOR UPDATE", [uid]);
      if (!usr.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ success: false, msg: "User not found" });
      }
      const okPin = await bcrypt.compare(pin, usr.rows[0].pin || "");
      if (!okPin) {
        await client.query("ROLLBACK");
        return res.status(400).json({ success: false, msg: "Invalid PIN" });
      }

      const charge = Number(plan.price);
      const balanceBefore = Number(usr.rows[0].balance || 0);
      if (balanceBefore < charge) {
        await client.query("ROLLBACK");
        return res.status(402).json({ success: false, msg: "Insufficient balance" });
      }
      const balanceAfter = +(balanceBefore - charge).toFixed(2);

      const requestId = `CK_${uid}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

      // Deduct and insert PENDING transaction
      await client.query("UPDATE users SET balance=$1 WHERE uid=$2", [balanceAfter, uid]);
      await client.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee, balance_before, balance_after,
          product, phone, transaction_ref, message, created_at)
         VALUES ($1,$2,'data','pending',$3,0,$4,$5,$6,$7,$8,$9,NOW())`,
        [
          requestId,
          uid,
          charge,
          balanceBefore,
          balanceAfter,
          `${mobile_network} - ${plan.name}`,
          mobile_number,
          requestId, // provisional, will update to orderid if returned
          "Order placed"
        ]
      );

      await client.query("COMMIT");

      // Build provider URL (GET)
      const callbackUrl = `${CK_CALLBACK_BASE}/api/data/ck/callback`; // They will append query params
      const url = buildCKUrl("/APIDatabundleV1.asp", {
        UserID: CK_USER_ID,
        APIKey: CK_API_KEY,
        MobileNetwork: mobile_network,
        DataPlan: data_plan,
        MobileNumber: mobile_number,
        RequestID: requestId,
        CallBackURL: callbackUrl
      });

      let ok = false;
      let providerOrderId = null;
      let providerMsg = "ORDER_FAILED";

      try {
        const resp = await fetch(url, { method: "GET", timeout: 20000 });
        const data = await resp.json().catch(() => ({}));

        // Expected: {"orderid":"789","statuscode":"100","status":"ORDER_RECEIVED"}
        if (data?.statuscode === "100" || data?.status === "ORDER_RECEIVED") {
          ok = true;
          providerOrderId = data?.orderid || null;
          providerMsg = data?.status || "ORDER_RECEIVED";
        } else {
          providerMsg = data?.status || data?.message || "ORDER_FAILED";
        }
      } catch (e) {
        providerMsg = e?.message || "Network error";
      }

      // Update transaction row
      if (ok) {
        await pool.query(
          `UPDATE transactions
           SET message=$1,
               transaction_ref=COALESCE($2, transaction_ref)
           WHERE request_id=$3`,
          [providerMsg, providerOrderId, requestId]
        );
        return res.json({
          success: true,
          msg: "Order received. Completing shortly.",
          request_id: requestId,
          order_id: providerOrderId,
        });
      } else {
        // Provider rejected immediately => refund and mark failed
        const client2 = await pool.connect();
        try {
          await client2.query("BEGIN");
          await client2.query(`UPDATE users SET balance = balance + $1 WHERE uid=$2`, [plan.price, uid]);
          await client2.query(
            `UPDATE transactions
             SET status='failed', message=$1
             WHERE request_id=$2`,
            [providerMsg, requestId]
          );
          await client2.query("COMMIT");
        } catch (e) {
          await client2.query("ROLLBACK");
          console.error("CK buy refund error:", e.message);
        } finally {
          client2.release();
        }

        return res.status(400).json({ success: false, msg: providerMsg });
      }
    } catch (e) {
      try { await client.query("ROLLBACK"); } catch {}
      throw e;
    } finally {
      client.release();
    }
  } catch (e) {
    console.error("CK buy:", e.message);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

// 5) Callback (GET or POST); provider appends query like:
// ?orderdate=..&orderid=..&statuscode=200&orderstatus=ORDER_COMPLETED&orderremark=...&requestid=...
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
       WHERE type='data' AND (transaction_ref=$1 OR request_id=$2)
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
         WHERE type='data' AND (transaction_ref=$1 OR request_id=$2)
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
