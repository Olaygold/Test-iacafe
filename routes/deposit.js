
// routes/deposit.js
// Mount BEFORE any JSON/body parsers in server.js:
//   app.set('trust proxy', true); // important for real client IP through proxies
//   const webhookPath = `/api/deposit/${process.env.PLUZZPAY_WEBHOOK_TOKEN}`;
//   app.use(webhookPath, express.raw({ type: '*/*' }), require('./routes/deposit'));

const express = require("express");
const crypto = require("crypto");
const ipaddr = require("ipaddr.js");
const util = require("util");
const { pool } = require("../db");

const router = express.Router();

/* ---------------- Config ---------------- */
const API_KEY = process.env.PLUZZPAY || ""; // HMAC secret from PluzzPay (keep this env name)
const EXTRA_PCT = Number(process.env.PLUZZPAY_FEE_BUMP || 0.001);
const FRESH_WINDOW_SEC = Number(process.env.PLUZZPAY_FRESH_WINDOW_SEC || 86400); // 24h freshness window
const ALLOWED_IPS = (process.env.PLUZZPAY_ALLOWED_IPS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const IP_BLOCK_MODE = (process.env.PLUZZPAY_IP_BLOCK_MODE || "hard").toLowerCase(); // 'hard' | 'soft'
// If true: when signature is missing/invalid BUT IP is allowed, process anyway (IP-trust fallback).
const TRUST_IP_ONLY = String(process.env.PLUZZPAY_TRUST_IP_ONLY || "true").toLowerCase() === "true";
// Optional: strict User-Agent allow (regex). Example: ^PluzzPay-Webhook
const UA_REGEX = process.env.PLUZZPAY_UA_REGEX ? new RegExp(process.env.PLUZZPAY_UA_REGEX) : null;

// Debug logging (OFF by default; set PLUZZPAY_DEBUG=true to enable)
const DEBUG = String(process.env.PLUZZPAY_DEBUG || "false").toLowerCase() === "true";

const ALLOWED_EVENTS = new Set([
  "paga.payment.received",
  "nomba.payment.received",
  "bell_mfb.payment.received",
  "bank_transfer.completed",
  "bank_transfer.failed",
]);

/* ---------------- Helpers ---------------- */
const dbg = (...a) => { if (DEBUG) console.log("[PLUZZPAY_DEBUG]", ...a); };
const safeNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const normalizeAcc = (s) => String(s || "").replace(/\D/g, "");
const inspect = (o) => util.inspect(o, { depth: 6, colors: false, breakLength: 140 });
const maskHex = (h, keep = 8) =>
  typeof h === "string" && h.length > keep * 2 ? `${h.slice(0, keep)}...${h.slice(-keep)}` : (h || "");

/* ------- IP allowlist -------- */
function extractClientIp(req) {
  const rawIp =
    req.headers["cf-connecting-ip"] ||
    req.headers["x-real-ip"] ||
    (Array.isArray(req.headers["x-forwarded-for"])
      ? req.headers["x-forwarded-for"][0]
      : (req.headers["x-forwarded-for"] || "").split(",")[0].trim()) ||
    req.ip;

  try {
    let addr = ipaddr.parse(rawIp);
    if (addr.kind() === "ipv6" && addr.isIPv4MappedAddress()) {
      addr = addr.toIPv4Address();
    }
    return addr.toString();
  } catch {
    return rawIp || "";
  }
}

function ipAllowed(ip) {
  if (ALLOWED_IPS.length === 0) return true; // no allowlist configured -> allow (HMAC still enforced)
  let addr;
  try {
    addr = ipaddr.parse(ip);
    if (addr.kind() === "ipv6" && addr.isIPv4MappedAddress()) {
      addr = addr.toIPv4Address();
    }
  } catch {
    return false;
  }

  for (const entry of ALLOWED_IPS) {
    try {
      if (entry.includes("/")) {
        const range = ipaddr.parseCIDR(entry);
        if (addr.match(range)) return true;
      } else {
        let allowAddr = ipaddr.parse(entry);
        if (allowAddr.kind() === "ipv6" && allowAddr.isIPv4MappedAddress()) {
          allowAddr = allowAddr.toIPv4Address();
        }
        if (addr.toString() === allowAddr.toString()) return true;
      }
    } catch {
      // skip malformed entries
    }
  }
  return false;
}

/* ------- Signature verify (raw + canonical JSON) ------- */
function hmacHex(secret, buf) {
  return crypto.createHmac("sha256", Buffer.from(secret, "utf8")).update(buf).digest("hex");
}

function verifyBothWays(sigHeader, rawBuf) {
  if (!API_KEY) return { ok: false, rawOk: false, canonOk: false, expRaw: "", expCanon: "" };
  if (!Buffer.isBuffer(rawBuf)) return { ok: false, rawOk: false, canonOk: false, expRaw: "", expCanon: "" };

  const hdr = (sigHeader || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hdr)) return { ok: false, rawOk: false, canonOk: false, expRaw: "", expCanon: "" };

  const expRaw = hmacHex(API_KEY, rawBuf);
  const rawOk = crypto.timingSafeEqual(Buffer.from(hdr, "hex"), Buffer.from(expRaw, "hex"));

  let expCanon = "";
  let canonOk = false;
  try {
    const obj = JSON.parse(rawBuf.toString("utf8"));
    const canonical = JSON.stringify(obj);
    expCanon = hmacHex(API_KEY, Buffer.from(canonical, "utf8"));
    canonOk = crypto.timingSafeEqual(Buffer.from(hdr, "hex"), Buffer.from(expCanon, "hex"));
  } catch {
    // ignore
  }

  return { ok: rawOk || canonOk, rawOk, canonOk, expRaw, expCanon };
}

