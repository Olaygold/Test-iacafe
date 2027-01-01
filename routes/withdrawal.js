
// routes/withdrawal.js
"use strict";

const express = require("express");
const router = express.Router();
const fetch = require("node-fetch");
const { pool } = require("../db");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const rateLimit = require("express-rate-limit");

// centralized email service
const { sendEmail } = require("../email/email");

/* =============== Config =============== */
const APP_NAME = process.env.APP_NAME || "IA Café";
const FROM_EMAIL = process.env.EMAIL_FROM || `${APP_NAME} <support@iacafe.com.ng>`;
const PLUZZPAY_API_KEY = process.env.PLUZZPAY;
const TOKEN_PEPPER = process.env.TOKEN_PEPPER || "change_me";

// 2-minute cooldown between any withdrawal attempts
const WITHDRAW_COOLDOWN_MS = 2 * 60 * 1000;

/* =============== Helpers =============== */
const calcFee = (amount) => (amount > 1000 ? +(amount * 0.05).toFixed(2) : 55);
const isDigits = (s, len) =>
  typeof s === "string" && /^\d+$/.test(s) && (!len || s.length === len);
const nowPlusMin = (m) => new Date(Date.now() + m * 60 * 1000);
const toNaira = (n) => `₦${Number(n).toLocaleString()}`;
const gen6 = () => `${Math.floor(100000 + Math.random() * 900000)}`;
const hashToken = (token) =>
  crypto.createHash("sha256").update(`${TOKEN_PEPPER}:${token}`, "utf8").digest("hex");

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, msg: "Too many requests. Please wait." },
});

const requestLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 6,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, msg: "Too many withdrawal attempts. Please slow down." },
});

function auth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ success: false, msg: "Unauthorized" });
  next();
}

