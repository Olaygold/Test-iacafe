
// /API/controllers/_createOrder.js

const { pool }    = require('../../db');
const { compute } = require('../utils/pricing');
const webhooks    = require('../utils/webhooks');

/* ------------------------------------------------------------------ */
/* INTERNAL LEAK KEYWORDS                                             */
/* Never send these to user webhooks — they expose our internals      */
/* ------------------------------------------------------------------ */
const INTERNAL_LEAK_KEYWORDS = [
  'insufficient balance', 'insufficient fund', 'insufficient funds',
  'low balance', 'low fund', 'low funds', 'low fuel',
  'wallet empty', 'top up', 'top-up', 'topup', 'recharge your',
  'no balance', 'zero balance', 'depleted', 'account balance',
  'api balance', 'reseller balance', 'merchant balance',
];

/* ------------------------------------------------------------------ */
/* FAILURE REASON → CLEAN USER MESSAGE                                */
/* Maps internal reason codes to friendly messages                    */
/* No provider names, no codes, no internal hints                     */
/* ------------------------------------------------------------------ */
const FAILURE_REASON_MESSAGES = {
  // Data / Airtime
  'phone_issue'           : 'This phone number is not eligible for this service.',
  'phone_not_eligible'    : 'This phone number cannot receive this plan.',
  'plan_issue'            : 'This plan is currently unavailable. Please try a different plan.',
  'plan_unavailable'      : 'This plan is currently unavailable. Please try a different plan.',
  'validation'            : 'The request could not be processed. Please check your details.',
  'validation_error'      : 'The request could not be processed. Please check your details.',
  'rate_limited'          : 'Too many requests. Please wait a moment and try again.',
  'service_unavailable'   : 'This service is temporarily unavailable. Please try again later.',

  // Betting
  'customer_not_found'    : 'The betting account ID was not found. Please check and try again.',
  'provider_failed'       : 'The transaction could not be completed. Please try again.',
  'provider_error'        : 'The transaction could not be completed at this time.',
  'provider_declined'     : 'The transaction was declined. Please verify your details.',

  // Electricity / Bills
  'invalid_meter'         : 'The meter number provided is invalid. Please check and try again.',
  'invalid_account'       : 'The account number is invalid. Please check and try again.',
  'meter_not_found'       : 'Meter number not found. Please verify your meter number.',

  // Cable TV
  'invalid_smartcard'     : 'The smartcard number is invalid. Please check and try again.',
  'smartcard_not_found'   : 'Smartcard not found. Please verify your smartcard number.',

  // General
  'failed'                : 'The transaction could not be completed. Please try again.',
  'order_failed'          : 'This order could not be fulfilled. Please try again.',
  'upstream_failed'       : 'The transaction could not be completed at this time.',
  'upstream_phone_issue'  : 'This phone number is not eligible for this service.',
  'upstream_plan_issue'   : 'This plan is currently unavailable. Please try a different plan.',
  'upstream_validation'   : 'The request was invalid. Please check your details.',
  'upstream_rate_limited' : 'Too many requests. Please wait a moment and try again.',
  'upstream_service_unavailable': 'This service is temporarily unavailable.',
  'provider_not_configured'     : 'This service is temporarily unavailable.',
  'upstream_failed'             : 'The transaction could not be completed at this time.',
};

/* ------------------------------------------------------------------ */
/* STATUS → CLEAN USER MESSAGE                                        */
/* ------------------------------------------------------------------ */
const STATUS_MESSAGES = {
  'processing-api' : 'Your transaction is being processed.',
  'completed-api'  : 'Your transaction was completed successfully.',
  'refunded-api'   : 'Your transaction could not be completed. Your wallet has been refunded.',
  'pending'        : 'Your transaction is pending. We will notify you once it is resolved.',
  'failed'         : 'Your transaction failed. Please try again.',
};