// Signature can come in different headers (provider/infrastructure variations)
const ALT_SIG_HEADERS = [
  "x-pluzzpay-verification",
  "x-pluzzpay-signature",
  "x-pluzzpay-hmac",
  "x-webhook-signature",
  "x-signature",
  "pluzzpay-signature",
];
function getSignatureFromReq(req) {
  for (const h of ALT_SIG_HEADERS) {
    const v = req.get(h);
    if (v) return v;
  }
  // Optional query fallbacks (avoid using in prod; included only to help certain proxies)
  return req.query.signature || req.query.sig || req.query.hmac || "";
}

/* ------- Freshness window ------- */
function isFresh(tsMaybe) {
  const ts = Number(tsMaybe);
  if (!Number.isFinite(ts)) return true;
  const now = Math.floor(Date.now() / 1000);
  const ok = Math.abs(now - ts) <= FRESH_WINDOW_SEC;
  dbg("fresh-check:", { ok, ts, now, windowSec: FRESH_WINDOW_SEC });
  return ok;
}

/* ------- Net deposit calculation ------- */
async function computeNet(event) {
  const et = (event.event_type || event.event || "").toLowerCase();
  const d = event.data || event;

  // Prefer settled_amount from provider
  if (d.settled_amount != null) return safeNum(d.settled_amount);

  const paid = safeNum(d.amount_paid ?? event.amount_paid ?? d.amount ?? event.amount);

  // Use explicit fee fields if present
  const sf = safeNum(d.service_fee ?? 0);
  const sd = safeNum(d.stamp_duty ?? 0);
  if (sf || sd) return Math.max(0, paid - sf - sd);

  const prices=(await require('../server/rate-book').book()).rates;
  if (et.startsWith("bell_mfb")) return Math.max(0, paid - prices.web_bell);
  if (et.startsWith("paga")) return Math.max(0, paid - paid * (prices.web_paga/100));
  if (et.startsWith("nomba")) return Math.max(0, paid - paid * (prices.web_nomba/100));
  return paid;
}

