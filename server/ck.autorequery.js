
// server/ck.autorequery.js
const fetch = require("node-fetch");
const cron = require("node-cron");
const { pool } = require("../db");
const qs = require("querystring");

const CK_USER_ID = process.env.CLUBKONNECT_USER_ID;
const CK_API_KEY = process.env.CLUBKONNECT_API_KEY;
const CK_BASE = "https://www.nellobytesystems.com";
const buildUrl = (p, q) => `${CK_BASE}${p}?${qs.stringify(q)}`;
const map = (p) => {
  const c = String(p?.statuscode || "").trim();
  const s = (p?.status || p?.orderstatus || "").toString().toUpperCase();
  if (c === "200" || s === "ORDER_COMPLETED") return "completed";
  if (s === "ORDER_RECEIVED" || s === "ORDER_ONHOLD" || s === "ORDER_PROCESSING") return "pending";
  if (s === "ORDER_CANCELLED") return "cancelled";
  if (s.includes("FAIL")) return "failed";
  return "pending";
};

module.exports = function initCKAutoRequery() {
  pool.query(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS last_ck_check_at TIMESTAMPTZ`).catch(()=>{});

  cron.schedule("*/1 * * * *", async () => {
    if (!CK_USER_ID || !CK_API_KEY) return;
    try {
      const { rows } = await pool.query(
        `SELECT id, uid, request_id, amount
         FROM transactions
         WHERE status='pending'
           AND request_id LIKE 'CK\_%' ESCAPE '\\'
           AND created_at < NOW() - interval '10 minutes'
           AND COALESCE(last_ck_check_at, to_timestamp(0)) < NOW() - interval '5 minutes'
         ORDER BY created_at ASC
         LIMIT 50`
      );
      for (const tx of rows) {
        try {
          const r = await (await fetch(buildUrl("/APIQueryV1.asp", { UserID: CK_USER_ID, APIKey: CK_API_KEY, RequestID: tx.request_id }), { method:"GET", timeout:15000 })).json().catch(()=> ({}));
          const status = map(r);
          if (status === "completed") {
            await pool.query(
              `UPDATE transactions SET status='success', message=$1, last_ck_check_at=NOW() WHERE id=$2`,
              [r.remark || r.orderremark || "ORDER_COMPLETED", tx.id]
            );
          } else if (status === "cancelled" || status === "failed") {
            await pool.query("BEGIN");
            try {
              await pool.query(`UPDATE users SET balance = balance + $1 WHERE uid=$2`, [tx.amount, tx.uid]);
              await pool.query(`UPDATE transactions SET status='failed', message=$1, last_ck_check_at=NOW() WHERE id=$2`,
                [r.remark || r.orderremark || status.toUpperCase(), tx.id]);
              await pool.query("COMMIT");
            } catch (e) { await pool.query("ROLLBACK"); }
          } else {
            await pool.query(
              `UPDATE transactions SET last_ck_check_at=NOW(), message=$1 WHERE id=$2`,
              [r.status || r.orderstatus || "PENDING", tx.id]
            );
          }
        } catch {}
      }
    } catch {}
  });
};
