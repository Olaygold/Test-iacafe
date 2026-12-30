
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
const {escape:mailEscape}=require('../email/templates');
const { sendEmail } = require("../email/email");

/* =============== Config =============== */
const APP_NAME = process.env.APP_NAME || "IA Café";
const PLUZZPAY_API_KEY = process.env.PLUZZPAY;
const TOKEN_PEPPER = process.env.TOKEN_PEPPER || "change_me";

// 2-minute cooldown between any withdrawal attempts
const WITHDRAW_COOLDOWN_MS = 2 * 60 * 1000;

/* =============== Helpers =============== */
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
const withdrawals=require('../lib/withdrawals');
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

router.get('/config',auth,async(req,res)=>{
 const rates=await require('../lib/rates').withdrawal(pool).catch(()=>null);
 if(!rates)return require('../lib/unavailable')(req,res);
 res.set('Cache-Control','no-store').json(rates);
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
          <p>Hello ${mailEscape(req.session.user.full_name || "there")},</p>
          <p>Use this code within 15 minutes:</p>
          <div style="text-align:center;font-size:30px;font-weight:700;letter-spacing:4px;margin:16px 0;color:#ffd700;">
            ${code}
          </div>
          <ul>
            <li><b>Account Name:</b> ${mailEscape(account_name)}</li>
            <li><b>Account ending:</b> ${mailEscape(String(account_number).slice(-4))}</li>
            <li><b>Bank:</b> ${mailEscape(b.rows[0].bank_name)}</li>
          </ul>
          <hr><p style="font-size:12px;color:#888;">© ${new Date().getFullYear()} ${APP_NAME}</p>
        </div>
      `;
      try {
        await sendEmail({
          
          to: req.session.user.email,
          subject: `Verify Bank Account – ${APP_NAME}`,
          html,
          category:'bank-verification'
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
        <p>Hello ${mailEscape(req.session.user.full_name || "there")}, your bank account is verified and ready.</p>
        <ul>
          <li><b>Account Name:</b> ${mailEscape(acc.account_name)}</li>
          <li><b>Account ending:</b> ${mailEscape(String(account_number).slice(-4))}</li>
          <li><b>Bank:</b> ${mailEscape(bank.rows[0]?.bank_name || "Bank")}</li>
        </ul>
        <hr><p style="font-size:12px;color:#888;">© ${new Date().getFullYear()} ${APP_NAME}</p>
      </div>
    `;
    try {
      await sendEmail({
        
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
  if(!PLUZZPAY_API_KEY)return require('../lib/unavailable')(req,res);
  if(!/^\d{1,10}(\.\d{1,2})?$/.test(String(amount))||amt<100) {
    return res.status(400).json({ success: false, msg: "Minimum withdrawal: ₦100" });
  }
  if (!pin || !account_id) {
    return res.status(400).json({ success: false, msg: "PIN and account_id required" });
  }

  const client=await pool.connect().catch(()=>null);
  if(!client)return require('../lib/unavailable')(req,res);
  let locked = false;
  const reference=req.body.requestId;
  if(typeof reference!=='string'||!/^[\da-f-]{36}$/i.test(reference)){client.release();return res.status(400).json({success:false,msg:'A request ID is required. Reload the page.'});}
  const requestId='WD_'+crypto.createHash('sha256').update(uid+':'+reference).digest('hex').slice(0,32);
  let reserved=false;

  try {
    // Per-user advisory lock
    await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [uid]);
    locked = true;
    if((await client.query('SELECT 1 FROM transactions WHERE request_id=$1',[requestId])).rowCount)return res.status(409).json({success:false,msg:'Already submitted. Check transaction history.',requestId});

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

    // Block new request if one is still in-flight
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

    const {percent,threshold,flat}=await require('../lib/rates').withdrawal(client);
    const fee=amt>threshold?Number((amt*percent/100).toFixed(2)):flat;
    if(req.body.quoted_fee!=null && req.body.quoted_fee!==fee)return res.status(409).json({success:false,msg:'Fee changed. Refresh to review the new total.'});
    const total = +(amt + fee).toFixed(2);

    // Reserve funds first (atomic)
    const trxRef = requestId;

    await client.query("BEGIN");
    const balRow = await client.query(`SELECT balance FROM users WHERE uid=$1 AND NOT is_locked FOR UPDATE`, [uid]);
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

    reserved=true;
    let outcome={outcome:'pending'};
    try {
      const pr = await fetch("https://pluzzpay.com/api/v1/bank-transfer.php", {
        method: "POST",signal:AbortSignal.timeout(25000),
        headers: { "Content-Type": "application/json", "X-API-KEY": PLUZZPAY_API_KEY },
        body: JSON.stringify({
          action: "transfer",
          accountNumber: account.account_number,
          bankCode: account.bank_code,
          amount: amt,
          narration: `Withdrawal from ${APP_NAME} - UID: ${uid}`.slice(0, 50),
        }),
      });
      outcome=withdrawals.outcome(pr.status,await pr.json());
    } catch { /* Keep reservation until independently verified. */ }
    const providerRef=outcome.providerRef||trxRef;
    const providerMsg='Transfer failed. Your wallet was refunded.';
    await client.query('BEGIN');
    const state=await withdrawals.apply(client,requestId,outcome.outcome==='pending'?'processing':outcome.outcome,providerRef);
    await client.query('COMMIT');
    if(state==='processing')return res.status(202).json({success:false,status:'processing',processing:true,msg:'Awaiting bank confirmation. Do not resubmit.',requestId,fee,totalDeduction:total});
    if(state==='success'){
      try{await sendEmail({category:'withdrawal',to:req.session.user.email,subject:'Withdrawal completed',html:`<p>Your withdrawal of ${toNaira(amt)} is complete. Fee: ${toNaira(fee)}.</p><p>Reference: ${requestId}</p>`});}catch{console.warn('Withdrawal receipt unavailable');}
      return res.json({success:true,status:'success',msg:'Transfer completed',requestId,fee,totalDeduction:total});
    }
    if(state!=='refunded')throw Error('Review status');
    // Email: failed + refunded
    try {
      await sendEmail({
        
        to: req.session.user.email,
        subject: `Withdrawal Failed – Refunded (${APP_NAME})`,
        html: `
          <div style="font-family:Poppins,Arial;max-width:600px;margin:auto;padding:20px;">
            <h3>Withdrawal Failed</h3>
            <p>Your withdrawal of <b>${toNaira(amt)}</b> could not be processed.</p>
            <p>Reason: ${mailEscape(providerMsg)}</p>
            <p>We refunded your total deduction of <b>${toNaira(amt + fee)}</b> back to your wallet.</p>
            <p>Ref: ${mailEscape(providerRef)}</p>
            <hr><p style="font-size:12px;color:#888;">© ${new Date().getFullYear()} ${APP_NAME}</p>
          </div>
        `,
        tags: ['withdrawal', 'failed', 'refunded']
      });
    } catch (_) {}

    return res.status(400).json({ success: false, status:'refunded',requestId,msg: providerMsg });
  } catch (err) {
    console.error('Withdrawal needs review',err.code||err.name);
    try { await client.query('ROLLBACK'); } catch {}
    if(reserved)return res.status(202).json({success:false,status:'processing',processing:true,msg:'Check transaction history. Do not resubmit.',requestId});
    return res.status(500).json({ success: false, msg: "Check transaction history before trying again." });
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