/* =============== Provider outcome normalization =============== */
// We’ll read multiple hints:
// - top-level boolean: data.status
// - nested string: data.data.status (docs show "success"; others like "processing/pending" can appear in real world)
// - message: data.message (treat "proc..." as processing; "suc..." as success; avoid "unsuccessful")
function isPendingMessage(msg) {
  if (!msg) return false;
  const m = String(msg).toLowerCase();
  return /(pend|process|proc\b|queued|in[- ]?progress|await|initiat|verif|confirm|accept)/.test(m);
}
function isSuccessMessage(msg) {
  if (!msg) return false;
  const m = String(msg).toLowerCase();
  // negatives first (to avoid "unsuccessful" matching)
  if (/(unsuccess|not\s+success|n't\s+success|fail|declin|error|reject|invalid)/.test(m)) return false;
  return /(success|succe|succ\b|suc\b|completed|paid|sent|done|ok\b)/.test(m);
}
function normalizePluzzOutcome(data) {
  const topBool = !!data?.status; // boolean
  const msg = String(data?.message || "").trim();
  const nested = String(data?.data?.status || "").trim().toLowerCase();
  const providerRef = data?.data?.reference || data?.reference || null;

  const nestedSuccess = /(success|completed)/.test(nested);
  const nestedPending = /(pending|processing|queued|initiated|in[- ]?progress)/.test(nested);
  const msgSuccess = isSuccessMessage(msg);
  const msgPending = isPendingMessage(msg);

  if (nestedSuccess || msgSuccess) {
    return { outcome: "success", providerRef, message: msg, raw: data };
  }
  if (nestedPending || msgPending) {
    return { outcome: "pending", providerRef, message: msg, raw: data };
  }
  if (topBool) {
    // Top-level OK but unclear text → treat as pending to be money-safe
    return { outcome: "pending", providerRef, message: msg, raw: data };
  }
  return { outcome: "failed", providerRef, message: msg, raw: data };
}

/* =============== Banks =============== */
router.get("/refresh-banks", async (_req, res) => {
  try {
    const r = await fetch(
      "https://pluzzpay.com/api/v1/bank-transfer.php?action=getBanks",
      { headers: { "X-API-KEY": PLUZZPAY_API_KEY } }
    );
    const data = await r.json().catch(() => ({}));
    if (!data.status || !Array.isArray(data.data?.banks) || data.data.banks.length === 0) {
      return res.status(400).json({ success: false, msg: "No banks received from PluzzPay" });
    }
    const banks = data.data.banks;
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("DELETE FROM banks_cache");
      for (const b of banks) {
        await c.query(
          `INSERT INTO banks_cache (bank_code, bank_name, updated_at)
           VALUES ($1,$2,NOW())
           ON CONFLICT (bank_code)
           DO UPDATE SET bank_name=EXCLUDED.bank_name, updated_at=NOW()`,
          [b.code, b.name]
        );
      }
      await c.query("COMMIT");
      res.json({ success: true, msg: `Refreshed ${banks.length} banks` });
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  } catch (err) {
    console.error("refresh-banks:", err);
    res.status(500).json({ success: false, msg: "Failed to refresh banks" });
  }
});

router.get("/banks", async (_req, res) => {
  try {
    const r = await pool.query(
      `SELECT bank_code, bank_name FROM banks_cache ORDER BY bank_name ASC`
    );
    res.json({ success: true, banks: r.rows });
  } catch (err) {
    console.error("banks:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* =============== Lookup =============== */
router.post("/lookup-account", auth, async (req, res) => {
  try {
    const { account_number, bank_code } = req.body || {};
    if (!isDigits(account_number, 10) || !bank_code) {
      return res.status(400).json({ success: false, msg: "Valid 10-digit account_number and bank_code required" });
    }
    const bank = await pool.query(
      `SELECT bank_name FROM banks_cache WHERE bank_code=$1`,
      [bank_code]
    );
    if (!bank.rows.length) return res.status(400).json({ success: false, msg: "Invalid bank code" });

    const pr = await fetch("https://pluzzpay.com/api/v1/bank-transfer.php", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-KEY": PLUZZPAY_API_KEY },
      body: JSON.stringify({ action: "lookup", accountNumber: account_number, bankCode: bank_code }),
    });
    const data = await pr.json().catch(() => ({}));

    if (data.status && data.data?.accountName) {
      return res.json({ success: true, account_name: data.data.accountName });
    }
    return res.status(400).json({ success: false, msg: data.message || "Account lookup failed" });
  } catch (err) {
    console.error("lookup-account:", err);
    res.status(500).json({ success: false, msg: "Server error during lookup" });
  }
});

/* =============== Save account (email code) =============== */
router.post("/save-account-init", auth, limiter, async (req, res) => {
  try {
    const { account_name, account_number, bank_code } = req.body || {};
    const uid = req.session.user.uid;

    if (!account_name || !isDigits(account_number, 10) || !bank_code) {
      return res.status(400).json({ success: false, msg: "All fields required with valid account_number" });
    }

    const b = await pool.query(
      `SELECT bank_name FROM banks_cache WHERE bank_code=$1`,
      [bank_code]
    );
    if (!b.rows.length) return res.status(400).json({ success: false, msg: "Invalid bank code" });

    const code = gen6();
    const tokenHash = hashToken(code);
    const expiry = nowPlusMin(15);

    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const e = await c.query(
        `SELECT id FROM withdrawal_accounts WHERE uid=$1 AND account_number=$2`,
        [uid, account_number]
      );
      let accountId;
      if (e.rows.length) {
        await c.query(
          `UPDATE withdrawal_accounts
           SET account_name=$1, bank_code=$2, email_token_hash=$3,
               email_verified=FALSE, email_token_expiry=$4, email_token_attempts=0, updated_at=NOW()
           WHERE id=$5`,
          [account_name, bank_code, tokenHash, expiry, e.rows[0].id]
        );
        accountId = e.rows[0].id;
      } else {
        const ins = await c.query(
          `INSERT INTO withdrawal_accounts
           (uid, account_name, account_number, bank_code, email_token_hash, email_verified, email_token_expiry, email_token_attempts)
           VALUES ($1,$2,$3,$4,$5,FALSE,$6,0)
           RETURNING id`,
          [uid, account_name, account_number, bank_code, tokenHash, expiry]
        );
        accountId = ins.rows[0].id;
      }
      await c.query("COMMIT");

      const html = `
        <div style="font-family:Poppins,Arial; max-width:600px; margin:auto; padding:20px;">
          <h3>Verify Bank Account</h3>
          <p>Hello ${req.session.user.full_name || "there"},</p>
          <p>Use this code within 15 minutes:</p>
          <div style="text-align:center;font-size:30px;font-weight:700;letter-spacing:4px;margin:16px 0;color:#ffd700;">
            ${code}
          </div>
          <ul>
            <li><b>Account Name:</b> ${account_name}</li>
            <li><b>Account Number:</b> ${account_number}</li>
            <li><b>Bank:</b> ${b.rows[0].bank_name}</li>
          </ul>
          <hr><p style="font-size:12px;color:#888;">© ${new Date().getFullYear()} ${APP_NAME}</p>
        </div>
      `;
      try {
        await sendEmail({
          from: FROM_EMAIL,
          to: req.session.user.email,
          subject: `Verify Bank Account – ${APP_NAME}`,
          html,
          tags: ['withdrawal', 'verify-account']
        });
      } catch (e) {
        return res.status(500).json({ success: false, msg: "Failed to send verification email" });
      }

      res.json({ success: true, msg: "Verification code sent to your email!", account_id: accountId });
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  } catch (err) {
    console.error("save-account-init:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

router.post("/verify-account-token", auth, limiter, async (req, res) => {
  try {
    const { account_number, token } = req.body || {};
    const uid = req.session.user.uid;

    if (!isDigits(account_number, 10) || !isDigits(token, 6)) {
      return res.status(400).json({ success: false, msg: "Valid account_number and 6-digit token required" });
    }

    const hash = hashToken(token);
    const r = await pool.query(
      `SELECT id, account_name, bank_code FROM withdrawal_accounts
       WHERE uid=$1 AND account_number=$2 AND email_verified=FALSE AND email_token_hash=$3 AND email_token_expiry>NOW()`,
      [uid, account_number, hash]
    );
    if (!r.rows.length) {
      await pool.query(
        `UPDATE withdrawal_accounts SET email_token_attempts=email_token_attempts+1
         WHERE uid=$1 AND account_number=$2 AND email_verified=FALSE`,
        [uid, account_number]
      );
      return res.status(400).json({ success: false, msg: "Invalid or expired token" });
    }
    const acc = r.rows[0];

    await pool.query(
      `UPDATE withdrawal_accounts
       SET email_verified=TRUE, email_token_hash=NULL, email_token_expiry=NULL, email_token_attempts=0, updated_at=NOW()
       WHERE id=$1`,
      [acc.id]
    );

    // set first verified as default
    const hasDefault = await pool.query(
      `SELECT 1 FROM withdrawal_accounts WHERE uid=$1 AND email_verified=TRUE AND is_default=TRUE LIMIT 1`,
      [uid]
    );
    if (!hasDefault.rows.length) {
      await pool.query(`UPDATE withdrawal_accounts SET is_default=TRUE WHERE id=$1`, [acc.id]);
    }

    const bank = await pool.query(`SELECT bank_name FROM banks_cache WHERE bank_code=$1`, [acc.bank_code]);
    const html = `
      <div style="font-family:Poppins,Arial;max-width:600px;margin:auto;padding:20px;">
        <h3>Bank Account Verified</h3>
        <p>Hello ${req.session.user.full_name || "there"}, your bank account is verified and ready.</p>
        <ul>
          <li><b>Account Name:</b> ${acc.account_name}</li>
          <li><b>Account Number:</b> ${account_number}</li>
          <li><b>Bank:</b> ${bank.rows[0]?.bank_name || "Bank"}</li>
        </ul>
        <hr><p style="font-size:12px;color:#888;">© ${new Date().getFullYear()} ${APP_NAME}</p>
      </div>
    `;
    try {
      await sendEmail({
        from: FROM_EMAIL,
        to: req.session.user.email,
        subject: `Bank Account Verified – ${APP_NAME}`,
        html,
        tags: ['withdrawal', 'account-verified']
      });
    } catch (_) {}

    res.json({ success: true, msg: "Account verified successfully!" });
  } catch (err) {
    console.error("verify-account-token:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

router.get("/my-accounts", auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const r = await pool.query(
      `SELECT wa.id, wa.account_name, wa.account_number, wa.bank_code, wa.is_default, bc.bank_name, wa.created_at
       FROM withdrawal_accounts wa
       JOIN banks_cache bc ON wa.bank_code=bc.bank_code
       WHERE wa.uid=$1 AND wa.email_verified=TRUE
       ORDER BY wa.is_default DESC, wa.created_at DESC`,
      [uid]
    );
    res.json({ success: true, accounts: r.rows });
  } catch (err) {
    console.error("my-accounts:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

/* =============== Withdrawal (pending-aware + cooldown) =============== */
router.post("/request", auth, requestLimiter, async (req, res) => {
  const uid = req.session.user.uid;
  const { amount, pin, account_id } = req.body || {};

  const amt = Number(amount);
  if (!amt || amt < 100) {
    return res.status(400).json({ success: false, msg: "Minimum withdrawal: ₦100" });
  }
  if (!pin || !account_id) {
    return res.status(400).json({ success: false, msg: "PIN and account_id required" });
  }

  const client = await pool.connect();
  let locked = false;

  try {
    // Per-user advisory lock
    await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [uid]);
    locked = true;

    // Enforce 2-minute cooldown since last withdrawal attempt
    const lastTx = await client.query(
      `SELECT created_at
       FROM transactions
       WHERE uid=$1 AND type='withdrawal'
       ORDER BY created_at DESC
       LIMIT 1`,
      [uid]
    );
    if (lastTx.rows.length) {
      const last = new Date(lastTx.rows[0].created_at).getTime();
      const waitMs = last + WITHDRAW_COOLDOWN_MS - Date.now();
      if (waitMs > 0) {
        const sec = Math.ceil(waitMs / 1000);
        res.set("Retry-After", String(sec));
        return res.status(429).json({
          success: false,
          msg: `Please wait ${sec}s before another withdrawal.`,
          retryAfterSeconds: sec,
        });
      }
    }

    /*
    // Optional: block new request if one is still in-flight
    const open = await client.query(
      `SELECT 1 FROM transactions
       WHERE uid=$1 AND type='withdrawal' AND status IN ('pending','processing')
       LIMIT 1`,
      [uid]
    );
    if (open.rows.length) {
      return res.status(409).json({
        success: false,
        msg: "You already have a withdrawal in progress. Please wait for it to complete.",
      });
    }
    */

    // Validate account
    const accQ = await client.query(
      `SELECT wa.*, bc.bank_name
       FROM withdrawal_accounts wa
       JOIN banks_cache bc ON wa.bank_code=bc.bank_code
       WHERE wa.id=$1 AND wa.uid=$2 AND wa.email_verified=TRUE`,
      [account_id, uid]
    );
    if (!accQ.rows.length) {
      return res.status(400).json({ success: false, msg: "Invalid or unverified account" });
    }
    const account = accQ.rows[0];

    // PIN + balance
    const uQ = await client.query(`SELECT balance, pin FROM users WHERE uid=$1`, [uid]);
    if (!uQ.rows.length) return res.status(404).json({ success: false, msg: "User not found" });

    const pinOk = await bcrypt.compare(pin, uQ.rows[0].pin || "");
    if (!pinOk) return res.status(400).json({ success: false, msg: "Invalid PIN" });

    const fee = amt>req.rates.web_cutoff?+(amt*req.rates.web_withdraw/100).toFixed(2):req.rates.web_small;
    const total = +(amt + fee).toFixed(2);

    // Reserve funds first (atomic)
    const requestId = `WD_${uid}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const trxRef = requestId;

    await client.query("BEGIN");
    const balRow = await client.query(`SELECT balance FROM users WHERE uid=$1 FOR UPDATE`, [uid]);
    if (!balRow.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, msg: "User not found" });
    }
    const balanceBefore = Number(balRow.rows[0].balance || 0);
    if (balanceBefore < total) {
      await client.query("ROLLBACK");
      return res.status(402).json({ success: false, msg: "Insufficient balance (incl. fee)" });
    }

    const balanceAfter = +(balanceBefore - total).toFixed(2);

    // Deduct wallet
    await client.query(`UPDATE users SET balance=$1 WHERE uid=$2`, [balanceAfter, uid]);

    // Insert PENDING transaction immediately
    await client.query(
      `INSERT INTO transactions
       (request_id, uid, type, status, amount, fee, balance_before, balance_after, transaction_ref, message, created_at)
       VALUES ($1, $2, 'withdrawal', 'pending', $3, $4, $5, $6, $7, $8, NOW())`,
      [requestId, uid, amt, fee, balanceBefore, balanceAfter, trxRef, "Queued for PluzzPay"]
    );

    await client.query("COMMIT");

    // Call provider: wait for full response (no artificial timeout)
    let data;
    try {
      const pr = await fetch("https://pluzzpay.com/api/v1/bank-transfer.php", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-KEY": PLUZZPAY_API_KEY },
        body: JSON.stringify({
          action: "transfer",
          accountNumber: account.account_number,
          bankCode: account.bank_code,
          amount: amt,
          narration: `Withdrawal from ${APP_NAME} - UID: ${uid}`.slice(0, 50),
        }),
      });
      // Even for non-200, PluzzPay returns JSON in docs; still try to parse
      data = await pr.json().catch(async () => {
        const txt = await pr.text().catch(() => "");
        return { status: false, message: txt || "Provider returned non-JSON" };
      });
    } catch (e) {
      // Network error: be safe → keep as processing and let your webhook finalize
      data = { status: false, message: e?.message || "Network error" };
    }

    // Normalize outcome using nested status + message
    const outcome = normalizePluzzOutcome(data);
    if(outcome.outcome==='failed'&&require('../server/settlement/store').active())outcome.outcome='pending';
    const providerRef = outcome.providerRef || trxRef;
    const providerMsg = outcome.message || "No message";

    if (outcome.outcome === "success") {
      // Provider success -> mark SUCCESS
      await pool.query(
        `UPDATE transactions
         SET status='success', transaction_ref=$1, message='Transfer initiated (provider success)'
         WHERE request_id=$2 AND type='withdrawal' AND status IN ('processing','pending')`,
        [providerRef, requestId]
      );

      try {
        await sendEmail({
          from: FROM_EMAIL,
          to: req.session.user.email,
          subject: `Withdrawal Successful – ${APP_NAME}`,
          html: `
            <div style="font-family:Poppins,Arial;max-width:600px;margin:auto;padding:20px;">
              <h3>Withdrawal Successful</h3>
              <p>Amount: <b>${toNaira(amt)}</b></p>
              <p>Fee: <b>${toNaira(fee)}</b></p>
              <p>Total Deducted: <b>${toNaira(amt + fee)}</b></p>
              <p>To: ${account.account_name} • ${account.account_number} • ${account.bank_name}</p>
              <p>Ref: ${providerRef}</p>
              <hr><p style="font-size:12px;color:#888;">© ${new Date().getFullYear()} ${APP_NAME}</p>
            </div>
          `,
          tags: ['withdrawal', 'success']
        });
      } catch (_) {}

      return res.json({
        success: true,
        msg: "Withdrawal successful.",
        requestId,
        fee,
        totalDeduction: total,
      });
    }

    if (outcome.outcome === "pending") {
      // Provider is processing -> DO NOT REFUND; mark as processing
      await pool.query(
        `UPDATE transactions
         SET status='processing',
             transaction_ref=$1,
             message=$2
         WHERE request_id=$3 AND type='withdrawal' AND status IN ('processing','pending')`,
        [providerRef, providerMsg || "Provider is processing", requestId]
      );

      // Optional mail
      try {
        await sendEmail({
          from: FROM_EMAIL,
          to: req.session.user.email,
          subject: `Withdrawal Processing – ${APP_NAME}`,
          html: `
            <div style="font-family:Poppins,Arial;max-width:600px;margin:auto;padding:20px;">
              <h3>Withdrawal Processing</h3>
              <p>Your withdrawal is being processed by our payment partner.</p>
              <p>Amount: <b>${toNaira(amt)}</b> • Fee: <b>${toNaira(fee)}</b></p>
              <p>Ref: ${providerRef}</p>
              <hr><p style="font-size:12px;color:#888;">© ${new Date().getFullYear()} ${APP_NAME}</p>
            </div>
          `,
          tags: ['withdrawal', 'processing']
        });
      } catch (_) {}

      // Your webhook (bank_transfer.completed/failed) will finalize it
      return res.status(202).json({
        success: true,
        processing: true,
        msg: "Withdrawal is processing with provider.",
        requestId,
        fee,
        totalDeduction: total,
      });
    }

    // Otherwise failed -> refund
    const c2 = await pool.connect();
    try {
      await c2.query("BEGIN");
      const locked=await c2.query("select * from transactions where type='withdrawal' and uid=$1 and request_id=$2 for update",[uid,requestId]);
      if(locked.rowCount!==1||!require('../server/settlement/store').withdrawal(locked.rows[0])||Math.round(total*100)!==Math.round((Number(locked.rows[0].amount)+Number(locked.rows[0].fee))*100)){await c2.query('ROLLBACK');return res.status(409).json({success:false,msg:'Verify current withdrawal status.'})}
      await c2.query(`UPDATE users SET balance = balance + $1 WHERE uid=$2`, [total, uid]);
      await c2.query(
        `UPDATE transactions
         SET status='failed',
             message=$1,
             transaction_ref=$2,
             balance_after = balance_after + $3
         WHERE request_id=$4`,
        [providerMsg, providerRef, total, requestId]
      );
      await c2.query("COMMIT");
    } catch (e) {
      await c2.query("ROLLBACK");
      throw e;
    } finally {
      c2.release();
    }

    // Email: failed + refunded
    try {
      await sendEmail({
        from: FROM_EMAIL,
        to: req.session.user.email,
        subject: `Withdrawal Failed – Refunded (${APP_NAME})`,
        html: `
          <div style="font-family:Poppins,Arial;max-width:600px;margin:auto;padding:20px;">
            <h3>Withdrawal Failed</h3>
            <p>Your withdrawal of <b>${toNaira(amt)}</b> could not be processed.</p>
            <p>Reason: ${providerMsg}</p>
            <p>We refunded your total deduction of <b>${toNaira(amt + fee)}</b> back to your wallet.</p>
            <p>Ref: ${providerRef}</p>
            <hr><p style="font-size:12px;color:#888;">© ${new Date().getFullYear()} ${APP_NAME}</p>
          </div>
        `,
        tags: ['withdrawal', 'failed', 'refunded']
      });
    } catch (_) {}

    return res.status(400).json({ success: false, msg: providerMsg });
  } catch (err) {
    console.error("withdrawal-request error:", err);
    try { await client.query("ROLLBACK"); } catch {}
    return res.status(500).json({ success: false, msg: "Server error" });
  } finally {
    if (locked) {
      try { await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [uid]); } catch {}
    }
    client.release();
  }
});

/* =============== Recent 5 withdrawals (for card list) =============== */
router.get("/recent", auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const r = await pool.query(
      `SELECT id, type, status, amount, fee, transaction_ref, message, created_at
       FROM transactions
       WHERE uid=$1 AND type='withdrawal'
       ORDER BY created_at DESC
       LIMIT 5`,
      [uid]
    );
    res.json({ success: true, items: r.rows });
  } catch (err) {
    console.error("recent:", err);
    res.status(500).json({ success: false, msg: "Server error" });
  }
});

module.exports = router;
