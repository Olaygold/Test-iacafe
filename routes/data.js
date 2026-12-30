
/* routes/data.js */
const express = require("express");
const router = express.Router();
const fetch = require("node-fetch");
const { pool } = require("../db");
const crypto = require("crypto");
const bcrypt = require("bcrypt");


const VTU_BASE = "https://vtu.ng/wp-json/api/v2";
const TOKEN = process.env.VTU_TOKEN;


/* ------------------------------
   1. Refresh data plans manually
------------------------------ */
router.get("/refresh-plans", async (req, res) => {
  try {
    await refreshDataPlans();
    res.json({ success: true, msg: "Plans cleared & refreshed manually" });
  } catch (err) {
    console.error("Manual refresh error:", err);
    res.status(500).json({ success: false, msg: "Failed to refresh" });
  }
});

/* ------------------------------
   Refresh Data Plans Function
------------------------------ */

async function refreshDataPlans() {
  try {
    // Ensure column exists
    await pool.query(`
      ALTER TABLE data_plans
      ADD COLUMN IF NOT EXISTS reseller_price NUMERIC(12,2) DEFAULT 0
    `);

    const res = await fetch(`${VTU_BASE}/variations/data`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    const json = await res.json();

    const plans = json.content || json.data || [];
    if (!plans.length) {
      console.warn("No data plans received from VTU API");
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM data_plans");

      for (const plan of plans) {
        await client.query(
          `INSERT INTO data_plans(service_id, variation_id, name, price, reseller_price, availability, updated_at)
           VALUES($1,$2,$3,$4,$5,$6,NOW())`,
          [
            plan.service_name || plan.service_id,
            plan.variation_id,
            plan.data_plan || plan.product_name,
            parseFloat(plan.amount_charged || plan.amount || plan.price),
            parseFloat(plan.reseller_price || plan.amount || plan.price),
            true
          ]
        );
      }

      await client.query("COMMIT");
      console.log("✅ Data plans cleared & refreshed");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("❌ Failed refreshing data plans:", err.message);
  }
}

/* ------------------------------
   2. Get cached data plans
------------------------------ */

router.get("/plans", async (req, res) => {
  try {
    const { service_id } = req.query;

    let query = `
      SELECT id, service_id, variation_id, name, price, availability
      FROM data_plans
    `;
    let params = [];

    if (service_id) {
      query += " WHERE LOWER(service_id) LIKE $1 ORDER BY price ASC";
      params.push(`%${service_id.toLowerCase()}%`); 
      // 👉 matches "mtn", "MTN", "MTN DATA", etc.
    } else {
      query += " ORDER BY service_id, price ASC";
    }

    const { rows } = await pool.query(query, params);

    res.json({ success: true, plans: rows });
  } catch (err) {
    console.error("Plans API error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});
  
/* ------------------------------
   3. Purchase data plan
------------------------------ */

router.post("/purchase", async (req, res) => {
  try {
    if (!req.session.user)
      return res.status(401).json({ success: false, msg: "Unauthorized" });

    const uid = req.session.user.uid;
    const { phone, service_id, variation_id, pin } = req.body;

    // 1️⃣ PIN check
    const userRes = await pool.query("SELECT balance, pin FROM users WHERE uid=$1", [uid]);
    if (!userRes.rows[0]) return res.status(404).json({ success: false, msg: "User not found" });

    const validPin = await bcrypt.compare(pin, userRes.rows[0].pin || "");
    if (!validPin) return res.status(400).json({ success: false, msg: "Invalid PIN" });

    // 2️⃣ Get plan
    const planRes = await pool.query(
      "SELECT * FROM data_plans WHERE service_id=$1 AND variation_id=$2",
      [service_id, variation_id]
    );
    if (!planRes.rows[0]) return res.status(400).json({ success: false, msg: "Invalid data plan" });

    const plan = planRes.rows[0];
    let balanceBefore = parseFloat(userRes.rows[0].balance);
    
// 🔍 Check if user has enough balance BEFORE calling provider
    if (balanceBefore < parseFloat(plan.price)) {
      return res.status(402).json({ success: false, msg: "Insufficient balance" });
    }
    // 3️⃣ Generate request ID
    const requestId = `req_${uid}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

    // 4️⃣ Call VTU API
    const apiRes = await fetch(`${VTU_BASE}/data`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ request_id: requestId, phone, service_id, variation_id }),
    });
    const apiJson = await apiRes.json();
    const trx = apiJson.data || {};

    // 5️⃣ Map API status to standard status
    let statusMap = {
      "completed-api": "success",
      "processing-api": "processing",
      "failed": "failed",
      "refunded": "refunded",
    };
    let status = statusMap[trx.status] || "pending";

    // 6️⃣ Determine amount to deduct
    let amountToDeduct = parseFloat(trx.amount || plan.price);
    let discount = parseFloat(trx.discount || 0);

    // 7️⃣ Update balance according to status
    let balanceAfter = balanceBefore;

    if (["success", "processing"].includes(status)) {
      if (balanceBefore < amountToDeduct)
        return res.status(402).json({ success: false, msg: "Insufficient balance" });

      balanceAfter = balanceBefore - amountToDeduct;
      await pool.query("UPDATE users SET balance=$1 WHERE uid=$2", [balanceAfter, uid]);
    } else if (status === "refunded") {
      // Refund user if needed
      balanceAfter = balanceBefore + amountToDeduct;
      await pool.query("UPDATE users SET balance=$1 WHERE uid=$2", [balanceAfter, uid]);
    }

    // 8️⃣ Log transaction
    await pool.query(
      `INSERT INTO transactions
       (request_id, uid, type, status, amount, amount_charged, discount,
        balance_before, balance_after, phone, product, service_id, reference,
        order_id, message, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())`,
      [
        requestId,
        uid,
        "data",
        status,
        plan.price,
        amountToDeduct,
        discount,
        balanceBefore,
        balanceAfter,
        phone,
        plan.name,
        service_id,
        trx.request_id || requestId,
        trx.order_id || null,
        trx.message || apiJson.message,
      ]
    );

    res.json({ success: true, msg: apiJson.message, trx: { ...trx, status } });

  } catch (err) {
    console.error("Purchase API error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

module.exports = router;
