
// routes/aspfiy-webhook.js

const express = require("express");
const crypto = require("crypto");
const { pool } = require("../db");

const router = express.Router();

/* ════════════════════════════════════════════
   CONFIG
   ════════════════════════════════════════════ */
const ASPFIY_SECRET = process.env.ASPFIY_SECRET_KEY || "";

const DEBUG         = String(process.env.ASPFIY_DEBUG || "false").toLowerCase() === "true";

const dbg  = (...a) => { if (DEBUG) console.log("[ASPFIY_DEBUG]", ...a); };
const log = dbg;
const warn = (...a) => console.warn("[Aspfiy]", ...a);

/* ════════════════════════════════════════════
   HELPERS
   ════════════════════════════════════════════ */

const safeNum      = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const normalizeAcc = (s) => String(s || "").replace(/\D/g, "");

/* ─────────────────────────────────────────────
   Signature Verification (MD5)
   ───────────────────────────────────────────── */
function verifyAspfiySignature(req) {
  if (!ASPFIY_SECRET) {
    return false;
  }

  const signature = req.get("x-wiaxy-signature") || req.get("x-aspfiy-signature") || "";

  if (!signature) {
    dbg("No signature header found");
    return false;
  }

  const expectedSignature = crypto
    .createHash("md5")
    .update(ASPFIY_SECRET)
    .digest("hex");

  return /^[a-f0-9]{32}$/i.test(signature)&&crypto.timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(expectedSignature,'hex'));
}

/* ─────────────────────────────────────────────
   Net deposit calculation after fees
   ───────────────────────────────────────────── */
async function computeNetAspfiy(amount, bankName) {
  const paid = safeNum(amount);
  const bank = (bankName || "").toLowerCase();

  const rate=await require('../lib/rates').get(pool,'funding.aspfiy.'+(bank.includes('safehaven')?'safehaven':'default'));
  return paid-require('../lib/rates').discount(Math.round(paid*100),rate)/100;
}

/* ─────────────────────────────────────────────
   Find user by account number
   Checks virtual_accounts first then dynamic_accounts
   ───────────────────────────────────────────── */
async function findUserByAccount(accountNumber) {
  const acc = normalizeAcc(accountNumber);

  if (!acc) {
    warn("Empty account number provided");
    return null;
  }

  dbg("Looking up account:", acc);

  // Check permanent virtual accounts first
  const va = await pool.query(
    "SELECT uid FROM virtual_accounts WHERE account_number=$1 LIMIT 1",
    [acc]
  );

  if (va.rows.length) {
    dbg("Found in virtual_accounts:", va.rows[0].uid);
    return { uid: va.rows[0].uid, type: "reserved" };
  }

  // Check dynamic accounts
  const da = await pool.query(
    "SELECT uid FROM dynamic_accounts WHERE account_number=$1 AND status='pending' LIMIT 1",
    [acc]
  );

  if (da.rows.length) {
    dbg("Found in dynamic_accounts:", da.rows[0].uid);
    return { uid: da.rows[0].uid, type: "dynamic" };
  }

  warn("Account not found in any table:", acc);
  return null;
}

/* ─────────────────────────────────────────────
   Extract payment data from Aspfiy webhook payload
   ───────────────────────────────────────────── */
function extractPaymentData(payload) {
  const data = payload.data || payload;

  const accountNumber =
    data.account?.account_number ||
    data.accountNumber ||
    data.account_number ||
    null;

  const accountName =
    data.account?.account_name ||
    data.accountName ||
    data.account_name ||
    null;

  const bankName =
    data.account?.bank_name ||
    data.bankName ||
    data.bank_name ||
    "Aspfiy";

  const amount = safeNum(data.amount || payload.amount || 0);

  // wiaxy_ref / transaction_ref are unique per transaction
  // Aspfiy reuses 'reference' so we avoid that for duplicate checks
  const uniqueRef =
    data.wiaxy_ref ||
    data.transaction_ref ||
    data.aspfiy_ref ||
    null;

  const originalRef = data.reference || null;
  const merchantRef = data.merchant_reference || null;

  return {
    accountNumber,
    accountName,
    bankName,
    amount,
    uniqueRef,
    originalRef,
    merchantRef,
  };
}

/* ════════════════════════════════════════════
   v5.0 NEW: Campaign Referral Qualifier
   ─────────────────────────────────────────────
   Called after every confirmed deposit.
   If the depositor was referred by someone
   who joined the active campaign AND the
   deposit is ₦1000 or more → marks the
   campaign_referral row as qualified so
   the referrer's leaderboard count goes up.
   ════════════════════════════════════════════ */
