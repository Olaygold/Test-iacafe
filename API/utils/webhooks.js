// /API/utils/webhooks.js
const crypto = require('crypto');
const { pool } = require('../../db');

const transport = require('../../lib/delivery');
const WEBHOOK_MAX_ATTEMPTS = Number(process.env.WEBHOOK_MAX_ATTEMPTS || 12);
const WEBHOOK_BASE_BACKOFF_SEC = Number(process.env.WEBHOOK_BASE_BACKOFF_SEC || 2);
const WEBHOOK_MAX_BACKOFF_SEC = Number(process.env.WEBHOOK_MAX_BACKOFF_SEC || 3600);

// AES Key for encrypting secrets
const AES_KEY = require('../../lib/webhookKey');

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
    const res = await transport.send(
      url,
      {
        'Content-Type': 'application/json',
        'X-VTU-Signature': sig,
        'X-VTU-Timestamp': ts,
        'X-VTU-Event': event_type,
        'X-VTU-Delivery': deliveryId,
      },
      raw,
    );
    return res.ok;
  } catch (_) {
    return false;
  }
}

// One outbox entry per subscribed endpoint. Preserve payload.id across retries.
async function queue(uid, event, data,db=pool) {
  const payload = buildPayload(event, data);
  await db.query(
    `INSERT INTO webhook_outbox(uid,event,payload,attempts,status,next_attempt_at,created_at,updated_at,endpoint_id)
 SELECT uid,$2,$3::jsonb,0,'queued',now(),now(),now(),id FROM user_webhooks WHERE uid=$1 AND active AND $2=ANY(events)`,
    [uid, event, payload],
  );
}
async function claim(pool, lease) {
  return (
    await pool.query(
      `WITH due AS (SELECT id FROM webhook_outbox WHERE status IN ('queued','delivering') AND next_attempt_at<=now() ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE webhook_outbox w SET status='delivering', delivery_lease=$1, next_attempt_at=now()+interval '90 seconds',updated_at=now() FROM due WHERE w.id=due.id RETURNING w.id,w.uid,w.event,w.payload,w.endpoint_id,w.attempts`,
      [lease],
    )
  ).rows[0];
}
async function drain(limit = 50) {
  let delivered = 0;
  for (let i = 0; i < limit; i++) {
    const lease = crypto.randomUUID(),
      job = await claim(pool, lease);
    if (!job) break;
    const { rows } = await pool.query(
      'SELECT id,url,secret_enc FROM user_webhooks WHERE uid=$1 AND active AND $2=ANY(events) AND ($3::bigint IS NULL OR id=$3)',
      [job.uid, job.event, job.endpoint_id],
    );
    // Legacy rows never fan out to new endpoints without review.
    if (job.endpoint_id == null || !rows.length) {
      await pool.query(
        "UPDATE webhook_outbox SET status='dead',delivery_lease=NULL,updated_at=now() WHERE id=$1 AND delivery_lease=$2",
        [job.id, lease],
      );
      continue;
    }
    const endpoint = rows[0];
    const ok = await postToEndpoint(endpoint.url, endpoint.secret_enc, job.event, job.payload);
    const attempts = Number(job.attempts) + 1;
    const status = ok ? 'delivered' : attempts >= WEBHOOK_MAX_ATTEMPTS ? 'dead' : 'queued';
    const saved = await pool.query(
      'UPDATE webhook_outbox SET attempts=$1,status=$2,next_attempt_at=$3,delivery_lease=NULL,updated_at=now() WHERE id=$4 AND delivery_lease=$5',
      [attempts, status, computeNextAttempt(attempts), job.id, lease],
    );
    if (ok && saved.rowCount) {
      delivered++;
      await pool.query('UPDATE user_webhooks SET last_delivery_at=now() WHERE id=$1 AND uid=$2', [
        endpoint.id,
        job.uid,
      ]);
    }
  }
  return delivered;
}
module.exports = { deliver: queue, queue, drain };
