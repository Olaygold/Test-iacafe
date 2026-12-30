
/* routes/betting.js */
const express = require("express");
const router = express.Router();
const fetch = require("node-fetch"); // npm i node-fetch@2
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { pool } = require("../db"); // same pool as airtime

const VTU_BASE = "https://vtu.ng/wp-json/api/v2";
const VTU_TOKEN = process.env.VTU_TOKEN;
const FEE_NAIRA = 10; // fixed fee

// Helpers
function makeRequestId(uid, seed) {
  const u = String(uid || "anon").replace(/\W+/g, "").slice(0, 12);
  const ts = Date.now().toString(36);
  const rand = seed || crypto.randomBytes(3).toString("hex");
  return `req_${u}_${ts}_${rand}`; // under 50 chars
}
function parseAmount2dp(input) {
  const raw = String(input ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return null;
  return Math.round(parseFloat(raw) * 100) / 100;
}
// Map provider statuses (based on your samples)
function mapProviderStatus(resp, httpStatus) {
  const code = String(resp?.code || "").toLowerCase();
  const msg = String(resp?.message || "").toLowerCase();
  const s = String(resp?.data?.status || "").toLowerCase();

  if (httpStatus >= 400 || (code && code !== "success")) return "failed";
  if (msg.includes("order completed") || s.includes("completed-api")) return "success";
  if (msg.includes("order processing") || s.includes("processing-api") || s.includes("processing")) return "pending";
  if (msg.includes("order refunded") || s.includes("refunded")) return "refunded";
  if (s.includes("completed")) return "success";
  if (s.includes("pending") || s.includes("processing")) return "pending";
  return "pending";
}
function auth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, code: "rest_forbidden", msg: "Unauthorized" });
  next();
}