async function qualifyCampaignReferral(uid, amount) {
  // Campaign only qualifies deposits of ₦1000 or more
  if (safeNum(amount) < 1000) {
    dbg(`[Campaign] Deposit ₦${amount} below ₦1000 threshold — skipping qualify`);
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Find the currently active campaign
    const { rows: camp } = await client.query(`
      SELECT id FROM campaigns
      WHERE status = 'active'
        AND start_date <= NOW()
        AND end_date   >= NOW()
      LIMIT 1
    `);

    if (!camp[0]) {
      // No active campaign right now — nothing to do
      await client.query("ROLLBACK");
      return;
    }

    const campId = camp[0].id;

    // Find an unqualified campaign referral for this user
    // The referrer must be a real (non-dummy) campaign participant
    const { rows: campRef } = await client.query(`
      SELECT cr.id
      FROM   campaign_referrals cr
      JOIN   campaign_participants cp
             ON  cp.uid          = cr.referrer_uid
             AND cp.campaign_id  = cr.campaign_id
             AND cp.is_dummy     = FALSE
      WHERE  cr.referred_uid  = $1
        AND  cr.campaign_id   = $2
        AND  cr.qualified     = FALSE
      LIMIT 1
    `, [uid, campId]);

    if (!campRef[0]) {
      // This user was not referred in the campaign (or already qualified)
      await client.query("ROLLBACK");
      return;
    }

    // Mark the referral as qualified right now
    await client.query(`
      UPDATE campaign_referrals
      SET    qualified    = TRUE,
             qualified_at = NOW()
      WHERE  id = $1
    `, [campRef[0].id]);

    await client.query("COMMIT");

    log(`[Campaign] ✅ Referral qualified | referred_uid=${uid} | amount=₦${amount} | campaign=${campId}`);

  } catch (err) {
    try { await client.query("ROLLBACK"); } catch {}
    console.error("[Campaign] qualifyCampaignReferral error:", err.message);
  } finally {
    client.release();
  }
}

/* ════════════════════════════════════════════
   PROCESS PAYMENT
   ─────────────────────────────────────────────
   Main deposit handler — credits user wallet
   then calls qualifyCampaignReferral()
   ════════════════════════════════════════════ */