/* ------- Event processor ------- */
async function processEvent(event) {
  const et = (event.event_type || event.event || "").toLowerCase();
  const d = event.data || event;

  dbg("processEvent -> type:", et);

  if (!isFresh(d.timestamp ?? event.timestamp)) { dbg("drop: stale ts"); return; }
  if (!ALLOWED_EVENTS.has(et)) { dbg("drop: unhandled type", et); return; }

  // Deposits
  if (et === "paga.payment.received" || et === "nomba.payment.received" || et === "bell_mfb.payment.received") {
    const acc = normalizeAcc(d.account_number ?? event.account_number);
    const ref = d.transaction_reference || event.transaction_reference || d.reference || event.reference;
    const paid = safeNum(d.amount_paid ?? event.amount_paid ?? d.amount ?? event.amount);

    if (!acc || !ref || !paid) { console.warn("[PluzzPay] deposit missing fields"); return; }

    const net = await computeNet(event);
    const fee = Math.max(0, paid - net);

    // Find VA owner (store VA as TEXT to keep leading zeros)
    const va = await pool.query("SELECT uid FROM virtual_accounts_legacy WHERE account_number=$1 LIMIT 1", [acc]);
    if (!va.rows.length) { console.warn("[PluzzPay] no VA user for", acc); return; }
    const uid = va.rows[0].uid;

    // Idempotency
    const dup = await pool.query(
      "SELECT 1 FROM transactions WHERE type='deposit' AND transaction_ref=$1 LIMIT 1",
      [ref]
    );
    if (dup.rows.length) { dbg("drop: duplicate ref", ref); return; }

    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const u = await c.query("SELECT balance FROM users WHERE uid=$1 FOR UPDATE", [uid]);
      if (!u.rows.length) { await c.query("ROLLBACK"); return; }

      const before = safeNum(u.rows[0].balance);
      const after = +(before + net).toFixed(2);

      await c.query("UPDATE users SET balance=$1 WHERE uid=$2", [after, uid]);

      const reqId = `DEP_${uid}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
      await c.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee, net_amount, balance_before, balance_after, transaction_ref, message, created_at)
         VALUES ($1,$2,'deposit','success',$3,$4,$5,$6,$7,$8,$9,NOW())`,
        [reqId, uid, paid, fee, net, before, after, ref, "Wallet deposit"]
      );

      await c.query("COMMIT");
      console.log(`✅ Deposit credited | uid=${uid} paid=${paid} net=${net} ref=${ref} before=${before} after=${after}`);
    } catch (e) {
      try { await c.query("ROLLBACK"); } catch {}
      console.error("deposit db error:", e);
    } finally {
      c.release();
    }
    return;
  }

  // Withdrawals finalization (from webhook)
  if (et === "bank_transfer.completed" || et === "bank_transfer.failed") {
    const ref = d.transaction_reference || event.transaction_reference || d.reference || event.reference;
    if (!ref) { dbg("drop: missing withdrawal ref"); return; }

    const c = await pool.connect();
    try {
      await c.query("BEGIN");

      const t = await c.query(
        `SELECT id, uid, status, amount, fee,balance_before,balance_after
         FROM transactions
         WHERE type='withdrawal' AND (transaction_ref=$1 OR request_id=$1)
         FOR UPDATE`,
        [ref]
      );

      if (!t.rows.length) { await c.query("COMMIT"); console.warn("[PluzzPay] no local withdrawal for ref:", ref); return; }

      const tx = t.rows[0];
      const cur = (tx.status || "").toLowerCase();

      if(t.rowCount!==1||!require('../server/settlement/store').withdrawal(tx)){await c.query('ROLLBACK');return}
      if (et === "bank_transfer.completed") {
        if (cur !== "success") {
          await c.query(
            `UPDATE transactions
             SET status='success', message='Transfer completed'
             WHERE id=$1`,
            [tx.id]
          );
        }
        await c.query("COMMIT");
        console.log(`✅ Withdrawal success | uid=${tx.uid} ref=${ref}`);
        return;
      }

      // failed
      if (cur !== "failed") {
        const refund = +(safeNum(tx.amount) + safeNum(tx.fee)).toFixed(2);
        await c.query(`UPDATE users SET balance = COALESCE(balance,0) + $1 WHERE uid=$2`, [refund, tx.uid]);
        await c.query(
          `UPDATE transactions
           SET status='failed', message='Transfer failed — refunded to wallet'
           WHERE id=$1`,
          [tx.id]
        );
      }
      await c.query("COMMIT");
      console.log(`↩️ Withdrawal failed + refunded | uid=${tx.uid} ref=${ref}`);
    } catch (e) {
      try { await c.query("ROLLBACK"); } catch {}
      console.error("withdrawal db error:", e);
    } finally {
      c.release();
    }
  }
}

