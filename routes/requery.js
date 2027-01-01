
// routes/requery.js  (polls airtime/betting/electricity/tv/data/epins for provider=vtu)
const centre=require('../server/settlement/store');
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const fetch = require('node-fetch');
const crypto = require('crypto');

// ========== CONFIG ==========
const VTU_API_BASE = 'https://vtu.ng/wp-json/api/v2';
const VTU_AUTH_URL = 'https://vtu.ng/wp-json/jwt-auth/v1/token';

let VTU_TOKEN = process.env.VTU_TOKEN || null;
const VTU_USERNAME = process.env.VTU_USERNAME || '';
const VTU_PASSWORD = process.env.VTU_PASSWORD || '';
if (!VTU_TOKEN && (!VTU_USERNAME || !VTU_PASSWORD)) {
  console.warn('⚠️ Requery: missing VTU_TOKEN or VTU_USERNAME/VTU_PASSWORD — provider calls will fail.');
}

function getEpinKeyBuf() {
  const hex = process.env.EPINS_KEY || '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

// ========== AUTH ==========
let authToken = VTU_TOKEN || null;
let authTokenFetchedAt = 0;

async function ensureAuthToken() {
  if (VTU_TOKEN) { authToken = VTU_TOKEN; return authToken; }

  const SIX_DAYS = 6 * 24 * 60 * 60 * 1000;
  if (authToken && (Date.now() - authTokenFetchedAt) < SIX_DAYS) return authToken;

  const r = await fetch(VTU_AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: VTU_USERNAME, password: VTU_PASSWORD }),
    timeout: 20000
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.token) throw new Error(data.message || 'VTU auth failed');
  authToken = data.token;
  authTokenFetchedAt = Date.now();
  return authToken;
}

async function callVTURequery(request_id, retry = true) {
  const token = await ensureAuthToken();

  const call = async (bearer) => {
    const r = await fetch(`${VTU_API_BASE}/requery`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ request_id }),
      timeout: 20000
    });
    const text = await r.text().catch(() => '');
    let json = {};
    try { json = JSON.parse(text || '{}'); } catch {}
    if (!r.ok) throw new Error(json.message || text || 'Requery failed');
    return json;
  };

  try {
    return await call(token);
  } catch (e) {
    if (/401|invalid token|forbidden|unauthorized/i.test(String(e.message)) && !VTU_TOKEN && retry) {
      authToken = null;
      await ensureAuthToken();
      return call(authToken);
    }
    throw e;
  }
}