/* ------------------------------------------------------------------ */
/* SANITIZE HELPER                                                    */
/* ------------------------------------------------------------------ */
function isInternalLeakMessage(msg) {
  if (!msg) return false;
  const lower = String(msg).toLowerCase();
  return INTERNAL_LEAK_KEYWORDS.some(kw => lower.includes(kw));
}

/**
 * Build a clean user-facing failure message.
 *
 * Priority:
 * 1. Map from known failure_reason → friendly message
 * 2. If provider gave a clean short message → use it (scrubbed)
 * 3. Fall back to generic message
 *
 * NEVER sends:
 * - Internal balance/fund messages
 * - Raw provider codes
 * - Provider names
 * - Internal error codes
 */
function buildCleanFailureMessage(reason, rawProviderMessage) {
  // 1. Check known reason map first
  if (reason && FAILURE_REASON_MESSAGES[reason]) {
    return FAILURE_REASON_MESSAGES[reason];
  }

  // 2. Try prefix match (e.g. "upstream_phone_issue" → "phone_issue")
  if (reason) {
    const stripped = reason.replace(/^upstream_/, '');
    if (FAILURE_REASON_MESSAGES[stripped]) {
      return FAILURE_REASON_MESSAGES[stripped];
    }
  }

  // 3. Try sanitized provider message
  if (rawProviderMessage && !isInternalLeakMessage(rawProviderMessage)) {
    let msg = String(rawProviderMessage).trim();

    // Remove URLs, IPs, emails
    msg = msg.replace(/https?:\/\/\S+/gi, '');
    msg = msg.replace(/www\.\S+/gi, '');
    msg = msg.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '');
    msg = msg.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '');

    // Remove long tokens/codes that look like internal IDs
    msg = msg.replace(/\b[A-Za-z0-9_-]{25,}\b/g, '');

    // Remove camelCase class names (provider class names)
    msg = msg.replace(/\b[A-Z][a-z]+(?:[A-Z][a-z]+)+\b/g, '');

    // Remove domain-like words
    msg = msg.replace(/\b[A-Za-z0-9-]+\.(?:com|net|org|io|co|ng|africa|app)\b/gi, '');

    msg = msg.replace(/\s+/g, ' ').trim();
    msg = msg.replace(/^[\s\-:,.;]+|[\s\-:,.;]+$/g, '');

    if (msg.length >= 10 && msg.length <= 200) {
      // Capitalize first letter
      return msg.charAt(0).toUpperCase() + msg.slice(1);
    }
  }

  // 4. Generic fallback
  return 'The transaction could not be completed. Please try again.';
}

/* ------------------------------------------------------------------ */
/* BUILD WEBHOOK STATUS MESSAGE                                       */
/* ------------------------------------------------------------------ */
function buildWebhookStatusMessage(status, reason, rawProviderMessage) {
  if (status === 'completed-api') {
    return STATUS_MESSAGES['completed-api'];
  }

  if (status === 'processing-api' || status === 'pending') {
    return STATUS_MESSAGES[status] || 'Your transaction is being processed.';
  }

  if (status === 'refunded-api') {
    return buildCleanFailureMessage(reason, rawProviderMessage);
  }

  return STATUS_MESSAGES[status] || 'Transaction status updated.';
}

/* ------------------------------------------------------------------ */
/* Webhook Helper with Event Filtering                                */
/* ------------------------------------------------------------------ */
async function fireWebhook(uid, event, payload) {
  try {
    const { rows } = await pool.query(
      `SELECT webhook_events FROM users WHERE uid = $1`,
      [uid]
    );
    if (!rows[0]) return;

    const enabledEvents = rows[0].webhook_events;

    if (Array.isArray(enabledEvents) && enabledEvents.length > 0) {
      if (!enabledEvents.includes(event)) {
        console.log(`[Webhook] Event "${event}" disabled for user ${uid}`);
        return;
      }
    }

    if (typeof webhooks.queue === 'function') {
      await webhooks.queue(uid, event, payload);
    } else if (typeof webhooks.deliver === 'function') {
      await webhooks.deliver(uid, event, payload);
    }
  } catch (err) {
    console.error(`[Webhook Error] uid=${uid}, event=${event}:`, err.message);
  }
}

