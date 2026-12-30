/* ═══════════════════════════════════════════════════════════════
   IA-Café · Exam PINs API
   File: routes/exampins.js
   Version: 4.0.0 — Auto-sync + service_type filtering + order grouping
   ═══════════════════════════════════════════════════════════════ */

const express = require("express");
const router  = express.Router();
const fetch   = require("node-fetch");   // remove this line if on Node 18+
const { pool } = require("../db");
const bcrypt  = require("bcrypt");
const crypto  = require("crypto");

/* ─── Configuration ──────────────────────────────────────────── */
const EXAMPIN_BASE    = "https://sandbox.naijaresultpins.com/api/v1";
const EXAMPIN_TOKEN   = process.env.EXAMPIN_TOKENg || "vSK1p89muIyTOZFFVxNGhw3l1KHJpNFR5dYNpfWvEVHLI1dDtCPRY0txw1c0U4AlAgx_mxy6uIqqB1ds7rVpTkSH2mbfYccYnuA__1790898244";
const MARKUP_PERCENT  = 9;                       // your profit margin %
const PRODUCTS_TABLE  = "exampin_products";
const SERVICE_TYPE    = "exampin";               // tag for epin_vouchers
const SYNC_INTERVAL_MS = 10 * 60 * 1000;         // auto-sync every 10 min

let lastSyncTimestamp = 0;
let isSyncing         = false;

if (!EXAMPIN_TOKEN) {
  console.warn("⚠️  EXAMPIN_TOKEN is NOT set in .env — exam-pin service disabled!");
}

/* ─── Helpers ────────────────────────────────────────────────── */
const toMoney = (n) => {
  const x = parseFloat(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
};

const clampId = (s) => (s && s.length > 48 ? s.slice(0, 48) : s);

const applyMarkup = (providerPrice) => {
  const p = toMoney(providerPrice);
  return toMoney(p + p * (MARKUP_PERCENT / 100));
};

function getEpinKeyBuf() {
  const hex = process.env.EPINS_KEY || "";
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return Buffer.from(hex, "hex");
}

function encryptPin(plainText) {
  const keyBuf = getEpinKeyBuf();
  if (!keyBuf) {
    return { enc: Buffer.from(String(plainText), "utf8"), iv: null, tag: null };
  }
  const iv     = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, iv);
  const enc    = Buffer.concat([
    cipher.update(String(plainText), "utf8"),
    cipher.final(),
  ]);
  return { enc, iv, tag: cipher.getAuthTag() };
}

function decryptPin(pinCipher, pinIv, pinTag) {
  const keyBuf = getEpinKeyBuf();
  if (!keyBuf || !pinCipher || !pinIv || !pinTag) {
    if (pinCipher && !pinIv && !pinTag) {
      return Buffer.isBuffer(pinCipher)
        ? pinCipher.toString("utf8")
        : String(pinCipher);
    }
    return null;
  }
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", keyBuf, pinIv);
    decipher.setAuthTag(pinTag);
    return Buffer.concat([
      decipher.update(pinCipher),
      decipher.final(),
    ]).toString("utf8");
  } catch (err) {
    console.error("❌ decryptPin:", err.message);
    return null;
  }
}

