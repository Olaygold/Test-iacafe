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
const AES_KEY = crypto
  .createHash('sha256')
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
const sign = (secret, ts, raw) =>
  crypto
    .createHmac('sha256', secret)
    .update(ts + '.' + raw)
    .digest('hex');
const computeNextAttempt = (attempts) => {
  const sec = Math.min(
    WEBHOOK_MAX_BACKOFF_SEC,
    Math.floor(WEBHOOK_BASE_BACKOFF_SEC * Math.pow(2, attempts)),
  );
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
async function getActiveEndpoints(uid, endpointId, eventType) {
  try {
    const { rows } = await pool.query(
      `SELECT url,secret_enc FROM public.user_webhooks WHERE uid=$1 AND active=TRUE AND ($2::bigint IS NULL OR id=$2) AND (events IS NULL OR cardinality(events)=0 OR $3=ANY(events) OR '*'=ANY(events))`,
      [uid, endpointId, eventType],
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
    data: data,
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
        'X-VTU-Delivery': deliveryId,
      },
      body: raw,
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

// Deliver to all endpoints for a user
async function deliverToAll(uid, event_type, payload, endpointId = null) {
  await ensureFetch();
  const endpoints = await getActiveEndpoints(uid, endpointId, event_type);
  if (!endpoints.length) return endpointId == null; // No endpoints = success (nothing to do)

  const results = await Promise.all(
    endpoints.map((ep) => postToEndpoint(ep.url, ep.secret_enc, event_type, payload)),
  );
  return results.every(Boolean);
}

// Enqueue for retry
async function enqueuePayload(uid, event_type, payload, firstAttemptAt = new Date()) {
  try {
    await pool.query(
      `INSERT INTO webhook_outbox (uid, event, payload, attempts, status, next_attempt_at, created_at, updated_at)
       VALUES ($1,$2,$3::jsonb,0,'queued',$4,NOW(),NOW())`,
      [uid, event_type, payload, firstAttemptAt],
    );
    return true;
  } catch (e) {
    if (e && e.code === '42P01') {
      // Outbox table missing, try direct fire and forget
      try {
        await deliverToAll(uid, event_type, payload);
      } catch (_) {}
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
      try {
        await enqueuePayload(uid, event_type, payload);
      } catch (_) {}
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
// One claim at a time. Do not take over legacy in-flight deliveries with unknown lease ownership.
async function drain(limit = 50) {
  let deliveredCount = 0;
  const seconds = Math.max(90, Math.ceil(WEBHOOK_TIMEOUT_MS / 1000) + 60);
  for (let n = 0; n < Math.min(50, Math.max(0, Number(limit) || 0)); n++) {
    const lease = 'ia02:' + crypto.randomUUID();
    const {
      rows: [job],
    } = await pool.query(
      `with pick as (
      select id from public.webhook_outbox where next_attempt_at<=now() and
        ((status='queued' and delivery_lease is null) or (status='delivering' and delivery_lease like 'ia02:%'))
      order by next_attempt_at,id limit 1 for update skip locked)
      update public.webhook_outbox o set status='delivering',delivery_lease=$1,
        updated_at=now(),next_attempt_at=now()+$2::integer*interval '1 second'
      from pick where o.id=pick.id returning o.id,o.uid,o.payload,o.event,o.endpoint_id,o.attempts`,
      [lease, seconds],
    );
    if (!job) break;
    let ok = false;
    try {
      ok = await deliverToAll(job.uid, job.event, job.payload, job.endpoint_id);
    } catch {}
    const attempts = Number(job.attempts) + Number(!ok);
    const status = ok ? 'delivered' : attempts >= WEBHOOK_MAX_ATTEMPTS ? 'dead' : 'queued';
    const saved = await pool.query(
      `update public.webhook_outbox set attempts=$1,status=$2,next_attempt_at=$3,updated_at=now(),delivery_lease=null where id=$4 and delivery_lease=$5 and status='delivering'`,
      [attempts, status, ok ? new Date() : computeNextAttempt(attempts), job.id, lease],
    );
    if (ok && saved.rowCount === 1) deliveredCount++;
  }
  return deliveredCount;
}

module.exports = { deliver, queue, drain };