// ========== HELPERS ==========
const toMoney = (n) => {
  const x = parseFloat(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
};

function mapProviderStatus(s = '') {
  const t = String(s).toLowerCase();
  if (['completed-api','success','completed'].includes(t)) return 'success';
  if ([
    'processing-api','queued-api','initiated-api','on-hold',
    'pending','pending-api','order queued','order initiated'
  ].includes(t)) return 'processing';
  if (['refunded'].includes(t)) return 'refunded';
  if (['failed','canceled','cancelled'].includes(t)) return 'failed';
  return 'processing';
}

function isElectricity(p, t) { return /electricity/i.test(p) || t === 'electricity'; }
function isData(p, t)        { return /data/i.test(p)       || t === 'data'; }
function isAirtime(p, t)     { return /airtime/i.test(p)    || t === 'airtime'; }
function isTV(p, t)          { return /cable|tv/i.test(p)   || t === 'tv'; }
function isBetting(p, t)     { return /betting/i.test(p)    || t === 'betting'; }
function isEPins(p, t)       { return /epin/i.test(p)       || t === 'epin'; }

// ========== SETTLE ONE ==========
async function requeryAndSettleOne(uid, request_id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const txRes = await client.query(
      `SELECT * FROM transactions WHERE uid=$1 AND request_id=$2 FOR UPDATE`,
      [uid, request_id]
    );
    const tx = txRes.rows[0];
    if (!tx) {
      await client.query('ROLLBACK');
      return { ok: false, msg: 'Transaction not found' };
    }

    const prevStatus = (tx.status || '').toLowerCase();
    if (['success','failed','refunded'].includes(prevStatus)) {
      await client.query(
        `UPDATE transactions
            SET last_requery_at=NOW(),
                requery_attempts=COALESCE(requery_attempts,0)+1
          WHERE id=$1`,
        [tx.id]
      );
      await client.query('COMMIT');
      return { ok: true, msg: 'Already final', tx };
    }

    // Decide: should we actually poll this product?
    const product = (tx.product || '').toLowerCase();
    const type = (tx.type || '').toLowerCase();
    let shouldPoll = false;

    if (isAirtime(product, type))      shouldPoll = true;
    else if (isBetting(product, type)) shouldPoll = true;
    else if (isElectricity(product, type)) shouldPoll = true;
    else if (isTV(product, type))      shouldPoll = true;
    else if (isData(product, type)) {
      // only for VTU data
      const metaLocal = tx.meta_data || {};
      const provider = (metaLocal.provider || '').toLowerCase();
      shouldPoll = provider === 'vtu';
    }
    else if (isEPins(product, type))   shouldPoll = true;

    if (!shouldPoll||!['vtu','vtu 1','vtu1'].includes(String(tx.provider||'').toLowerCase())||!['tv','airtime','data','betting'].includes(type)) {
      await client.query('COMMIT');
      return { ok: true, msg: 'Product not configured for auto-requery', tx };
    }

    // Mark as in-progress requery
    await client.query(
      `UPDATE transactions SET requerying=true WHERE id=$1`,
      [tx.id]
    );
    await client.query('COMMIT');

    // Provider call outside txn
    const apiJson = await callVTURequery(request_id);
    const data = apiJson.data || {};
    const meta = data.meta_data || {};
    const providerProd = data.product_name || tx.product || '';
    const statusRaw = data.status || apiJson.status || '';
    const messageRaw = apiJson.message || '';
    let newStatus = mapProviderStatus(statusRaw || messageRaw);

    // Re-open txn to settle
    await client.query('BEGIN');

    const fresh=await client.query('select * from transactions where id=$1 for update',[tx.id]);
    const now=fresh.rows[0];
    if(!now||!centre.open(now.status)||now.status!==tx.status||now.provider!==tx.provider||now.request_id!==request_id||data.request_id!==request_id||['failed','refunded'].includes(newStatus)){
      await client.query('update transactions set requerying=false,last_requery_at=now() where id=$1',[tx.id]);await client.query('COMMIT');return {ok:true,msg:'No verified status change',tx:now};
    }
    const uRes = await client.query(
      `SELECT balance FROM users WHERE uid=$1 FOR UPDATE`,
      [uid]
    );
    const user = uRes.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      return { ok: false, msg: 'User not found' };
    }

    let userBalance = toMoney(user.balance);
    let didChangeWallet = false;
    let setAmountChargedZero = false;

    const prevFinal = ['refunded','failed'].includes(prevStatus);

    // Never credit a generic lookup failure.
    // Electricity: require token for "success"; otherwise stay "processing"
    if (isElectricity(providerProd, type) && newStatus === 'success' && !data.token) {
      newStatus = 'processing';
    }

    // Build fields to update
    const fields = {
      status: newStatus,
      last_requery_at: 'NOW()',
      requery_attempts: (tx.requery_attempts || 0) + 1,
      requerying: false,
      message: apiJson.message || tx.message
    };

    // Merge provider meta_data into transactions.meta_data if present
    if (data.meta_data) {
      fields.meta_data = {
        ...(tx.meta_data || {}),
        ...data.meta_data
      };
    }

    // If we refunded in this requery, zero out amount_charged for clarity
    if (setAmountChargedZero) {
      fields.amount_charged = 0;
    }

    // Per-product enrich
    if (isElectricity(providerProd, type)) {
      fields.product = 'Electricity';
      fields.type = 'electricity';
      fields.token = data.token ?? tx.token ?? null;
      fields.units = data.units ?? tx.units ?? null;
      fields.band = data.band ?? tx.band ?? null;
      fields.customer_name = data.customer_name ?? tx.customer_name ?? null;
      fields.customer_address = data.customer_address ?? tx.customer_address ?? null;
    }

    if (isData(providerProd, type)) {
      fields.product = 'Data';
      fields.type = 'data';
      fields.phone = meta.phone ?? tx.phone ?? null;
      fields.package_name = meta['data-plan'] ?? tx.package_name ?? null;
      fields.service_id = meta.network ?? tx.service_id ?? null;
    }

    if (isAirtime(providerProd, type)) {
      fields.product = 'Airtime';
      fields.type = 'airtime';
      fields.phone = meta.phone ?? tx.phone ?? null;
      fields.service_id = meta.network ?? tx.service_id ?? null;
    }

    if (isTV(providerProd, type)) {
      fields.product = 'Cable TV';
      fields.type = 'tv';
      fields.customer_name = data.customer_name ?? tx.customer_name ?? null;
    }

    if (isBetting(providerProd, type)) {
      fields.product = 'Betting';
      fields.type = 'betting';
    }

    if (isEPins(providerProd, type)) {
      fields.product = 'ePINs';
      fields.type = 'epin';

      const epins = Array.isArray(data.epins) ? data.epins : [];
      if (epins.length) {
        const keyBuf = getEpinKeyBuf();
        for (const p of epins) {
          const pinPlain = p.pin || p.PIN || p.pin_number || null;
          const serial = p.serial || p.serial_number || p.serial_no || null;
          const instr = p.instruction || null;
          const value = Number(p.amount || p.Amount || 0) || null;
          if (!pinPlain || !serial) continue;

          const exists = await client.query(
            `SELECT 1 FROM epin_vouchers WHERE request_id=$1 AND serial=$2 LIMIT 1`,
            [request_id, serial]
          );
          if (!exists.rows[0]) {
            if (!keyBuf) {
              console.warn('EPINS_KEY missing/invalid; skipping ePIN store');
            } else {
              const iv = crypto.randomBytes(12);
              const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
              const enc = Buffer.concat([cipher.update(String(pinPlain), 'utf8'), cipher.final()]);
              const tag = cipher.getAuthTag();
              await client.query(
                `INSERT INTO epin_vouchers
                   (request_id, uid, service_id, service_name, value, serial,
                    instruction, pin_cipher, pin_iv, pin_tag)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
                [
                  request_id,
                  uid,
                  tx.service_id || meta.network || 'epin',
                  data.service_name || (tx.service_id || '').toUpperCase(),
                  value,
                  serial,
                  instr,
                  enc,
                  iv,
                  tag
                ]
              );
            }
          }
        }
      }
    }

    // Build dynamic UPDATE
    const set = [];
    const vals = [];
    let idx = 1;

    for (const [k, v] of Object.entries(fields)) {
      if (k === 'last_requery_at' && v === 'NOW()') {
        set.push(`last_requery_at = NOW()`);
      } else {
        set.push(`${k} = $${idx++}`);
        vals.push(v);
      }
    }

    // If wallet changed, sync balance_after
    if (didChangeWallet) {
      set.push(`balance_after = $${idx++}`);
      vals.push(userBalance);
    }

    set.push(`updated_at = NOW()`);

    await client.query(
      `UPDATE transactions SET ${set.join(', ')} WHERE id=$${idx}`,
      [...vals, tx.id]
    );

    const updated = await client.query(
      `SELECT * FROM transactions WHERE id=$1`,
      [tx.id]
    );
    await client.query('COMMIT');

    return {
      ok: true,
      msg: `Requery -> ${newStatus}`,
      tx: updated.rows[0]
    };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('requeryAndSettleOne error:', e.message);
    return { ok: false, msg: e.message };
  } finally {
    client.release();
  }
}

// ========== PUBLIC ENDPOINTS ==========
router.post('/manual', async (req, res) => {
  try {
    const uid = req.api?.uid || req.user?.uid || req.session?.user?.uid;
    const { request_id } = req.body || {};
    if (!uid) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!request_id) return res.status(400).json({ success: false, message: 'request_id required' });

    if(centre.active()){
      const x=await pool.query('select id,ia_settle_id,request_id,status from transactions where uid=$1 and request_id=$2',[uid,request_id]);
      if(x.rowCount!==1)return res.status(404).json({success:false,message:'No unique order'});
      const {ia_settle_id,...tx}=x.rows[0];return res.json({success:true,message:await centre.nudge(pool,'web',ia_settle_id),tx});
    }
    const result = await requeryAndSettleOne(uid, request_id);
    if (!result?.ok) {
      return res.status(400).json({ success: false, message: result?.msg || 'Failed' });
    }

    // You can make this shape mimic VTU's if you want; for now keep simple
    return res.json({
      success: true,
      message: result.msg,
      tx: result.tx
    });
  } catch (e) {
    console.error('manual requery error', e);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ========== AUTO REQUERY (every 30 s) ==========
async function autoRequeryBatch() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const cand = await client.query(
      `SELECT id, uid, request_id, requery_attempts, last_requery_at,
              created_at, product, type, meta_data
         FROM transactions
        WHERE lower(status) IN (
          'processing','pending','processing-api','queued-api',
          'initiated-api','on-hold','pending-api'
        )
          AND lower(provider) IN ('vtu','vtu 1','vtu1') AND lower(type) IN ('tv','airtime','data','betting') AND (requerying IS FALSE OR requerying IS NULL)
          AND created_at > NOW() - INTERVAL '14 days'
        ORDER BY last_requery_at NULLS FIRST, created_at ASC
        LIMIT 100
        FOR UPDATE SKIP LOCKED`
    );

    const ids = cand.rows.map(r => r.id);
    if (ids.length) {
      await client.query(
        `UPDATE transactions SET requerying=true WHERE id = ANY($1::int[])`,
        [ids]
      );
    }

    await client.query('COMMIT');

    // backoff: 0 now, 1:30s, 2:2m, 3:5m, 4-5:15m, 6+:30m
    for (const r of cand.rows) {
      try {
        const attempts = r.requery_attempts || 0;
        const last = r.last_requery_at ? new Date(r.last_requery_at).getTime() : 0;
        const now = Date.now();
        const waitMs =
          attempts <= 0 ? 0
        : attempts === 1 ? 30 * 1000
        : attempts === 2 ? 2 * 60 * 1000
        : attempts === 3 ? 5 * 60 * 1000
        : attempts <= 5 ? 15 * 60 * 1000
        : 30 * 60 * 1000;

        if (last && now - last < waitMs) {
          await pool.query(
            `UPDATE transactions SET requerying=false WHERE id=$1`,
            [r.id]
          );
          continue;
        }

        const result = await requeryAndSettleOne(r.uid, r.request_id);
        if (!result?.ok) {
          await pool.query(
            `UPDATE transactions
                SET requerying=false,
                    last_requery_at=NOW(),
                    requery_attempts=COALESCE(requery_attempts,0)+1
              WHERE id=$1`,
            [r.id]
          );
        }
      } catch (e) {
        console.warn('auto requery item error:', e.message);
        try {
          await pool.query(
            `UPDATE transactions
                SET requerying=false,
                    last_requery_at=NOW(),
                    requery_attempts=COALESCE(requery_attempts,0)+1
              WHERE id=$1`,
            [r.id]
          );
        } catch {}
      }
    }
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('autoRequeryBatch error:', e.message);
  } finally {
    client.release();
  }
}

if(!centre.active())setInterval(autoRequeryBatch, 30 * 1000);

module.exports = router;