/* ─── Auto-Sync Engine ───────────────────────────────────────── */
async function performAutoSync() {
  if (!EXAMPIN_TOKEN) return { success: false, error: "Token not set" };

  if (isSyncing) {
    console.log("⏳ [Auto-Sync] Already running — skipping cycle");
    return { success: false, error: "Sync already in progress" };
  }
  isSyncing = true;

  console.log("🔄 [Auto-Sync] Fetching latest prices from NaijaResultPins...");
  const controller = new AbortController();
  const timeoutId  = setTimeout(() => controller.abort(), 15000);

  try {
    const resp = await fetch(EXAMPIN_BASE, {
      method : "GET",
      headers: {
        Authorization : `Bearer ${EXAMPIN_TOKEN}`,
        "Content-Type": "application/json",
        Accept        : "application/json",
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!resp.ok) throw new Error(`Provider returned HTTP ${resp.status}`);

    const text = await resp.text();
    let provJson = [];
    try { provJson = JSON.parse(text || "[]"); } catch { provJson = []; }

    if (!Array.isArray(provJson) || provJson.length === 0) {
      throw new Error("Provider returned empty or invalid data");
    }

    let syncedCount = 0;
    for (const p of provJson) {
      const card_type_id  = String(p.card_type_id || "").trim();
      const card_name     = String(p.card_name || "").trim();
      const providerPrice = toMoney(p.unit_amount || 0);
      const availability  = String(p.availability || "In Stock").trim();

      if (!card_type_id || !card_name || !(providerPrice > 0)) continue;

      const userPrice = applyMarkup(providerPrice);

      await pool.query(
        `INSERT INTO ${PRODUCTS_TABLE}
           (card_type_id, card_name, provider_amount,
            user_price, availability, last_synced_at)
         VALUES ($1,$2,$3,$4,$5,NOW())
         ON CONFLICT (card_type_id)
         DO UPDATE SET
           card_name       = EXCLUDED.card_name,
           provider_amount = EXCLUDED.provider_amount,
           user_price      = EXCLUDED.user_price,
           availability    = EXCLUDED.availability,
           last_synced_at  = NOW()`,
        [card_type_id, card_name, providerPrice, userPrice, availability]
      );
      syncedCount++;
    }

    lastSyncTimestamp = Date.now();
    console.log(`✅ [Auto-Sync] ${syncedCount} products updated (+${MARKUP_PERCENT}%)`);
    return { success: true, count: syncedCount };
  } catch (err) {
    clearTimeout(timeoutId);
    console.error("❌ [Auto-Sync] Failed:", err.message);
    return { success: false, error: err.message };
  } finally {
    isSyncing = false;
  }
}

/* Boot scheduler */
setTimeout(() => {
  performAutoSync().catch((e) => console.error("Initial sync:", e.message));
}, 5000);

setInterval(() => {
  performAutoSync().catch((e) => console.error("Periodic sync:", e.message));
}, SYNC_INTERVAL_MS);

/* ─── Refund Helper ──────────────────────────────────────────── */
async function refundUser(uid, totalUser, txId, message) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");

    const u = await c.query(
      "SELECT balance FROM users WHERE uid=$1 FOR UPDATE",
      [uid]
    );
    const curBal = toMoney(u.rows[0]?.balance || 0);
    const newBal = toMoney(curBal + totalUser);

    await c.query("UPDATE users SET balance=$1 WHERE uid=$2", [newBal, uid]);
    await c.query(
      `UPDATE transactions
          SET status='refunded', amount_charged=0, message=$1
        WHERE id=$2`,
      [message, txId]
    );

    await c.query("COMMIT");
    console.log(`✅ Refunded ₦${totalUser} to uid=${uid}`);
  } catch (err) {
    try { await c.query("ROLLBACK"); } catch {}
    console.error("❌ Refund failed:", err.message);
  } finally {
    c.release();
  }
}

/* ═════════════════════════════════════════════════════════════
   GET /exampins/sync-products   (Admin manual trigger)
   ═════════════════════════════════════════════════════════════ */