/* ------------------------------------------------------------------ */
/* Ledger Helpers                                                     */
/* ------------------------------------------------------------------ */
let txTableColsCache = null;

async function getTransactionsColumns(client) {
  if (txTableColsCache) return txTableColsCache;
  const { rows } = await client.query(
    "SELECT column_name FROM information_schema.columns WHERE table_name='transactions'"
  );
  txTableColsCache = rows.map(r => r.column_name);
  return txTableColsCache;
}

async function syncLedgerStatus(client, { uid, request_id, status, category }) {
  if (!request_id) return;
  const cols = await getTransactionsColumns(client);
  if (!cols.includes('status')) return;

  if (cols.includes('request_id')) {
    await client.query(
      `UPDATE transactions SET status = $1
       WHERE uid = $2 AND request_id = $3 AND type IN ($4,$5)`,
      [status, uid, request_id,category+'_api_debit',category+'_api_credit']
    );
  } else if (cols.includes('transaction_ref')) {
    await client.query(
      `UPDATE transactions SET status = $1
       WHERE uid = $2 AND transaction_ref = $3 AND type IN ($4,$5)`,
      [status, uid, request_id,category+'_api_debit',category+'_api_credit']
    );
  }
}

async function insertLedger(client, {
  uid, category, amount_charged,
  balance_before, balance_after,
  request_id, direction = 'debit',
  status = 'processing-api'
}) {
  const cols = await getTransactionsColumns(client);
  const type = `${category}_api_${direction}`;

  const fields = ['uid', 'type', 'status', 'amount', 'fee', 'balance_before', 'balance_after'];
  const values = [
    uid, type, status,
    Math.abs(Number(amount_charged)),
    0, balance_before, balance_after
  ];

  if (cols.includes('request_id'))      { fields.push('request_id');     values.push(request_id); }
  if (cols.includes('transaction_ref')) { fields.push('transaction_ref'); values.push(request_id); }
  if (cols.includes('created_at'))      { fields.push('created_at');      values.push(new Date()); }

  const placeholders = values.map((_, i) => '$' + (i + 1)).join(',');

  await client.query(
    `INSERT INTO transactions (${fields.join(',')}) VALUES (${placeholders})`,
    values
  );
}