async function processPayment(payload) {
  const paymentData = extractPaymentData(payload);


  const {
    accountNumber,
    accountName,
    bankName,
    amount,
    uniqueRef,
    originalRef,
  } = paymentData;

  // ── Validate required fields ────────────────
  if (!accountNumber) {
    warn("Missing account_number in webhook");
    return { success: false, message: "Missing account_number" };
  }

  if (!amount || amount <= 0) {
    warn("Missing or invalid amount in webhook:", amount);
    return { success: false, message: "Missing or invalid amount" };
  }

  if(typeof uniqueRef!=='string'||!uniqueRef.trim())return {success:false,message:'Missing transaction reference'};
  const refForDuplicate=uniqueRef;

  log(`Using reference for duplicate check: ${refForDuplicate} (original: ${originalRef})`);

  // ── Find user by account number ─────────────
  const userInfo = await findUserByAccount(accountNumber);

  if (!userInfo) {
    warn("No user found for account:", accountNumber);
    return { success: false, message: "Account not found" };
  }

  const { uid, type } = userInfo;
  log(`Found user: uid=${uid}, type=${type}`);

  // ── Duplicate check ─────────────────────────
  const dup = await pool.query(
    "SELECT 1 FROM transactions WHERE type='deposit' AND transaction_ref=$1 LIMIT 1",
    [refForDuplicate]
  );

  if (dup.rows.length) {
    log("Duplicate transaction (already credited), skipping:", refForDuplicate);
    return { success: true, message: "Already processed" };
  }

  // ── Calculate net amount after fees ─────────
  const net=Number((await computeNetAspfiy(amount,bankName)).toFixed(2));
  const fee = Math.max(0, +(amount - net).toFixed(2));

  log(`Calculated: paid=${amount}, net=${net}, fee=${fee}`);

  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    if(!await require('../lib/deposits').reserve(c,refForDuplicate,amount,net)){await c.query('ROLLBACK');return {success:true,message:'Already processed'};}
    // Lock user row and get current balance
    const u = await c.query(
      "SELECT balance FROM users WHERE uid=$1 FOR UPDATE",
      [uid]
    );

    if (!u.rows.length) {
      await c.query("ROLLBACK");
      warn("User not found in users table:", uid);
      return { success: false, message: "User not found" };
    }

    const before = safeNum(u.rows[0].balance);
    const after  = +(before + net).toFixed(2);

    // Update user balance
    await c.query("UPDATE users SET balance=$1 WHERE uid=$2", [after, uid]);

    // Create transaction record
    const reqId = `ASPFIY_${uid}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

    await c.query(
      `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee, net_amount,
          balance_before, balance_after, transaction_ref, message, created_at)
       VALUES ($1,$2,'deposit','success',$3,$4,$5,$6,$7,$8,$9,NOW())`,
      [
        reqId, uid, amount, fee, net,
        before, after, refForDuplicate,
        `Wallet deposit via ${bankName}`,
      ]
    );

    // If dynamic account mark it as paid
    if (type === "dynamic") {
      await c.query(
        `UPDATE dynamic_accounts
         SET status='paid', paid_at=NOW()
         WHERE account_number=$1 AND status='pending'`,
        [normalizeAcc(accountNumber)]
      );
      log("Marked dynamic account as paid");
    }

    await c.query("COMMIT");


    // ── v5.0 NEW: Try to qualify campaign referral ──
    // Runs AFTER the DB commit so the deposit is already
    // safe even if the campaign check fails for any reason
    try {
      await qualifyCampaignReferral(uid, amount);
    } catch (campErr) {
      // Never let campaign errors affect the deposit itself
      console.error("[Campaign] qualify error (non-fatal):", campErr.message);
    }

    return {
      success: true,
      message: "Deposit credited",
      data: { uid, amount, net, before, after },
    };

  } catch (e) {
    try { await c.query("ROLLBACK"); } catch {}
    console.error("[Aspfiy] Database error:", e);
    return { success: false, message: "Database error: " + e.message };
  } finally {
    c.release();
  }
}

/* ════════════════════════════════════════════
   PROCESS TRANSFER NOTIFICATION (Disbursement)
   ════════════════════════════════════════════ */
async function processTransferNotification(data) {
  const reference = data.wiaxy_ref || data.transaction_ref || data.reference;
  const status    = (data.status || "").toLowerCase();
  const amount    = safeNum(data.amount);

  log("Processing transfer notification:", { reference, status, amount });

  if (!reference) {
    warn("Missing transfer reference");
    return { success: false, message: "Missing reference" };
  }

  if(!['success','completed','failed'].includes(status))return {success:false,message:'Transfer needs review'};
  await require('../lib/withdrawals').settle(pool,reference,status==='failed'?'failed':'success');
  return {success:true};
}

/* ════════════════════════════════════════════
   WEBHOOK TYPE DETECTION
   ════════════════════════════════════════════ */
function isPaymentWebhook(payload) {
  const event = (payload.event || "").toUpperCase();
  const type  = (payload.data?.type || payload.type || "").toUpperCase();

  if (event.includes("PAYMENT"))              return true;
  if (type.includes("ACCOUNT_TRANSACTION"))   return true;
  if (type.includes("RESERVED"))              return true;
  if (type.includes("DYNAMIC"))               return true;

  const data = payload.data || payload;
  if (data.account?.account_number && data.amount) return true;

  return false;
}

function isTransferWebhook(payload) {
  const event = (payload.event || "").toUpperCase();
  const type  = (payload.data?.type || payload.type || "").toUpperCase();

  if (event.includes("DISBURSEMENT")) return true;
  if (type.includes("TRANSFER"))      return true;

  return false;
}

/* ════════════════════════════════════════════
   ROUTES
   ════════════════════════════════════════════ */

// Health check
router.get("/", (req, res) => {
  res.status(200).json({
    status:    true,
    message:   "Aspfiy webhook endpoint active",
    timestamp: new Date().toISOString(),
  });
});

// Main webhook receiver
router.post("/", async (req, res) => {
  const startTime = Date.now();
  try {

    // Verify signature before anything else
    if (!verifyAspfiySignature(req)) {
      warn("Invalid signature - rejecting webhook");
      return res.status(401).json({ status: false, message: "Invalid signature" });
    }

    const payload = req.body;

    if (!payload || typeof payload !== "object") {
      warn("Invalid or empty payload");
      return res.status(400).json({ status: false, message: "Invalid payload" });
    }

    const event = (payload.event || "").toUpperCase();
    const type  = (payload.data?.type || payload.type || "").toUpperCase();

    log(`Event: "${event}", Type: "${type}"`);

    // The legacy static header does not confirm the amount. Require an independently
    // verified, body-bound attestation from the merchant's trusted payment relay.
    if(!require('../lib/relay')(req,process.env.ASPFIY_RELAY_SECRET))return res.status(503).json({status:false,message:'Payment verification required'});
    let result;
    if(isTransferWebhook(payload))result=await processTransferNotification(payload.data||payload);
    else if(isPaymentWebhook(payload)){
      const state=String(payload.data?.status||payload.status||'').toLowerCase();
      if(!['success','successful','completed'].includes(state))return res.status(422).json({status:false});
      result=await processPayment(payload);
    }else return res.status(422).json({status:false});
    return res.status(result?.success?200:503).json({status:Boolean(result?.success)});
  }catch(err){
    console.error('Payment relay error',err.code||err.name);
    return res.status(503).json({status:false});
  }
});

module.exports = router;
