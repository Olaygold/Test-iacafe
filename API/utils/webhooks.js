
// /API/utils/webhooks.js
const crypto = require('crypto');
const { pool } = require('../../db');

// Node 18+ has global fetch, otherwise dynamic import
let f = globalThis.fetch;

// Config from ENV
const WEBHOOK_TIMEOUT_MS = Number(process.env.WEBHOOK_TIMEOUT_MS || 5000);
const WEBHOOK_MAX_ATTEMPTS = Number(process.env.WEBHOOK_MAX_ATTEMPTS || 12);
const WEBHOOK_BASE_BACKOFF_SEC = Number(process.env.WEBHOOK_BASE_BACKOFF_SEC || 2);
const WEBHOOK_MAX_BACKOFF_SEC = Number(process.env.WEBHOOK_MAX_BACKOFF_SEC || 3600);

// AES Key for encrypting secrets
const AES_KEY = crypto.createHash('sha256')
  .update(process.env.SESSION_SECRET || 'IA_CAFE_SECRET_KEY')
  .digest();

// Decrypt stored secret
function decrypt(enc) {
  try {
    const [ivHex, tagHex, dataHex] = String(enc || '').split(':');
    if (!ivHex || !tagHex || !dataHex) throw new Error('invalid_format');
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const data = Buffer.from(dataHex, 'hex');
    const dec = crypto.createDecipheriv('aes-256-gcm', AES_KEY, iv);
    dec.setAuthTag(tag);
    return Buffer.concat([dec.update(data), dec.final()]).toString('utf8');
  } catch (e) {
    throw new Error('decryption_failed');
  }
}

// Utils
const randId = (prefix, bytes = 8) => `${prefix}${crypto.randomBytes(bytes).toString('hex')}`;
const sign = (secret, ts, raw) => crypto.createHmac('sha256', secret).update(ts + '.' + raw).digest('hex');
const computeNextAttempt = (attempts) => {
  const sec = Math.min(WEBHOOK_MAX_BACKOFF_SEC, Math.floor(WEBHOOK_BASE_BACKOFF_SEC * Math.pow(2, attempts)));
  return new Date(Date.now() + sec * 1000);
};

async function ensureFetch() {
  if (typeof f !== 'function') {
    const m = await import('node-fetch');
    f = m.default;
  }
}

async function fetchWithTimeout(url, options, timeout = WEBHOOK_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await f(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Get all active webhook endpoints for a user
async function getActiveEndpoints(uid) {
  try {
    const { rows } = await pool.query(
      'SELECT url, secret_enc FROM user_webhooks WHERE uid=$1 AND active=TRUE',
      [uid]
    );
    return rows || [];
  } catch (e) {
    if (e && e.code === '42P01') return []; // Table missing
    throw e;
  }
}

// Build standard payload
function buildPayload(event_type, data, fixedId) {
  return {
    id: fixedId || 'evt_' + crypto.randomBytes(6).toString('hex'),
    type: event_type,
    created_at: new Date().toISOString(),
    data: data
  };
}

// Post to a single endpoint
async function postToEndpoint(url, secret_enc, event_type, payload) {
  let secret;
  try {
    secret = decrypt(secret_enc);
  } catch (_) {
    return false; // Bad secret
  }

  const raw = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = sign(secret, ts, raw);
  const deliveryId = randId('dlv_', 8);

  try {
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-VTU-Signature': sig,
        'X-VTU-Timestamp': ts,
        'X-VTU-Event': event_type,
        'X-VTU-Delivery': deliveryId
      },
      body: raw
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

// Deliver to all endpoints for a user
async function deliverToAll(uid, event_type, payload) {
  await ensureFetch();
  const endpoints = await getActiveEndpoints(uid);
  if (!endpoints.length) return true; // No endpoints = success (nothing to do)

  const results = await Promise.all(
    endpoints.map(ep => postToEndpoint(ep.url, ep.secret_enc, event_type, payload))
  );
  return results.every(Boolean);
}

// Enqueue for retry
async function enqueuePayload(uid, event_type, payload, firstAttemptAt = new Date()) {
  try {
    await pool.query(
      `INSERT INTO webhook_outbox (uid, event, payload, attempts, status, next_attempt_at, created_at, updated_at)
       VALUES ($1,$2,$3::jsonb,0,'queued',$4,NOW(),NOW())`,
      [uid, event_type, payload, firstAttemptAt]
    );
    return true;
  } catch (e) {
    if (e && e.code === '42P01') {
      // Outbox table missing, try direct fire and forget
      try { await deliverToAll(uid, event_type, payload); } catch (_) {}
      return false;
    }
    throw e;
  }
}

/**
 * PUBLIC: deliver
 * Fire immediately, if fails, enqueue for retry.
 * Non-blocking.
 */
async function deliver(uid, event_type, data) {
  const payload = buildPayload(event_type, data);
  
  // Fire and forget
  (async () => {
    try {
      const ok = await deliverToAll(uid, event_type, payload);
      if (!ok) {
        await enqueuePayload(uid, event_type, payload);
      }
    } catch (_) {
      try { await enqueuePayload(uid, event_type, payload); } catch (_) {}
    }
  })().catch(() => {});
}

/**
 * PUBLIC: queue
 * Skip immediate delivery, just enqueue.
 */
async function queue(uid, event_type, data) {
  const payload = buildPayload(event_type, data);
  await enqueuePayload(uid, event_type, payload);
}

/**
 * PUBLIC: drain
 * Worker function to process retries.
 * Call this periodically (e.g., every 5 seconds).
 */
async function drain(limit = 50) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const { rows: jobs } = await client.query(
      `SELECT id, uid, event, payload, attempts
         FROM webhook_outbox
        WHERE status IN ('queued','delivering')
          AND next_attempt_at <= NOW()
        ORDER BY next_attempt_at
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [limit]
    );

    if (!jobs.length) {
      await client.query('COMMIT');
      return 0;
    }

    const ids = jobs.map(j => j.id);
    await client.query(
      `UPDATE webhook_outbox SET status='delivering', updated_at=NOW() WHERE id = ANY($1::bigint[])`,
      [ids]
    );
    await client.query('COMMIT');

    let deliveredCount = 0;
    for (const job of jobs) {
      let ok = false;
      try {
        ok = await deliverToAll(job.uid, job.event, job.payload);
      } catch (_) { ok = false; }

      if (ok) {
        await pool.query(
          `UPDATE webhook_outbox SET status='delivered', updated_at=NOW() WHERE id=$1`,
          [job.id]
        );
        deliveredCount++;
      } else {
        const attempts = Number(job.attempts) + 1;
        const status = attempts >= WEBHOOK_MAX_ATTEMPTS ? 'dead' : 'queued';
        const nextAttempt = computeNextAttempt(attempts);
        await pool.query(
          `UPDATE webhook_outbox SET attempts=$1, status=$2, next_attempt_at=$3, updated_at=NOW() WHERE id=$4`,
          [attempts, status, nextAttempt, job.id]
        );
      }
    }

    return deliveredCount;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    if (e && e.code === '42P01') return 0;
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { deliver, queue, drain };