/* 0) Verify Customer */
router.post("/verify", auth, async (req, res) => {
  try {
    if (!VTU_TOKEN) return res.status(500).json({ success: false, msg: "VTU token missing" });

    const { customer_id, service_id, variation_id } = req.body || {};
    if (!customer_id || !service_id) {
      return res.status(400).json({ success: false, code: "missing_fields", msg: "missing_fields" });
    }

    const payload = { customer_id, service_id };
    if (variation_id) payload.variation_id = variation_id;

    const verifyRes = await fetch(`${VTU_BASE}/verify-customer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${VTU_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const verifyJson = await verifyRes.json().catch(() => ({}));

    if (!verifyJson || verifyJson.code !== "success") {
      return res.status(400).json({ success: false, msg: verifyJson?.message || "Verification failed" });
    }

    const d = verifyJson.data || {};
    const customer = {
      service_name: d.service_name || "",
      customer_name: d.customer_name || d.customer_username || "",
      customer_id: d.customer_id || "",
      customer_email: d.customer_email_address || "",
      customer_phone: d.customer_phone_number || "",
      status: d.status || "",
      min_amount: d.minimum_amount || d.min_purchase_amount || 0,
      max_amount: d.maximum_amount || d.max_purchase_amount || 0,
      variation_id: variation_id || "",
      address: d.customer_address || "",
      outstanding: d.outstanding || 0,
      balance: d.balance || 0,
    };

    res.json({ success: true, customer, msg: verifyJson.message });
  } catch (err) {
    console.error("Verify customer error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* 1) Fund Betting Account */
router.post("/fund", auth, async (req, res) => {
  try {
    if (!VTU_TOKEN) return res.status(500).json({ success: false, msg: "VTU token missing" });

    const uid = req.session.user.uid;
    let { customer_id, service_id, amount, pin, request_id } = req.body || {};
    if (!customer_id || !service_id || amount == null || !pin) {
      return res.status(400).json({ success: false, code: "missing_fields", msg: "missing_fields" });
    }

    amount = parseAmount2dp(amount);
    if (!(amount > 0)) return res.status(400).json({ success: false, code: "missing_fields", msg: "invalid_amount" });

    const minAmount = 100;
    const maxAmount = 100000;
    if (amount < minAmount) return res.status(400).json({ success: false, code: "below_minimum_amount", msg: "below_minimum_amount" });
    if (amount > maxAmount) return res.status(400).json({ success: false, code: "above_maximum_amount", msg: "above_maximum_amount" });

    if (request_id != null) {
      request_id = String(request_id).trim();
      if (!request_id || request_id.length > 50) {
        return res.status(400).json({ success: false, code: "missing_fields", msg: "request_id too long or empty" });
      }
      const dup = await pool.query("SELECT 1 FROM transactions WHERE request_id=$1 LIMIT 1", [request_id]);
      if (dup.rowCount > 0) return res.status(409).json({ success: false, code: "duplicate_request_id", msg: "duplicate_request_id" });
    }

    // Optional: duplicate order guard in last 3 minutes
    const dupOrder = await pool.query(
      `SELECT 1 FROM transactions
         WHERE uid=$1 AND type='betting'
           AND customer_id=$2 AND service_id=$3 AND amount=$4
           AND created_at >= NOW() - INTERVAL '3 minutes'
           AND status IN ('pending','success')`,
      [uid, customer_id, service_id, amount]
    );
    if (dupOrder.rowCount > 0) {
      return res.status(409).json({ success: false, code: "duplicate_order", msg: "duplicate_order" });
    }

    // Pre-verify customer
    const verifyRes = await fetch(`${VTU_BASE}/verify-customer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${VTU_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ customer_id, service_id }),
    });
    const verifyJson = await verifyRes.json().catch(() => ({}));
    if (!verifyJson || verifyJson.code !== "success") {
      return res.status(400).json({ success: false, msg: "Invalid customer_id" });
    }
    const customerName = verifyJson?.data?.customer_name || verifyJson?.data?.customer_username || "Unknown";

    // Money in kobo
    const feeKobo = Math.round(FEE_NAIRA * 100);
    const amountKobo = Math.round(amount * 100);
    const totalKobo = amountKobo + feeKobo;

    const requestId = request_id || makeRequestId(uid);

    // Reserve funds atomically + insert pending
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const ures = await client.query("SELECT balance, pin FROM users WHERE uid=$1 FOR UPDATE", [uid]);
      if (ures.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ success: false, msg: "User not found" });
      }

      const validPin = await bcrypt.compare(pin, ures.rows[0].pin || "");
      if (!validPin) {
        await client.query("ROLLBACK");
        return res.status(400).json({ success: false, msg: "Invalid PIN" });
      }

      const balanceBefore = Number(ures.rows[0].balance || 0);
      const balanceBeforeKobo = Math.round(balanceBefore * 100);
      if (balanceBeforeKobo < totalKobo) {
        await client.query("ROLLBACK");
        return res.status(402).json({ success: false, code: "insufficient_funds", msg: "insufficient_funds" });
      }

      const balanceAfterKobo = balanceBeforeKobo - totalKobo;

      await client.query(
        `INSERT INTO transactions
           (request_id, uid, type, status, amount, fee, balance_before, balance_after,
            customer_id, service_id, reference, order_id, message, created_at)
         VALUES ($1,$2,'betting','pending',$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())`,
        [
          requestId,
          uid,
          Number((amountKobo / 100).toFixed(2)),
          Number(FEE_NAIRA.toFixed(2)),
          Number((balanceBeforeKobo / 100).toFixed(2)),
          Number((balanceAfterKobo / 100).toFixed(2)),
          customer_id,
          service_id,
          requestId,
          null,
          JSON.stringify({ stage: "placed", customerName }),
        ]
      );

      await client.query("UPDATE users SET balance=$1 WHERE uid=$2", [
        Number((balanceAfterKobo / 100).toFixed(2)),
        uid,
      ]);

      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      client.release();
      console.error("Betting reserve error:", e);
      return res.status(500).json({ success: false, msg: "Server error" });
    } finally {
      client.release();
    }

    // Call provider
    const apiRes = await fetch(`${VTU_BASE}/betting`, {
      method: "POST",
      headers: { Authorization: `Bearer ${VTU_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        request_id: requestId,
        customer_id,
        service_id,
        amount: Number((amountKobo / 100).toFixed(2)),
      }),
    });
    const httpStatus = apiRes.status;
    const apiJson = await apiRes.json().catch(() => ({}));
    const d = apiJson?.data || {};
    const status = mapProviderStatus(apiJson, httpStatus);

    await pool.query(
      `UPDATE transactions
         SET status=$1, reference=$2, order_id=$3, message=$4
       WHERE request_id=$5`,
      [
        status,
        d.request_id || requestId,
        d.order_id || null,
        JSON.stringify({
          provider_message: apiJson?.message || "",
          provider_status: d?.status || "",
          customerName,
        }),
        requestId,
      ]
    );

    // Auto-refund for failed or refunded
    if (status === "failed" || status === "refunded") {
      await pool.query("UPDATE users SET balance = balance + $1 WHERE uid=$2", [
        Number((totalKobo / 100).toFixed(2)),
        uid,
      ]);
      await pool.query(
        `UPDATE transactions
           SET balance_after = balance_before,
               message = CONCAT(COALESCE(message,''), ' | Auto-refund (${status})')
         WHERE request_id=$1`,
        [requestId]
      );
    }

    const ok = status !== "failed";
    return res.status(ok ? 200 : 400).json({
      success: ok,
      code: apiJson?.code || (ok ? "success" : "error"),
      msg:
        apiJson?.message ||
        (status === "success"
          ? "ORDER COMPLETED"
          : status === "pending"
          ? "ORDER PROCESSING"
          : status === "refunded"
          ? "ORDER REFUNDED"
          : "ORDER FAILED"),
      trx: {
        request_id: d.request_id || requestId,
        order_id: d.order_id || null,
        status,
        amount: Number((amountKobo / 100).toFixed(2)),
        fee: Number(FEE_NAIRA.toFixed(2)),
      },
    });
  } catch (err) {
    console.error("Betting /fund error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* 2) Recent 5 */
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

    await pool.query(
      `UPDATE transactions SET status=$1, message=$2
       WHERE ${request_id ? "request_id" : "order_id"}=$3`,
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
