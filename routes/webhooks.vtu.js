// routes/webhooks.vtu.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const crypto = require('crypto');


/* Secrets */
const WEBHOOK_PIN = process.env.VTU_WEBHOOK_PIN || process.env.VTU_USER_PIN || process.env.VTU_PIN;
if (!WEBHOOK_PIN) console.warn('⚠️ VTU webhook PIN not set (VTU_WEBHOOK_PIN). Webhook verification will fail.');

const EPINS_KEY_HEX = process.env.EPINS_KEY || '';
const EPINS_KEY_BUF = /^[0-9a-fA-F]{64}$/.test(EPINS_KEY_HEX) ? Buffer.from(EPINS_KEY_HEX, 'hex') : null;

/* Helpers */
const toMoney = (n) => {
  const x = parseFloat(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
};
function safeJsonParse(buf) {
  try { return JSON.parse(buf.toString('utf8')); } catch { return null; }
}
function timingSafeEqHex(a, b) {
  try {
    const A = Buffer.from(String(a), 'hex');
    const B = Buffer.from(String(b), 'hex');
    if (A.length !== B.length) return false;
    return crypto.timingSafeEqual(A, B);
  } catch { return false; }
}
function approxDeducted(tx) {
  // Heuristic: balance_before - balance_after ~= amount_charged/amount
  const prev = toMoney(tx.amount_charged ?? tx.amount ?? 0);
  const delta = toMoney(tx.balance_before) - toMoney(tx.balance_after);
  return prev > 0 && Math.abs(delta - prev) <= 0.05;
}

/* Map provider status to internal */
function mapProviderStatus(s='') {
  const t = s.toLowerCase();
  if (t === 'completed-api' || t === 'success') return 'success';
  if (t === 'processing-api' || t === 'pending') return 'processing';
  if (t === 'refunded') return 'refunded';
  if (t === 'failed') return 'failed';
  return 'processing';
}

/* Encrypt and store ePINs (skip silently if EPINS_KEY not set) */
async function storeEpinsIfAny(client, { request_id, uid, tx, data }) {
  const epins = Array.isArray(data.epins) ? data.epins : [];
  if (!epins.length || !EPINS_KEY_BUF) return;

  for (const p of epins) {
    const pinPlain  = p.pin || p.PIN || p.pin_number || null;
    const serial    = p.serial || p.serial_number || null;
    const instr     = p.instruction || null;
    if (!pinPlain || !serial) continue;

    // Deduplicate by serial per request
    const exists = await client.query(
      `SELECT 1 FROM epin_vouchers WHERE request_id=$1 AND serial=$2 LIMIT 1`,
      [request_id, serial]
    );
    if (exists.rows[0]) continue;

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', EPINS_KEY_BUF, iv);
    const enc = Buffer.concat([cipher.update(String(pinPlain),'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    const valueInt = parseInt((data.meta_data?.value_denomination ?? tx.value ?? 0), 10) || null;
    await client.query(
      `INSERT INTO epin_vouchers
        (request_id, uid, service_id, service_name, value, serial, instruction, pin_cipher, pin_iv, pin_tag)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        request_id,
        uid,
        tx.service_id || (data.meta_data?.network) || 'epin',
        data.service_name || (tx.service_id || '').toUpperCase(),
        valueInt,
        serial,
        instr,
        enc, iv, tag
      ]
    );
  }
}

/* Settle a single webhook payload */
async function settleWebhook(rawBody, signature) {
  if (!WEBHOOK_PIN) throw new Error('Webhook PIN not set');
  // Verify HMAC over raw body (as-is)
  const computed = crypto.createHmac('sha256', WEBHOOK_PIN).update(rawBody).digest('hex');
  if (!timingSafeEqHex(signature || '', computed)) {
    const payloadPreview = rawBody.toString('utf8').slice(0, 200);
    throw new Error('Invalid signature');
  }

  const payload = safeJsonParse(rawBody);
  if (!payload || !payload.request_id) throw new Error('Invalid payload');

  const request_id = String(payload.request_id);
  const statusFromProvider = mapProviderStatus(payload.status || '');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // lock tx
    const txRes = await client.query(
      `SELECT * FROM transactions WHERE request_id=$1 FOR UPDATE`,
      [request_id]
    );
    const tx = txRes.rows[0];
    if (!tx || txRes.rowCount!==1 || !['vtu','vtu 1','vtu1'].includes(String(tx.provider||'').toLowerCase()) || /_api_/.test(tx.type)) {
      await client.query('ROLLBACK');
      return { code: 202, msg: 'No matching transaction (queued by provider)' };
    }

    if(require('../server/settlement/store').active()){
      const s=require('../server/settlement/store');
      const check=await client.query(`select ${s.heldSQL} held,exists(select 1 from ia_settle.jobs where source='web' and origin_id=$1 and bound is not null) managed from public.transactions where ia_settle_id=$1`,[tx.ia_settle_id]);
      if(check.rows[0]?.held!==false||check.rows[0]?.managed){
        // Callback may accelerate verification but must never become a second writer.
        await client.query('ROLLBACK');
        if(check.rows[0]?.managed)await client.query(`update ia_settle.jobs set positive=positive or $2,due=case when state='queued' then least(due,now()) else due end where source='web' and origin_id=$1`,[tx.ia_settle_id,statusFromProvider==='success']);
        return {code:202,msg:'Receipt queued for verification'};
      }
    }
    if((await client.query('select id from public.transactions where id=$1 limit 2',[tx.id])).rowCount!==1){await client.query('ROLLBACK');return {code:202,msg:'Ambiguous transaction'};}
    // If we already finalized, just update message and exit
    if (['success','failed','refunded'].includes((tx.status || '').toLowerCase())) {
      await client.query(
        `UPDATE transactions
           SET message = COALESCE($1,message),
               last_requery_at = NOW()
         WHERE id=$2 and uid=$3 and request_id=$4 and type=$5`,
        [payload.message || payload?.data?.message || tx.message, tx.id,tx.uid,request_id,tx.type]
      );
      await client.query('COMMIT');
      return { code: 200, msg: 'Already final' };
    }

    if(require('../server/settlement/store').active() && (tx.type==='electricity'||statusFromProvider!=='success'||!approxDeducted(tx))){
      await client.query('ROLLBACK');return {code:202,msg:'Requires independent reconciliation'};
    }
    // Lock user
    const userRes = await client.query(`SELECT balance FROM users WHERE uid=$1 FOR UPDATE`, [tx.uid]);
    const user = userRes.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      return { code: 404, msg: 'User not found' };
    }

    const amountCharged = toMoney(payload.amount_charged ?? payload.amount ?? payload?.data?.amount_charged ?? payload?.data?.amount ?? tx.amount_charged ?? tx.amount ?? 0);
    const discount = toMoney(payload.discount ?? payload?.data?.discount ?? tx.discount ?? 0);
    const data = payload.data || payload; // some payloads embed fields directly
    const meta = data.meta_data || {};

    // Wallet logic
    let balance = toMoney(user.balance);
    const alreadyDeducted = approxDeducted(tx);
    let didChangeWallet = false;
    let finalStatus = statusFromProvider;

    if (statusFromProvider === 'success') {
      if (!alreadyDeducted && amountCharged > 0) {
        if (balance < amountCharged) {
          // Keep tx processing if we can't settle charge now
          finalStatus = 'processing';
        } else {
          balance = toMoney(balance - amountCharged);
          await client.query(`UPDATE users SET balance=$1 WHERE uid=$2`, [balance, tx.uid]);
          didChangeWallet = true;
        }
      }
    } else if (statusFromProvider === 'refunded' || statusFromProvider === 'failed') {
      if (alreadyDeducted) {
        const refundAmt = toMoney(tx.amount_charged ?? tx.amount ?? amountCharged);
        if (refundAmt > 0) {
          balance = toMoney(balance + refundAmt);
          await client.query(`UPDATE users SET balance=$1 WHERE uid=$2`, [balance, tx.uid]);
          didChangeWallet = true;
        }
      }
    }

    // Build update fields
    const fields = {
      status: finalStatus,
      amount_charged: amountCharged,
      discount: discount,
      message: payload.message || data.message || tx.message,
      last_requery_at: 'NOW()',
      requery_attempts: (tx.requery_attempts || 0) + 1,
      requerying: false
    };

    const productName = (data.product_name || tx.product || '').toLowerCase();

    // Electricity mapping
    if (productName === 'electricity') {
      fields.product = 'Electricity';
      fields.token = data.token || null;
      fields.units = data.units || null;
      fields.band  = data.band  || null;
      fields.customer_name = data.customer_name || tx.customer_name || null;
      fields.customer_address = data.customer_address || tx.customer_address || null;
    }

    // Data mapping
    if (productName === 'data') {
      fields.product = 'Data';
      fields.type = 'data';
      fields.phone = meta.phone || tx.phone || null;
      fields.package_name = meta['data-plan'] || tx.package_name || null;
      fields.service_id = meta.network || tx.service_id || null;
    }

    // Airtime mapping
    if (productName === 'airtime') {
      fields.product = 'Airtime';
      fields.type = 'airtime';
      fields.phone = meta.phone || tx.phone || null;
      fields.service_id = meta.network || tx.service_id || null;
    }

    // TV mapping
    if (productName === 'cable tv' || tx.type === 'tv') {
      fields.product = 'Cable TV';
      fields.type = 'tv';
      fields.customer_name = data.customer_name || tx.customer_name || null;
    }

    // ePINs mapping
    if (productName === 'epins' || tx.type === 'epin') {
      fields.product = 'ePINs';
      fields.type = 'epin';
      await storeEpinsIfAny(client, { request_id, uid: tx.uid, tx, data });
    }

    // Build SET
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
    if (didChangeWallet) {
      set.push(`balance_after = $${idx++}`);
      vals.push(balance);
    }
    set.push(`updated_at = NOW()`);

    const saved=await client.query(
      `UPDATE transactions SET ${set.join(', ')} WHERE id=$${idx} AND uid=$${idx+1} AND request_id=$${idx+2} AND type=$${idx+3} and status=$${idx+4}`,
      [...vals,tx.id,tx.uid,request_id,tx.type,tx.status]
    );
    if(saved.rowCount!==1)throw Error('Stale transaction');

    await client.query('COMMIT');
    return { code: 200, msg: `Webhook settled -> ${finalStatus}` };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Webhook settle error:', e.message);
    return { code: 500, msg: e.message };
  } finally { client.release(); }
}

/* =========
   POST /
   This router must be mounted with express.raw({ type:'application/json' })
========= */
router.post('/', async (req, res) => {
  try {
    const raw = req.body; // Buffer
    if (!Buffer.isBuffer(raw)) {
      return res.status(400).json({ success:false, message:'Raw body required (mount with express.raw())' });
    }
    const sig = req.get('X-Signature') || req.get('x-signature') || '';
    const result = await settleWebhook(raw, sig);
    return res.status(result.code).json({ success: result.code === 200, message: result.msg });
  } catch (e) {
    console.error('VTU webhook endpoint error:', e.message);
    return res.status(500).json({ success:false, message:'Server error' });
  }
});

module.exports = router;