router.get("/sync-products", async (req, res) => {
  try {
    if (!req.session?.user)
      return res.status(401).json({ success: false, msg: "Unauthorized" });
    if (req.session.user.role !== "admin")
      return res.status(403).json({ success: false, msg: "Forbidden" });

    const result = await performAutoSync();
    if (result.success) {
      return res.json({
        success: true,
        msg: `${result.count} products synced with ${MARKUP_PERCENT}% markup.`,
      });
    }
    return res.status(502).json({ success: false, msg: result.error });
  } catch (e) {
    console.error("sync-products error:", e);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* ═════════════════════════════════════════════════════════════
   GET /exampins/products
   ═════════════════════════════════════════════════════════════ */
router.get("/products", async (req, res) => {
  try {
    if (!req.session?.user)
      return res.status(401).json({ success: false, msg: "Unauthorized" });

    if (!isSyncing && Date.now() - lastSyncTimestamp > SYNC_INTERVAL_MS) {
      performAutoSync().catch(() => {});
    }

    const { rows } = await pool.query(
      `SELECT card_type_id, card_name, user_price AS price, availability
         FROM ${PRODUCTS_TABLE}
        WHERE availability ILIKE 'in stock'
        ORDER BY card_type_id ASC`
    );

    const products = rows.map((r) => ({
      card_type_id : r.card_type_id,
      card_name    : r.card_name,
      price        : toMoney(r.price),
      availability : r.availability,
      in_stock     : /in stock/i.test(r.availability),
    }));

    return res.json({ success: true, count: products.length, products });
  } catch (e) {
    console.error("exampins/products error:", e);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* ═════════════════════════════════════════════════════════════
   GET /exampins/my-pins
   ✅ FIX: Only exam pins · Grouped by order · Shows quantity
   ═════════════════════════════════════════════════════════════ */
router.get("/my-pins", async (req, res) => {
  try {
    if (!req.session?.user)
      return res.status(401).json({ success: false, msg: "Unauthorized" });

    const uid    = req.session.user.uid;
    const limit  = Math.min(parseInt(req.query.limit, 10) || 20, 50);
    const offset = parseInt(req.query.offset, 10) || 0;

    /* Step 1 — get the most recent N *orders* (not pins) */
    const orderRes = await pool.query(
      `SELECT request_id, MAX(created_at) AS created_at
         FROM epin_vouchers
        WHERE uid = $1
          AND service_type = $2
        GROUP BY request_id
        ORDER BY MAX(created_at) DESC
        LIMIT $3 OFFSET $4`,
      [uid, SERVICE_TYPE, limit, offset]
    );

    if (!orderRes.rows.length) {
      return res.json({
        success: true, count: 0, orders: 0, cards: [], grouped: [],
      });
    }

    const requestIds = orderRes.rows.map((r) => r.request_id);

    /* Step 2 — pull every pin belonging to those orders */
    const pinRes = await pool.query(
      `SELECT id, request_id, service_name, serial, instruction,
              pin_cipher, pin_iv, pin_tag, created_at
         FROM epin_vouchers
        WHERE uid = $1
          AND service_type = $2
          AND request_id = ANY($3::text[])
        ORDER BY created_at DESC, id ASC`,
      [uid, SERVICE_TYPE, requestIds]
    );

    /* Step 3 — group pins under their order */
    const map = new Map();
    for (const rid of requestIds) map.set(rid, null);

    for (const r of pinRes.rows) {
      if (!map.get(r.request_id)) {
        map.set(r.request_id, {
          request_id : r.request_id,
          card_name  : r.service_name,
          created_at : r.created_at,
          quantity   : 0,
          pins       : [],
        });
      }
      const g = map.get(r.request_id);
      g.pins.push({
        id          : r.id,
        serial_no   : r.serial,
        pin         : decryptPin(r.pin_cipher, r.pin_iv, r.pin_tag) || "••••••••••••",
        instruction : r.instruction,
      });
      g.quantity = g.pins.length;
    }

    const grouped = requestIds.map((rid) => map.get(rid)).filter(Boolean);

    /* Step 4 — flat list (backward compatible) */
    const cards = [];
    for (const g of grouped) {
      g.pins.forEach((p, i) => {
        cards.push({
          id          : p.id,
          request_id  : g.request_id,
          card_name   : g.card_name,
          serial_no   : p.serial_no,
          pin         : p.pin,
          instruction : p.instruction,
          created_at  : g.created_at,
          order_index : i + 1,
          order_total : g.quantity,
        });
      });
    }

    return res.json({
      success : true,
      count   : cards.length,
      orders  : grouped.length,
      grouped,
      cards,
    });
  } catch (err) {
    console.error("exampins/my-pins error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* ═════════════════════════════════════════════════════════════
   GET /exampins/view/:requestId
   ═════════════════════════════════════════════════════════════ */
router.get("/view/:requestId", async (req, res) => {
  try {
    if (!req.session?.user)
      return res.status(401).json({ success: false, msg: "Unauthorized" });

    const uid = req.session.user.uid;
    const { requestId } = req.params;

    const txRes = await pool.query(
      `SELECT id, request_id, product, amount, status,
              reference, transaction_ref, units, created_at
         FROM transactions
        WHERE uid = $1
          AND type = 'exampin'
          AND (request_id = $2 OR reference = $2 OR transaction_ref = $2)
        LIMIT 1`,
      [uid, requestId]
    );

    if (!txRes.rows[0])
      return res.status(404).json({ success: false, msg: "Purchase not found" });

    const tx = txRes.rows[0];

    const cardRes = await pool.query(
      `SELECT id, service_name, serial, instruction,
              pin_cipher, pin_iv, pin_tag, created_at
         FROM epin_vouchers
        WHERE request_id = $1
          AND uid = $2
          AND service_type = $3
        ORDER BY id ASC`,
      [tx.request_id, uid, SERVICE_TYPE]
    );

    const cards = cardRes.rows.map((c, i) => ({
      id          : c.id,
      card_name   : c.service_name,
      serial_no   : c.serial,
      pin         : decryptPin(c.pin_cipher, c.pin_iv, c.pin_tag) || "Decryption failed",
      instruction : c.instruction,
      order_index : i + 1,
      order_total : cardRes.rows.length,
    }));

    return res.json({
      success: true,
      transaction: {
        request_id : tx.request_id,
        product    : tx.product,
        amount     : tx.amount,
        status     : tx.status,
        quantity   : tx.units || cards.length,
        reference  : tx.reference || tx.transaction_ref,
        created_at : tx.created_at,
      },
      cards,
    });
  } catch (err) {
    console.error("exampins/view error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* ═════════════════════════════════════════════════════════════
   POST /exampins/purchase
   ═════════════════════════════════════════════════════════════ */
router.post("/purchase", async (req, res) => {
  const client = await pool.connect();
  let released = false;
  const safeRelease = () => { if (!released) { released = true; client.release(); } };

  try {
    if (!req.session?.user) {
      safeRelease();
      return res.status(401).json({ success: false, msg: "Unauthorized" });
    }

    const uid = req.session.user.uid;
    let { card_type_id, quantity, pin } = req.body || {};
    card_type_id = String(card_type_id || "").trim();
    const qty = Number(quantity);

    /* ── Validation ── */
    if (!card_type_id || !qty || !Number.isFinite(qty)) {
      safeRelease();
      return res.status(400).json({ success: false, msg: "card_type_id and quantity are required" });
    }
    if (qty < 1 || qty > 100) {
      safeRelease();
      return res.status(400).json({ success: false, msg: "Quantity must be between 1 and 100" });
    }
    if (!pin) {
      safeRelease();
      return res.status(400).json({ success: false, msg: "Transaction PIN is required" });
    }
    if (!EXAMPIN_TOKEN) {
      safeRelease();
      return res.status(500).json({ success: false, msg: "Exam-pin provider not configured" });
    }

    const requestId = clampId(
      `exampin_${uid}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`
    );

    /* ── 1. Lock user · verify PIN · read balance ── */
    await client.query("BEGIN");

    const uRes = await client.query(
      "SELECT balance, pin, is_locked FROM users WHERE uid=$1 FOR UPDATE",
      [uid]
    );
    const user = uRes.rows[0];

    if (!user) {
      await client.query("ROLLBACK");
      safeRelease();
      return res.status(404).json({ success: false, msg: "User not found" });
    }
    if (user.is_locked) {
      await client.query("ROLLBACK");
      safeRelease();
      return res.status(423).json({ success: false, msg: "Account is locked" });
    }

    const validPin = await bcrypt.compare(String(pin), user.pin || "");
    if (!validPin) {
      await client.query("ROLLBACK");
      safeRelease();
      return res.status(400).json({ success: false, msg: "Invalid PIN" });
    }

    const balanceBefore = toMoney(user.balance);

    /* ── 2. Pricing from local synced table ── */
    const priceRes = await client.query(
      `SELECT card_name, provider_amount, user_price, availability
         FROM ${PRODUCTS_TABLE}
        WHERE card_type_id = $1`,
      [card_type_id]
    );
    const card = priceRes.rows[0];

    if (!card) {
      await client.query("ROLLBACK");
      safeRelease();
      return res.status(400).json({ success: false, msg: "Invalid card type" });
    }
    if (/out of stock/i.test(card.availability || "")) {
      await client.query("ROLLBACK");
      safeRelease();
      return res.status(400).json({
        success: false,
        msg: `${card.card_name} is currently out of stock`,
      });
    }

    const providerUnit = toMoney(card.provider_amount);
    const userUnit     = toMoney(card.user_price);

    if (!(providerUnit > 0) || !(userUnit > 0)) {
      await client.query("ROLLBACK");
      safeRelease();
      return res.status(400).json({ success: false, msg: "Pricing error. Contact support." });
    }

    const totalProvider = toMoney(providerUnit * qty);
    const totalUser     = toMoney(userUnit * qty);

    if (balanceBefore < totalUser) {
      await client.query("ROLLBACK");
      safeRelease();
      return res.status(402).json({
        success: false,
        msg: `Insufficient balance. Need ₦${totalUser}, have ₦${balanceBefore}`,
      });
    }

    const balanceAfter = toMoney(balanceBefore - totalUser);

    /* ── 3. Debit wallet + create pending transaction ── */
    await client.query("UPDATE users SET balance=$1 WHERE uid=$2", [balanceAfter, uid]);

    const txInsert = await client.query(
      `INSERT INTO transactions
        (request_id, uid, provider, type, status,
         amount, amount_charged, discount,
         balance_before, balance_after,
         product, service_id, reference,
         message, units, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())
       RETURNING id`,
      [
        requestId, uid, "naijaresultpins", "exampin", "processing",
        totalUser, totalUser, 0,
        balanceBefore, balanceAfter,
        card.card_name, card_type_id, requestId,
        "Purchase initiated", qty,
      ]
    );

    const txId = txInsert.rows[0].id;
    await client.query("COMMIT");
    safeRelease();   // main client no longer needed

    /* ── 4. Call provider ── */
    let provJson;
    try {
      const controller = new AbortController();
      const timeoutId  = setTimeout(() => controller.abort(), 25000);

      const resp = await fetch(`${EXAMPIN_BASE}/exam-card/buy`, {
        method : "POST",
        headers: {
          Authorization : `Bearer ${EXAMPIN_TOKEN}`,
          "Content-Type": "application/json",
          Accept        : "application/json",
        },
        body  : JSON.stringify({ card_type_id, quantity: String(qty) }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const text = await resp.text();
      try { provJson = JSON.parse(text || "{}"); } catch { provJson = {}; }

      if (!resp.ok || provJson.status === false) {
        const errCode = provJson?.code || null;
        const errMsg  = provJson?.message || "Provider error";

        const friendly = {
          "011": `${card.card_name} is out of stock at provider`,
          "012": "Maximum 100 cards per purchase exceeded",
          "013": "Provider wallet issue — please contact support",
          "401": "Provider authentication failed",
        }[errCode] || errMsg;

        await refundUser(uid, totalUser, txId, errMsg);
        return res.status(422).json({ success: false, msg: friendly, code: errCode });
      }
    } catch (err) {
      const errMsg = err.name === "AbortError"
        ? "Request to provider timed out"
        : "Unable to reach exam-pin provider";
      console.error("Provider fetch error:", err.message);
      await refundUser(uid, totalUser, txId, errMsg);
      return res.status(502).json({ success: false, msg: errMsg });
    }

    /* ── 5. Store pins ── */
    const cards           = Array.isArray(provJson.cards) ? provJson.cards : [];
    const providerRef     = provJson.reference || null;
    const providerMsg     = provJson.message || "Exam cards generated";
    const providerCharged = toMoney(provJson.amount || 0);

    if (providerCharged > 0 && providerCharged !== totalProvider) {
      console.warn("⚠️ Provider amount mismatch:", {
        expected: totalProvider, got: providerCharged, requestId, uid,
      });
    }

    let storedCount = 0;
    const c3 = await pool.connect();
    try {
      await c3.query("BEGIN");

      for (const c of cards) {
        const pinPlain = c.pin || null;
        const serial   = c.serial_no || null;
        if (!pinPlain || !serial) {
          console.warn("⚠️ Skipping card with missing pin/serial:", c);
          continue;
        }

        const dup = await c3.query(
          `SELECT 1 FROM epin_vouchers
            WHERE request_id=$1 AND serial=$2 LIMIT 1`,
          [requestId, serial]
        );
        if (dup.rows[0]) continue;

        const { enc, iv, tag } = encryptPin(pinPlain);

        /* ✅ service_type tags this as an EXAM pin */
        await c3.query(
          `INSERT INTO epin_vouchers
             (request_id, uid, service_name, service_type,
              value, serial, instruction,
              pin_cipher, pin_iv, pin_tag, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())`,
          [
            requestId, uid, card.card_name, SERVICE_TYPE,
            providerUnit, serial, null,
            enc, iv, tag,
          ]
        );
        storedCount++;
      }

      await c3.query("COMMIT");
    } catch (er3) {
      try { await c3.query("ROLLBACK"); } catch {}
      console.error("❌ Pin storage failed:", er3.message);
    } finally {
      c3.release();
    }

    /* ── 5b. Mark transaction SUCCESS (own query — always runs) ── */
    try {
      await pool.query(
        `UPDATE transactions
            SET status    = 'success',
                reference = $1,
                message   = $2,
                units     = $3
          WHERE id = $4`,
        [
          providerRef || requestId,
          providerMsg,
          storedCount > 0 ? storedCount : qty,
          txId,
        ]
      );
      console.log(`✅ Purchase OK | uid=${uid} | qty=${storedCount} | ref=${providerRef}`);
    } catch (eStatus) {
      console.error("❌ Could not mark transaction success:", eStatus.message);
    }

    /* ── 5c. Referral hook ── */
    if (req.app?.locals?.recordReferralTransaction) {
      req.app.locals
        .recordReferralTransaction(uid, totalUser)
        .catch((e) => console.error("Referral hook:", e.message));
    }

    /* ── 6. Respond ── */
    return res.json({
      success          : true,
      msg              : providerMsg,
      request_id       : requestId,
      reference        : providerRef || requestId,
      card_type_id,
      card_name        : card.card_name,
      quantity         : qty,
      stored           : storedCount,
      unit_price       : userUnit,
      total_charged    : totalUser,
      balance_before   : balanceBefore,
      balance_after    : balanceAfter,
      status           : "success",
      transaction_date : provJson.transaction_date || new Date().toISOString(),
      cards: cards.map((c, i) => ({
        pin         : c.pin,
        serial_no   : c.serial_no,
        order_index : i + 1,
        order_total : cards.length,
      })),
    });
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch {}
    console.error("exampins/purchase error:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  } finally {
    safeRelease();
  }
});

module.exports = router;
