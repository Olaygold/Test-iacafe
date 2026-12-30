
/* routes/data.js */
const express = require("express");
const router = express.Router();
const fetch = require("node-fetch");
const { pool } = require("../db");
const crypto = require("crypto");
const bcrypt = require("bcrypt");




/* Provider Configs */
const VTU_BASE = "https://vtu.ng/wp-json/api/v2";
const VTU_TOKEN = process.env.VTU_TOKEN;

const JOSSY_BASE = "https://jossyfeydataservices.com.ng/api";
const JOSSY_TOKEN = process.env.DATAVTU;

/* ------------------------------
   1. Refresh VTU Data Plans
------------------------------ */
async function refreshVtuPlans() {
  try {
    const res = await fetch(`${VTU_BASE}/variations/data`, {
      headers: { Authorization: `Bearer ${VTU_TOKEN}` },
    });
    const json = await res.json();
    const plans = json.content || json.data || [];

    if (!plans.length) {
      console.warn("No VTU plans received");
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const plan of plans) {
        await client.query(
          `INSERT INTO data_plans(service_id, variation_id, name, price, availability, updated_at)
           VALUES($1,$2,$3,$4,$5,NOW())
           ON CONFLICT(service_id, variation_id) DO UPDATE
           SET name=EXCLUDED.name,
               price=EXCLUDED.price,
               availability=EXCLUDED.availability,
               updated_at=NOW()`,
          [
            plan.service_name || plan.service_id,
            plan.variation_id,
            plan.data_plan || plan.product_name,
            parseFloat(plan.amount_charged || plan.amount || plan.price),
            true,
          ]
        );
      }
      await client.query("COMMIT");
      console.log("✅ VTU Data plans refreshed");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("❌ VTU refresh failed:", err.message);
  }
}

/* Auto refresh every 12h */
setInterval(refreshVtuPlans, 12 * 60 * 60 * 1000);
refreshVtuPlans();

/* ------------------------------
   2. Get Cached Plans (Unified)
------------------------------ */
router.get("/plans", async (req, res) => {
  try {
    const provider = req.query.provider || "vtu"; // ?provider=jossy or vtu

    let rows;
    if (provider === "jossy") {
      const r = await pool.query(
        "SELECT id, network, plan_name AS name, plan_type, service_id, price, validity FROM jossefey_data_plan ORDER BY network, price ASC"
      );
      rows = r.rows;
    } else {
      const r = await pool.query(
        "SELECT id, service_id, variation_id, name, price, availability FROM data_plans ORDER BY service_id, price ASC"
      );
      rows = r.rows;
    }

    res.json({ success: true, provider, plans: rows });
  } catch (err) {
    console.error("Plans API error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* ------------------------------
   3. Purchase (Unified)
------------------------------ */
router.post("/purchase", async (req, res) => {
  try {
    if (!req.session.user)
      return res.status(401).json({ success: false, msg: "Unauthorized" });

    const uid = req.session.user.uid;
    const { phone, service_id, variation_id, pin, provider } = req.body;

    // 1️⃣ PIN check
    const userRes = await pool.query("SELECT balance, pin FROM users WHERE uid=$1", [uid]);
    if (!userRes.rows[0])
      return res.status(404).json({ success: false, msg: "User not found" });

    const validPin = await bcrypt.compare(pin, userRes.rows[0].pin || "");
    if (!validPin)
      return res.status(400).json({ success: false, msg: "Invalid PIN" });

    let balanceBefore = parseFloat(userRes.rows[0].balance);
    let balanceAfter = balanceBefore;
    let plan, requestId, trx = {}, status, amountToDeduct, discount = 0;

    /* ---------- VTU Provider ---------- */
    if (provider === "vtu") {
      const planRes = await pool.query(
        "SELECT * FROM data_plans WHERE service_id=$1 AND variation_id=$2",
        [service_id, variation_id]
      );
      if (!planRes.rows[0])
        return res.status(400).json({ success: false, msg: "Invalid VTU plan" });

      plan = planRes.rows[0];
      requestId = `vtu_${uid}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

      const apiRes = await fetch(`${VTU_BASE}/data`, {
        method: "POST",
        headers: { Authorization: `Bearer ${VTU_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: requestId, phone, service_id, variation_id }),
      });
      const apiJson = await apiRes.json();
      trx = apiJson.data || {};

      let statusMap = {
        "completed-api": "success",
        "processing-api": "processing",
        "failed": "failed",
        "refunded": "refunded",
      };
      status = statusMap[trx.status] || "pending";

      amountToDeduct = parseFloat(trx.amount_charged || plan.price);
      discount = parseFloat(trx.discount || 0);

      if (["success", "processing"].includes(status)) {
        if (balanceBefore < amountToDeduct)
          return res.status(402).json({ success: false, msg: "Insufficient balance" });
        balanceAfter = balanceBefore - amountToDeduct;
        await pool.query("UPDATE users SET balance=$1 WHERE uid=$2", [balanceAfter, uid]);
      } else if (status === "refunded") {
        balanceAfter = balanceBefore + amountToDeduct;
        await pool.query("UPDATE users SET balance=$1 WHERE uid=$2", [balanceAfter, uid]);
      }

      await pool.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, amount_charged, discount,
          balance_before, balance_after, phone, product, service_id, reference,
          order_id, message, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())`,
        [
          requestId, uid, "data", status, plan.price, amountToDeduct, discount,
          balanceBefore, balanceAfter, phone, plan.name, service_id,
          trx.request_id || requestId, trx.order_id || null, trx.message || apiJson.message,
        ]
      );

      return res.json({ success: true, msg: apiJson.message, trx: { ...trx, status } });
    }

    /* ---------- Jossyfey Provider ---------- */
    else if (provider === "jossy") {
      const planRes = await pool.query("SELECT * FROM jossefey_data_plan WHERE service_id=$1", [service_id]);
      if (!planRes.rows[0])
        return res.status(400).json({ success: false, msg: "Invalid Jossyfey plan" });

      plan = planRes.rows[0];
      requestId = `jf_${uid}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

      const apiRes = await fetch(`${JOSSY_BASE}/data`, {
        method: "POST",
        headers: { Authorization: `Token ${JOSSY_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ serviceID: service_id, mobileNumber: phone }),
      });
      const apiJson = await apiRes.json();
      trx = apiJson.data || {};

      status = apiJson.status === "success" ? "success" : "failed";
      amountToDeduct = parseFloat(trx.amount || plan.price);

      if (status === "success") {
        if (balanceBefore < amountToDeduct)
          return res.status(402).json({ success: false, msg: "Insufficient balance" });
        balanceAfter = balanceBefore - amountToDeduct;
        await pool.query("UPDATE users SET balance=$1 WHERE uid=$2", [balanceAfter, uid]);
      }

      await pool.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, amount_charged, discount,
          balance_before, balance_after, phone, product, service_id, reference,
          order_id, message, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())`,
        [
          requestId, uid, "data", status, plan.price, amountToDeduct, 0,
          balanceBefore, balanceAfter, phone, plan.plan_name, service_id,
          trx.reference || requestId, null, apiJson.message,
        ]
      );

      return res.json({ success: true, msg: apiJson.message, trx: { ...trx, status } });
    }

    else {
      return res.status(400).json({ success: false, msg: "Unknown provider" });
    }
  } catch (err) {
    console.error("Purchase API error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

module.exports = router;