/* ------------------------------------------------------------------ */
/* createOrder                                                        */
/* ------------------------------------------------------------------ */
async function createOrder({
  uid, category, product_name, service_id,
  request_id, baseAmount, customer_id, meta_data,
  variation_id, discountPercent, simulateOnly, centrePlan, centreService=false
}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const dupe = await client.query(
      'SELECT id, created_at FROM api_transactions WHERE uid=$1 AND request_id=$2',
      [uid, request_id]
    );
    if (dupe.rowCount) {
      await client.query('ROLLBACK');
      return {
        duplicate : true,
        order_id  : dupe.rows[0].id,
        created_at: dupe.rows[0].created_at
      };
    }

    const u = await client.query(
      'SELECT balance FROM users WHERE uid=$1 FOR UPDATE',
      [uid]
    );
    if (!u.rows[0]) throw new Error('User not found');
    const balance_before = Number(u.rows[0].balance);

    const priced = await compute({ uid, category, service_id, variation_id, baseAmount });

    const amount = Number(baseAmount);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('Invalid baseAmount');

    let discount = (typeof discountPercent === 'number')
      ? (amount * discountPercent)
      : (Number(priced?.discount) || 0);

    let amount_charged = amount - discount;

    discount       = Number((discount || 0).toFixed(2));
    amount_charged = Number(amount_charged.toFixed(2));

    if (balance_before < amount_charged) {
      await client.query('ROLLBACK');
      return {
        ok: false, insuff: true, error: 'INSUFFICIENT_BALANCE',
        balance_before, amount_charged
      };
    }

    const balance_after = Number((balance_before - amount_charged).toFixed(2));

    if (simulateOnly) {
      await client.query('ROLLBACK');
      return { ok: true, simulated: true, balance_before, discount, amount_charged };
    }

    await client.query(
      'UPDATE users SET balance=$1 WHERE uid=$2',
      [balance_after, uid]
    );

    if(centreService&&category==='airtime')meta_data={...meta_data,fallback_chain_tried:[meta_data.provider]};
    const ins = await client.query(
      `INSERT INTO api_transactions
       (uid, request_id, category, service_id, product_name, status,
        amount, discount, amount_charged,
        initial_balance, final_balance,
        customer_id, meta_data, variation_id)
       VALUES ($1,$2,$3,$4,$5,'processing-api',
               $6,$7,$8,
               $9,$10,$11,$12,$13)
       RETURNING id, created_at`,
      [uid, request_id, category, service_id, product_name,
       amount, discount, amount_charged,
       balance_before, balance_after,
       customer_id, meta_data || {}, variation_id || null]
    );

    await insertLedger(client, {
      uid, category, amount_charged,
      balance_before, balance_after,
      request_id, direction: 'debit',
      status: 'processing-api'
    });

    if(centreService)await require('../../server/settlement/services').reserve(client,{source:'api',service:category,vendor:meta_data.provider,uid,ref:meta_data.provider_request_id,client:request_id,id:ins.rows[0].id,customer:customer_id,serviceId:service_id,variation:variation_id,gross:amount,debit:amount_charged});
    if(centrePlan)await require('../../server/settlement/store').bind(client,{source:'api',plan:centrePlan,id:ins.rows[0].id,uid,client:request_id,ref:meta_data.provider_request_id,phone:customer_id,before:balance_before,after:balance_after,amount:amount_charged});
    await client.query('COMMIT');

    const order_id   = ins.rows[0].id;
    const created_at = ins.rows[0].created_at;

    setImmediate(() => {
      fireWebhook(uid, 'transaction.created', {
        order_id,
        request_id,
        category,
        service_id,
        product_name,
        amount,
        amount_charged,
        discount,
        customer_id,
        variation_id,
        balance_before,
        balance_after,
        status  : 'processing-api',
        message : 'Your transaction has been received and is being processed.',
        meta_data: meta_data || {},
        timestamp: new Date().toISOString()
      });
    });

    return {
      ok: true, order_id, created_at, centreService,
      amount, amount_charged, discount,
      balance_before, balance_after
    };

  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    if (e && e.code === '23505') return { duplicate: true };
    throw e;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ */
/* updateStatus                                                       */
/* ------------------------------------------------------------------ */
async function updateStatus(uid, request_id, status, fields = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if(require('../../server/settlement/store').active()&&(await client.query(`select 1 from ia_settle.jobs where source='api' and uid=$1 and client_ref=$2 and bound is not null`,[uid,request_id])).rowCount){await client.query('ROLLBACK');return null;}
    const { rows } = await client.query(
      `UPDATE api_transactions
       SET status = $1,
           meta_data = COALESCE(meta_data,'{}'::jsonb) || $2::jsonb,
           updated_at = NOW()
       WHERE uid = $3 AND request_id = $4 AND (lower(status) NOT IN ('completed-api','refunded-api','success','completed','refunded','successful') OR (category='electricity' AND lower(status) IN ('completed-api','completed','success','successful') AND $1='completed-api' AND coalesce(meta_data->>'token','')='' AND coalesce($2::jsonb->>'token','')<>''))
       RETURNING id, category, service_id, product_name,
                 amount, amount_charged, discount,
                 customer_id, variation_id,
                 initial_balance, final_balance, meta_data`,
      [status, JSON.stringify(fields || {}), uid, request_id]
    );

    if (!rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }

    await syncLedgerStatus(client, { uid, request_id, status,category:rows[0].category });
    await client.query('COMMIT');

    const txData = rows[0];

    setImmediate(() => {
      // ── Extract failure reason and raw provider message ──────────────
      const failureReason    = fields.reason_code      ||
                               fields.failure_reason   ||
                               fields.refund_reason    || null;

      const rawProviderMsg   = fields.provider_error_message ||
                               fields.provider_message       ||
                               fields.reason_message         || null;

      // ── Build clean user-facing message ──────────────────────────────
      // No provider names, no codes, no internal balance hints
      const cleanMessage = buildWebhookStatusMessage(
        status,
        failureReason,
        rawProviderMsg
      );

      // ── Build webhook payload ─────────────────────────────────────────
      const webhookPayload = {
        order_id       : txData.id,
        request_id,
        status,
        message        : cleanMessage,       // ✅ Clean user message

        category       : txData.category,
        service_id     : txData.service_id,
        product_name   : txData.product_name,
        amount         : Number(txData.amount),
        amount_charged : Number(txData.amount_charged),
        discount       : Number(txData.discount),
        customer_id    : txData.customer_id,
        variation_id   : txData.variation_id,
        initial_balance: Number(txData.initial_balance),
        final_balance  : Number(txData.final_balance),
        timestamp      : new Date().toISOString(),

        // ── Service-specific fields ────────────────────────────────────
        token              : fields.token            || null,
        units              : fields.units            || null,
        customer_name      : fields.customer_name    || fields.name    || null,
        customer_address   : fields.customer_address || fields.address || null,
        band               : fields.band             || null,
        phone_number       : fields.phone_number     || fields.phone   || null,
        network            : fields.network          || null,
        plan               : fields.plan             || null,
        data_balance       : fields.data_balance     || null,
        smartcard_number   : fields.smartcard_number || fields.smartcard || null,
        bouquet            : fields.bouquet          || null,
        subscription_type  : fields.subscription_type|| null,

        // ── Failure info — clean, no internals ────────────────────────
        // We send WHAT went wrong in plain English
        // We do NOT send: provider name, provider code, raw error codes
        failure_reason     : failureReason
          ? (FAILURE_REASON_MESSAGES[failureReason] ||
             FAILURE_REASON_MESSAGES[failureReason?.replace(/^upstream_/, '')] ||
             null)
          : null,

        // ── Processing note (if any) ───────────────────────────────────
        // Only send note for processing/pending — not for failures
        note               : (status === 'processing-api' || status === 'pending')
          ? (fields.note || null)
          : null,

        // ── Provider reference (safe to send — just a ref number) ──────
        provider_reference : fields.provider_reference || fields.reference || null,

        // ── Extra custom fields passed by controller ───────────────────
        extra              : fields.extra || null,
      };

      // ── Remove null values for clean payload ──────────────────────────
      const cleanPayload = Object.fromEntries(
        Object.entries(webhookPayload).filter(([_, v]) => v !== null && v !== undefined)
      );

      fireWebhook(uid, 'transaction.status_changed', cleanPayload);
    });

    return txData;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ */
/* refund                                                             */
/* ------------------------------------------------------------------ */
async function refund(uid, request_id, reason = 'refund', extraMeta = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const tRes = await client.query(
      `SELECT id, status, amount_charged, category, service_id, product_name,
              initial_balance, final_balance, customer_id, variation_id, meta_data
       FROM api_transactions
       WHERE uid = $1 AND request_id = $2
       FOR UPDATE`,
      [uid, request_id]
    );

    if (!tRes.rowCount) {
      await client.query('ROLLBACK');
      return { ok: false, not_found: true };
    }

    const tx = tRes.rows[0];

    if (tx.status === 'refunded-api') {
      await client.query('ROLLBACK');
      return { ok: true, already_refunded: true, order_id: tx.id };
    }
    if (tx.status === 'completed-api') {
      await client.query('ROLLBACK');
      return { ok: false, invalid_state: true, order_id: tx.id, status: tx.status };
    }

    await require('../../server/settlement/store').checkDebit(client,uid,request_id,tx);
    const u = await client.query(
      'SELECT balance FROM users WHERE uid=$1 FOR UPDATE',
      [uid]
    );
    if (!u.rows[0]) throw new Error('User not found');

    const bal_before    = Number(u.rows[0].balance);
    const refund_amount = Number(tx.amount_charged);
    const bal_after     = Number((bal_before + refund_amount).toFixed(2));

    await client.query(
      'UPDATE users SET balance=$1 WHERE uid=$2',
      [bal_after, uid]
    );

    await client.query(
      `UPDATE api_transactions
       SET status = 'refunded-api',
           meta_data = COALESCE(meta_data,'{}'::jsonb) || $1::jsonb,
           updated_at = NOW()
       WHERE id = $2 AND uid=$3 AND request_id=$4`,
      [JSON.stringify({ refund_reason: reason, ...extraMeta }), tx.id,uid,request_id]
    );

    await insertLedger(client, {
      uid, category: tx.category,
      amount_charged: refund_amount,
      balance_before: bal_before,
      balance_after : bal_after,
      request_id, direction: 'credit',
      status: 'refunded-api'
    });

    await syncLedgerStatus(client, { uid, request_id, category:tx.category,status: 'refunded-api' });

    await client.query('COMMIT');

    setImmediate(() => {
      // ── Extract failure reason and raw provider message ────────────
      const rawProviderMsg = extraMeta.provider_error_message ||
                             extraMeta.provider_message       || null;

      // ── Build clean user-facing message ───────────────────────────
      // If it's a service_unavailable (internal balance issue) → generic message
      // If it's a real failure → friendly reason message
      const cleanMessage = buildCleanFailureMessage(reason, rawProviderMsg);

      // ── Failure reason in plain English ───────────────────────────
      const cleanFailureReason = FAILURE_REASON_MESSAGES[reason] ||
        FAILURE_REASON_MESSAGES[reason?.replace(/^upstream_/, '')] ||
        null;

      fireWebhook(uid, 'transaction.status_changed', {
        order_id        : tx.id,
        request_id,
        status          : 'refunded-api',
        message         : cleanMessage,        // ✅ Clean user message
        refunded        : true,
        refunded_amount : refund_amount,

        category        : tx.category,
        service_id      : tx.service_id,
        product_name    : tx.product_name,
        amount          : Number(tx.amount_charged),
        amount_charged  : refund_amount,
        customer_id     : tx.customer_id,
        variation_id    : tx.variation_id,

        // ── Failure reason in plain English ─────────────────────────
        // e.g. "This phone number is not eligible for this service."
        // NOT: "INVALID_PHONE_ERR_404" or "upstream_phone_issue"
        failure_reason  : cleanFailureReason,

        // ── Balance info ─────────────────────────────────────────────
        balance_before_refund: bal_before,
        balance_after_refund : bal_after,

        // ── Provider reference only (safe) ───────────────────────────
        // We do NOT send: provider name, error codes, raw messages
        provider_reference: extraMeta.provider_reference ||
                            extraMeta.reference          ||
                            tx.meta_data?.provider_reference || null,

        timestamp: new Date().toISOString()
      });
    });

    return { ok: true, order_id: tx.id, refunded: true };

  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

/* ══════════════════════════════════════════════════════════════════ */
/* partialRefund                                                      */
/* ══════════════════════════════════════════════════════════════════ */
async function partialRefund(uid, request_id, refund_amount, reason = 'partial_delivery', extraMeta = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const refundAmt = Number(refund_amount);
    if (!Number.isFinite(refundAmt) || refundAmt <= 0) {
      await client.query('ROLLBACK');
      return { ok: false, invalid_amount: true };
    }

    const tRes = await client.query(
      `SELECT id, status, amount_charged, category, service_id, product_name,
              initial_balance, final_balance, customer_id, variation_id, meta_data
       FROM api_transactions
       WHERE uid = $1 AND request_id = $2
       FOR UPDATE`,
      [uid, request_id]
    );

    if (!tRes.rowCount) {
      await client.query('ROLLBACK');
      return { ok: false, not_found: true };
    }

    const tx = tRes.rows[0];

    if (tx.status === 'refunded-api') {
      await client.query('ROLLBACK');
      return { ok: false, already_refunded: true, order_id: tx.id };
    }

    if (tx.meta_data?.partial_refund) {
      await client.query('ROLLBACK');
      return { ok: true, already_partial_refunded: true, order_id: tx.id };
    }

    const amountCharged = Number(tx.amount_charged);
    if (refundAmt > amountCharged) {
      await client.query('ROLLBACK');
      return { ok: false, invalid_amount: true, reason: 'refund exceeds amount_charged' };
    }

    await require('../../server/settlement/store').checkDebit(client,uid,request_id,tx);
    const u = await client.query(
      'SELECT balance FROM users WHERE uid=$1 FOR UPDATE',
      [uid]
    );
    if (!u.rows[0]) throw new Error('User not found');

    const bal_before = Number(u.rows[0].balance);
    const bal_after  = Number((bal_before + refundAmt).toFixed(2));

    await client.query(
      'UPDATE users SET balance=$1 WHERE uid=$2',
      [bal_after, uid]
    );

    const partialMeta = {
      partial_refund: {
        amount        : refundAmt,
        reason,
        balance_before: bal_before,
        balance_after : bal_after,
        at            : new Date().toISOString(),
        ...extraMeta
      }
    };

    await client.query(
      `UPDATE api_transactions
       SET status = 'completed-api',
           meta_data = COALESCE(meta_data,'{}'::jsonb) || $1::jsonb,
           updated_at = NOW()
       WHERE id = $2 AND uid=$3 AND request_id=$4`,
      [JSON.stringify(partialMeta), tx.id,uid,request_id]
    );

    await insertLedger(client, {
      uid,
      category      : tx.category,
      amount_charged: refundAmt,
      balance_before: bal_before,
      balance_after : bal_after,
      request_id,
      direction     : 'credit',
      status        : 'completed-api'
    });

    await syncLedgerStatus(client, { uid, request_id, category:tx.category,status: 'completed-api' });

    await client.query('COMMIT');

    setImmediate(() => {
      fireWebhook(uid, 'transaction.status_changed', {
        order_id        : tx.id,
        request_id,
        status          : 'completed-api',

        // ✅ Clean message — no internals
        message         : 'Your order was partially completed. A partial refund has been applied to your wallet.',

        category        : tx.category,
        service_id      : tx.service_id,
        product_name    : tx.product_name,
        amount          : Number(tx.amount_charged),
        amount_charged  : amountCharged,
        customer_id     : tx.customer_id,
        variation_id    : tx.variation_id,

        // ── Partial refund info ──────────────────────────────────────
        partial                : true,
        partial_refund_reason  : 'Some units could not be delivered. A partial refund has been applied.',
        partial_refunded_amount: refundAmt,
        delivered              : extraMeta.delivered ?? null,
        remains                : extraMeta.remains   ?? null,
        quantity               : extraMeta.quantity  ?? null,
        balance_before_refund  : bal_before,
        balance_after_refund   : bal_after,

        // ── Provider reference only ──────────────────────────────────
        provider_reference: extraMeta.provider_reference ||
                            extraMeta.reference          || null,

        timestamp: new Date().toISOString()
      });
    });

    return {
      ok              : true,
      order_id        : tx.id,
      partial_refunded: true,
      refunded_amount : refundAmt,
      balance_before  : bal_before,
      balance_after   : bal_after
    };

  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { createOrder, updateStatus, refund, partialRefund };
