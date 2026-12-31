'use strict';
const { pool } = require('../db'),
  web = require('web-push'),
  crypto = require('node:crypto');
const D = 'cafe_ops.push_devices_v2',
  J = 'cafe_ops.push_jobs_v2',
  C = 'cafe_ops.push_campaigns_v2',
  S = 'cafe_ops.push_settings_v2',
  T = 'cafe_ops.push_templates_v2';
const key = String(process.env.VAPID_PUBLIC_KEY || '').trim(),
  secret = String(process.env.VAPID_PRIVATE_KEY || '').trim();
let ready = false;
try {
  const pair = crypto.createECDH('prime256v1');
  pair.setPrivateKey(Buffer.from(secret, 'base64url'));
  if (pair.getPublicKey().toString('base64url') === key) {
    web.setVapidDetails(
      (process.env.VAPID_SUBJECT || 'mailto:support@iacafe.com.ng').trim(),
      key,
      secret,
    );
    ready = true;
  }
} catch {}
const need = (test, msg, status = 400) => {
  if (!test) throw Object.assign(Error(msg), { safe: status });
};
const configured = () =>
  need(
    ready,
    'Push signing keys are missing, invalid or mismatched. Ask the administrator to check VAPID.',
    503,
  );
const one = async (sql, a = [], c = pool) => (await c.query(sql, a)).rows[0];
async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
const wrap = (role, fn) => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (role === 'user') need(req.session?.user?.uid, 'Please sign in again.', 401);
    if (role === 'admin') need(req.session?.admin?.role === 'admin', 'Admin access required.', 403);
    if (req.method !== 'GET') {
      let same = false;
      try {
        same = !req.get('origin') || new URL(req.get('origin')).host === req.get('host');
      } catch {}
      need(
        same &&
          req.get('sec-fetch-site') !== 'cross-site' &&
          req.is('application/json') &&
          req.get('X-IA-Push') === '2',
        'Reload the page and try again.',
        403,
      );
    }
    res.json({ success: true, ...(await fn(req.body || {}, req)) });
  } catch (e) {
    if (!e.safe) console.warn('[Push]', e.code || 'request error');
    res
      .status(e.safe || 503)
      .json({
        success: false,
        msg: e.safe
          ? e.message
          : e.code === '42P01'
            ? 'Install the Push Centre SQL first.'
            : e.code === '42501'
              ? 'Check the private database role.'
              : 'Push service unavailable. Refresh to verify status.',
      });
  }
};
function endpoint(s) {
  let u;
  try {
    u = new URL(s);
  } catch {}
  need(
    typeof s === 'string' &&
      s.length < 2048 &&
      u &&
      u.protocol === 'https:' &&
      u.href === s &&
      !u.username &&
      !u.password &&
      !u.port &&
      !u.hash &&
      /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[\w-]+\.notify\.windows\.com)$/.test(
        u.hostname,
      ) &&
      u.pathname.length > 1,
    'Unsupported browser push service. Use Chrome, Firefox, Edge or a supported Home Screen app.',
  );
  return u.href;
}
function subscription(s) {
  const url = endpoint(s?.endpoint);
  const { p256dh, auth } = s.keys || {};
  need(
    [p256dh, auth].every((x) => typeof x === 'string' && /^[a-zA-Z0-9_-]{20,90}$/.test(x)) &&
      Buffer.from(p256dh, 'base64url').length === 65 &&
      Buffer.from(auth, 'base64url').length === 16,
    'Invalid device subscription. Re-enable notifications.',
  );
  return { endpoint: url, keys: { p256dh, auth } };
}
function reason(e) {
  return (
    {
      400: 'Invalid push request',
      401: 'Signing key rejected',
      403: 'Signing key rejected',
      404: 'Expired',
      410: 'Expired',
      413: 'Message too large',
      429: 'Push service rate limit',
    }[e.statusCode] || 'Network or push service error'
  );
}
async function transmit(sub, payload) {
  await web.sendNotification(subscription(sub), JSON.stringify(payload), {
    TTL: 3600,
    urgency: 'high',
    timeout: 12000,
  });
}
async function deliver(job) {
  let state = 'accepted',
    problem = null;
  const d = await one(
    `SELECT d.*,c.title,c.body,c.url,c.cancelled FROM ${D} d LEFT JOIN ${C} c ON c.id=$3 WHERE d.id=$1 AND d.uid=$2`,
    [job.device, job.uid, job.campaign],
  );
  if (!d || d.cancelled) {
    state = 'cancelled';
    problem = d ? 'Cancelled' : 'Device no longer linked';
  } else
    try {
      const test = job.origin.startsWith('test:');
      await transmit(
        { endpoint: d.endpoint, keys: d },
        {
          title: d.title || 'IA Café',
          body:
            d.body ||
            (test
              ? 'Test received. Alerts work on this device.'
              : 'You have a new message. Sign in to view it.'),
          url: d.url || (test ? '/profile#push' : '/dashboard#notifications'),
          receipt: job.receipt,
        },
      );
    } catch (e) {
      problem = reason(e);
      state = problem === 'Expired' ? 'expired' : 'failed';
      if (state === 'expired')
        await pool.query(`DELETE FROM ${D} WHERE id=$1 AND uid=$2 AND endpoint=$3 AND auth=$4`, [
          d.id,
          d.uid,
          d.endpoint,
          d.auth,
        ]);
    }
  await pool.query(`UPDATE ${J} SET state=$2,reason=$3 WHERE id=$1`, [job.id, state, problem]);
  return { state, problem };
}
let busy = false;
async function drain() {
  if (busy || !ready) return;
  busy = true;
  try {
    for (let n = 0; n < 20; n++) {
      const { rows } = await pool.query(
        `WITH batch AS (SELECT id FROM ${J} WHERE state='waiting' AND due<=now() ORDER BY due LIMIT 8 FOR UPDATE SKIP LOCKED) UPDATE ${J} j SET state='sending',started=now() FROM batch b WHERE j.id=b.id RETURNING j.*`,
      );
      if (!rows.length) break;
      await Promise.all(rows.map(deliver));
    }
  } catch (e) {
    console.warn('[Push] Queue:', e.code || 'error');
  } finally {
    busy = false;
  }
}
module.exports = {
  D,
  J,
  C,
  S,
  T,
  pool,
  one,
  tx,
  wrap,
  need,
  configured,
  key,
  ready,
  endpoint,
  subscription,
  transmit,
  reason,
  deliver,
  drain,
};