/* ---------------- Public GET (browser) ---------------- */
router.get("/", (req, res) => {
  res.status(200).type("application/json").send('{"status":false,"message":"Empty input"}');
});

/* ---------------- Main webhook ---------------- */
router.post("/", async (req, res) => {
  // 1) IP allowlist first (hard block by default for max security)
  const ip = extractClientIp(req);
  const allowed = ipAllowed(ip);
  dbg("IP check:", { ip, allowed, mode: IP_BLOCK_MODE, list: ALLOWED_IPS });
  if (!allowed) {
    if (IP_BLOCK_MODE === "hard") return res.status(403).json({ error: "Forbidden" });
    return res.status(200).json({ received: true }); // soft-drop
  }

  // 1.1) Optional User-Agent allow
  if (UA_REGEX) {
    const ua = req.get("user-agent") || "";
    if (!UA_REGEX.test(ua)) {
      dbg("drop: UA not allowed", ua);
      if (IP_BLOCK_MODE === "hard") return res.status(403).json({ error: "Forbidden" });
      return res.status(200).json({ received: true });
    }
  }

  try {
    // 2) Raw body (exact bytes)
    const raw = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body || {}), "utf8");

    dbg("hit", { isBuffer: Buffer.isBuffer(req.body), len: raw.length, ct: req.get("content-type") });

    if (!raw || raw.length === 0) {
      return res.status(200).type("application/json").send('{"status":false,"message":"Empty input"}');
    }

    // 3) Signature verification (try first)
    const sigHeader = getSignatureFromReq(req);
    const det = verifyBothWays(sigHeader, raw);
    dbg("sig", {
      header: maskHex(sigHeader),
      match: { raw: det.rawOk, canonical: det.canonOk, any: det.ok },
      expected_raw: maskHex(det.expRaw),
      expected_canonical: maskHex(det.expCanon),
      keySet: !!API_KEY,
    });

    // If signature invalid/missing AND IP-only fallback is disabled → ignore
    if (!det.ok && !TRUST_IP_ONLY) {
      return res.status(200).json({ received: true });
    }

    // If signature invalid/missing BUT TRUST_IP_ONLY=true and IP allowed → proceed
    if (!det.ok && TRUST_IP_ONLY && allowed) {
      console.warn("[PluzzPay] signature missing/invalid; proceeding via IP allowlist fallback (TRUST_IP_ONLY)");
    }

    // 4) Parse JSON
    let event;
    try {
      event = JSON.parse(raw.toString("utf8"));
    } catch (e) {
      console.error("bad JSON:", e.message);
      return res.status(200).json({ received: true });
    }

    // 5) Freshness
    const ts = event?.data?.timestamp ?? event?.timestamp;
    if (!isFresh(ts)) {
      return res.status(200).json({ received: true });
    }

    // 6) ACK fast; process async
    res.status(200).json({ received: true });

    setImmediate(async () => {
      try {
        await processEvent(event);
        dbg("processEvent done");
      } catch (err) {
        console.error("processEvent error:", err);
      }
    });
  } catch (err) {
    console.error("webhook handler error:", err);
    return res.status(200).json({ received: true });
  }
});

module.exports = router;
