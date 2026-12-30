// routes/dev.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const crypto = require('crypto');


// Session auth
function auth(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// Derive AES key from SESSION_SECRET for encrypting webhook secrets
const AES_KEY = crypto.createHash('sha256')
  .update(process.env.SESSION_SECRET || 'IA_CAFE_SECRET_KEY')
  .digest();

// Encrypt/decrypt (AES-256-GCM)
function encSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', AES_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}
function decSecret(enc) {
  const [ivHex, tagHex, dataHex] = enc.split(':');
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const data = Buffer.from(dataHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', AES_KEY, iv);
  decipher.setAuthTag(tag);
  const out = Buffer.concat([decipher.update(data), decipher.final()]);
  return out.toString('utf8');
}

// Ensure tables exist (safe if already created)
async function ensureDevSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_api_keys (
      id           SERIAL PRIMARY KEY,
      uid          TEXT NOT NULL,
      name         TEXT NOT NULL,
      key_hash     TEXT NOT NULL UNIQUE,
      last4        TEXT NOT NULL,
      prefix       TEXT DEFAULT 'ak_live',
      scopes       TEXT[] DEFAULT ARRAY[]::TEXT[],
      active       BOOLEAN DEFAULT TRUE,
      created_at   TIMESTAMPTZ DEFAULT NOW(),
      last_used_at TIMESTAMPTZ
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_ip_allowlist (
      uid        TEXT PRIMARY KEY,
      cidrs      TEXT[] DEFAULT ARRAY[]::TEXT[],
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_webhooks (
      id               SERIAL PRIMARY KEY,
      uid              TEXT NOT NULL,
      url              TEXT NOT NULL,
      events           TEXT[] DEFAULT ARRAY[]::TEXT[],
      secret_hash      TEXT NOT NULL,
      secret_enc       TEXT NOT NULL,
      version          TEXT DEFAULT 'v1',
      active           BOOLEAN DEFAULT TRUE,
      created_at       TIMESTAMPTZ DEFAULT NOW(),
      last_delivery_at TIMESTAMPTZ
    );
  `);
}
ensureDevSchema().catch(err => console.error('ensureDevSchema error:', err));

// Helpers
function randomKey(prefix = 'ak_live') {
  const raw = crypto.randomBytes(24).toString('hex'); // 48 hex chars
  return `${prefix}_${raw}`;
}
function hashSha256(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}
function isValidCIDR(c) {
  // Basic IPv4 or CIDR
  return /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?$/.test(c) || c === '0.0.0.0/0' || c === '*';
}
function isValidURL(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'http:' || x.protocol === 'https:';
  } catch { return false; }
}

/* ====================== API KEYS ======================= */

// GET /api/dev/api-keys
router.get('/api-keys', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const r = await pool.query(
      `SELECT id, name, prefix, last4, scopes, active, created_at, last_used_at
         FROM user_api_keys
         WHERE uid=$1
         ORDER BY id DESC`,
      [uid]
    );
    res.json({ success: true, keys: r.rows });
  } catch (err) {
    console.error('GET /api/dev/api-keys error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// POST /api/dev/api-keys { name, scopes[] }
router.post('/api-keys', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { name, scopes } = req.body || {};
    if (!name) return res.status(400).json({ success: false, msg: 'Key name is required' });

    const value = randomKey('ak_live');
    const last4 = value.slice(-4);
    const key_hash = hashSha256(value);

    await pool.query(
      `INSERT INTO user_api_keys (uid, name, key_hash, last4, scopes, active)
       VALUES ($1,$2,$3,$4,$5,TRUE)`,
      [uid, name, key_hash, last4, Array.isArray(scopes) ? scopes : []]
    );

    res.json({ success: true, key: { name, value, last4 } }); // show secret once
  } catch (err) {
    console.error('POST /api/dev/api-keys error:', err);
    const msg = /duplicate key value/.test(String(err)) ? 'Key collision. Try again.' : 'Server error';
    res.status(500).json({ success: false, msg });
  }
});

// DELETE /api/dev/api-keys/:id
router.delete('/api-keys/:id', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const id = Number(req.params.id);
    await pool.query('DELETE FROM user_api_keys WHERE id=$1 AND uid=$2', [id, uid]);
    res.json({ success: true });
  } catch (err) {
    console.error('DELETE /api/dev/api-keys/:id error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* =================== IP ALLOWLIST ===================== */

// GET /api/dev/ip-allowlist
router.get('/ip-allowlist', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const r = await pool.query('SELECT cidrs FROM user_ip_allowlist WHERE uid=$1', [uid]);
    res.json({ success: true, cidrs: r.rows[0]?.cidrs || [] });
  } catch (err) {
    console.error('GET /api/dev/ip-allowlist error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// PUT /api/dev/ip-allowlist { cidrs: [] }
router.put('/ip-allowlist', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    let { cidrs } = req.body || {};
    if (!Array.isArray(cidrs)) cidrs = [];
    for (const c of cidrs) {
      if (!isValidCIDR(c)) {
        return res.status(400).json({ success: false, msg: `Invalid CIDR/IP: ${c}` });
      }
    }
    await pool.query(
      `INSERT INTO user_ip_allowlist(uid, cidrs, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (uid) DO UPDATE SET cidrs = EXCLUDED.cidrs, updated_at = NOW()`,
      [uid, cidrs]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('PUT /api/dev/ip-allowlist error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* ====================== WEBHOOKS ====================== */

// GET /api/dev/webhooks
router.get('/webhooks', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const r = await pool.query(
      `SELECT id, url, events, active, version, created_at, last_delivery_at
         FROM user_webhooks
         WHERE uid=$1
         ORDER BY id DESC`,
      [uid]
    );
    res.json({ success: true, webhooks: r.rows });
  } catch (err) {
    console.error('GET /api/dev/webhooks error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// POST /api/dev/webhooks { url, events[], secret?, version? }
router.post('/webhooks', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    let { url, events, secret, version } = req.body || {};

    if (!url || !isValidURL(url)) {
      return res.status(400).json({ success: false, msg: 'Valid URL is required (http/https)' });
    }
    if (!Array.isArray(events) || events.length === 0) {
      return res.status(400).json({ success: false, msg: 'At least one event is required' });
    }
    if (!secret) {
      secret = 'whsec_' + crypto.randomBytes(16).toString('hex');
    }

    const secret_hash = hashSha256(secret);
    const secret_enc = encSecret(secret);

    const r = await pool.query(
      `INSERT INTO user_webhooks (uid, url, events, secret_hash, secret_enc, version, active)
       VALUES ($1,$2,$3,$4,$5,$6,TRUE)
       RETURNING id, url, events, version, active, created_at`,
      [uid, url, events, secret_hash, secret_enc, version || 'v1']
    );

    res.json({ success: true, webhook: r.rows[0], secret }); // show secret once
  } catch (err) {
    console.error('POST /api/dev/webhooks error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// DELETE /api/dev/webhooks/:id
router.delete('/webhooks/:id', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const id = Number(req.params.id);
    await pool.query('DELETE FROM user_webhooks WHERE id=$1 AND uid=$2', [id, uid]);
    res.json({ success: true });
  } catch (err) {
    console.error('DELETE /api/dev/webhooks/:id error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// POST /api/dev/webhooks/test { id, event_type }
router.post('/webhooks/test', auth, async (req, res) => {
  try {
    let f = globalThis.fetch;
    if (typeof f !== 'function') {
      try {
        const mod = await import('node-fetch');
        f = mod.default;
      } catch (e) {
        return res.status(500).json({ success: false, msg: 'Fetch not available. Use Node 18+ or install node-fetch.' });
      }
    }

    const uid = req.session.user.uid;
    const { id, event_type } = req.body || {};
    if (!id || !event_type) {
      return res.status(400).json({ success: false, msg: 'id and event_type are required' });
    }

    const r = await pool.query(
      'SELECT url, secret_enc FROM user_webhooks WHERE id=$1 AND uid=$2 AND active=TRUE',
      [Number(id), uid]
    );
    if (!r.rows[0]) return res.status(404).json({ success: false, msg: 'Webhook not found' });

    const url = r.rows[0].url;
    const secret = decSecret(r.rows[0].secret_enc);

    const payload = {
      id: 'evt_' + crypto.randomBytes(6).toString('hex'),
      type: event_type,
      created_at: new Date().toISOString(),
      data: {
        user_id: uid,
        sample: true,
        amount: 2500,
        currency: 'NGN',
        reference: 'VTU-TEST-' + Math.floor(Math.random() * 1e6)
      }
    };
    const raw = JSON.stringify(payload);
    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
    const deliveryId = 'dlv_' + crypto.randomBytes(8).toString('hex');

    const resp = await f(url, {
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

    if (resp.ok) {
      await pool.query(
        'UPDATE user_webhooks SET last_delivery_at=NOW() WHERE id=$1 AND uid=$2',
        [Number(id), uid]
      );
    }

    res.json({ success: true, delivered: resp.ok, status: resp.status });
  } catch (err) {
    console.error('POST /api/dev/webhooks/test error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
