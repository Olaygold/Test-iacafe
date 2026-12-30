// server/token.service.js
const axios = require('axios');
const { pool } = require('../db');

const PROVIDER = 'VTU';

// in-memory cache + single-flight refresh
const mem = {
  token: null,
  expMs: 0,
  inFlight: null
};

function ms() { return Date.now(); }
function safeExp(expiresInSec) {
  // subtract 10 minutes for safety
  const sec = Number(expiresInSec || 172800); // default 48h
  return ms() + Math.max(300, sec - 600) * 1000;
}

async function getFromDB() {
  const { rows } = await pool.query(
    'SELECT token, expires_at FROM public.provider_tokens WHERE provider=$1 LIMIT 1',
    [PROVIDER]
  );
  if (!rows.length) return null;
  const row = rows[0];
  return {
    token: row.token,
    expMs: row.expires_at ? new Date(row.expires_at).getTime() : 0
  };
}

async function saveToDB({ token, refresh_token = null, expMs, meta = {} }) {
  const expiresAt = expMs ? new Date(expMs) : null;
  await pool.query(
    `INSERT INTO public.provider_tokens (provider, token, refresh_token, expires_at, created_at, updated_at, meta)
     VALUES ($1,$2,$3,$4, now(), now(), $5)
     ON CONFLICT (provider) DO UPDATE SET
       token = EXCLUDED.token,
       refresh_token = EXCLUDED.refresh_token,
       expires_at = EXCLUDED.expires_at,
       updated_at = now(),
       meta = EXCLUDED.meta`,
    [PROVIDER, token, refresh_token, expiresAt, JSON.stringify(meta || {})]
  );
}

async function refreshVtuToken() {
  const email = process.env.VTU_EMAIL;
  const password = process.env.VTU_PASSWORD;
  const authUrl = process.env.VTU_AUTH_URL; // e.g. https://vtu.ng/wp-json/api/v2/login

  if (!email || !password || !authUrl) {
    throw new Error('VTU auth env not set (VTU_EMAIL, VTU_PASSWORD, VTU_AUTH_URL)');
  }

  // call provider’s login/auth endpoint
  const resp = await axios.post(authUrl, { email, password }, { timeout: 20000 });
  const d = resp.data || {};

  // try common token fields
  const token =
    d.token ||
    d.access_token ||
    d?.data?.token;

  const refreshToken = d.refresh_token || d?.data?.refresh_token || null;
  const expiresIn = d.expires_in || d?.data?.expires_in || 172800; // seconds
  if (!token) throw new Error('No token in provider response');

  const expMs = safeExp(expiresIn);

  // persist
  await saveToDB({
    token,
    refresh_token: refreshToken,
    expMs,
    meta: { last_login_response_shape: Object.keys(d || {}) }
  });

  // cache
  mem.token = token;
  mem.expMs = expMs;

  console.log('[VTU] token refreshed. Expires:', new Date(expMs).toISOString());
  return token;
}

async function getVtuToken() {
  // accept cached if >1 minute left
  if (mem.token && mem.expMs && mem.expMs > ms() + 60_000) return mem.token;

  // try DB
  const db = await getFromDB();
  if (db?.token && (!db.expMs || db.expMs > ms() + 60_000)) {
    mem.token = db.token;
    mem.expMs = db.expMs || 0;
    return mem.token;
  }

  // single-flight refresh
  if (!mem.inFlight) {
    mem.inFlight = refreshVtuToken().catch((e) => {
      console.error('[VTU] refresh failed:', e.message);
      throw e;
    }).finally(() => { mem.inFlight = null; });
  }
  await mem.inFlight;
  return mem.token;
}

module.exports = { getVtuToken, refreshVtuToken };
