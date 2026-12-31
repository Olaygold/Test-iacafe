// Retired website shop. Historical operations only.
const express = require('express');
const { pool } = require('../db');
const { types } = require('pg');
const router = express.Router();

// Parse NUMERIC -> float
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));

// Auto-refund PROCESSING orders older than this (ms)
const JF_TIMEOUT_MS = parseInt(process.env.JF_TIMEOUT_MS || '', 10) || (8 * 60 * 1000); // 8 min
// Minimum gap between watchdog retries (ms)
const JF_MIN_RETRY_GAP_MS = parseInt(process.env.JF_MIN_RETRY_GAP_MS || '', 10) || (60 * 1000); // 1 min
function safeMoney(n) {
  const x = Number(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
}
// ---------- WATCHDOG (AUTO TIMEOUT & REFUND) ----------
// Every 60s: refund PROCESSING JO orders older than TTL (and not recently updated)
async function watchdogJossyfey() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const stuck = await client.query(
      `SELECT id, uid, amount
         FROM public.transactions
        WHERE provider='JO'
          AND status='PROCESSING'
          AND now() - created_at > make_interval(secs => $1/1000)
          AND now() - updated_at > make_interval(secs => $2/1000)
        ORDER BY created_at ASC
        LIMIT 100
        FOR UPDATE SKIP LOCKED`,
      [JF_TIMEOUT_MS, JF_MIN_RETRY_GAP_MS]
    );

    for (const row of stuck.rows) {
      try {
        const ures = await client.query('SELECT balance FROM public.users WHERE uid=$1 FOR UPDATE', [row.uid]);
        if (!ures.rows.length) {
          // Mark FAILED with message even if user missing
          await client.query(
            `UPDATE public.transactions
               SET status='FAILED',
                   message=COALESCE(message,'Processing') || ' • Timed out',
                   updated_at=now()
             WHERE id=$1`,
            [row.id]
          );
          continue;
        }
        const curBal = safeMoney(ures.rows[0].balance);
        const newBal = safeMoney(curBal + safeMoney(row.amount));

        await client.query('UPDATE public.users SET balance=$1 WHERE uid=$2', [newBal, row.uid]);
        await client.query(
          `UPDATE public.transactions
             SET status='FAILED',
                 message=COALESCE(message,'Processing') || ' • Timed out',
                 balance_after=$2,
                 updated_at=now()
           WHERE id=$1`,
          [row.id, newBal]
        );
      } catch (e) {
        console.warn('watchdog refund error tx', row.id, e.message);
        // leave for next run
      }
    }

    await client.query('COMMIT');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('watchdogJossyfey error:', e.message);
  } finally {
    client.release();
  }
}

// Run watchdog every 60s
setInterval(watchdogJossyfey, 60 * 1000);

module.exports = router;
