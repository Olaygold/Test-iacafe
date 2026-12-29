const fulfillment = require('../lib/fulfillment');
/* ═══════════════════════════════════════════════════════════════
   IA-Café · Exam PINs API
   File: routes/exampins.js
   Version: 4.0.0 — Auto-sync + service_type filtering + order grouping
   ═══════════════════════════════════════════════════════════════ */

const express = require('express');
const router = express.Router();
const fetch = require('node-fetch'); // remove this line if on Node 18+
const { pool } = require('../db');
const bcrypt = require('bcrypt');
const crypto = require('crypto');

/* ─── Configuration ──────────────────────────────────────────── */
const EXAMPIN_BASE = (process.env.EXAMPIN_BASE || '').replace(/\/$/, '');
const EXAMPIN_TOKEN = process.env.EXAMPIN_TOKEN || process.env.EXAMPIN_TOKENg || '';
const PRODUCTS_TABLE = 'exampin_products';
const SERVICE_TYPE = 'exampin'; // tag for epin_vouchers
const SYNC_INTERVAL_MS = 10 * 60 * 1000; // auto-sync every 10 min

let lastSyncTimestamp = 0;
let isSyncing = false;

if (!EXAMPIN_TOKEN) {
  console.warn('⚠️  EXAMPIN_TOKEN is NOT set in .env — exam-pin service disabled!');
}

/* ─── Helpers ────────────────────────────────────────────────── */
const toMoney = (n) => {
  const x = parseFloat(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
};

const clampId = (s) => (s && s.length > 48 ? s.slice(0, 48) : s);

const applyMarkup = (providerPrice, MARKUP_PERCENT) => {
  const p = toMoney(providerPrice);
  return toMoney(p + p * (MARKUP_PERCENT / 100));
};

function getEpinKeyBuf() {
  const hex = process.env.EPINS_KEY || '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

function encryptPin(plainText) {
  const keyBuf = getEpinKeyBuf();
  if (!keyBuf) {
    throw Error('Encryption unavailable');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const enc = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  return { enc, iv, tag: cipher.getAuthTag() };
}

function decryptPin(pinCipher, pinIv, pinTag) {
  const keyBuf = getEpinKeyBuf();
  if (!keyBuf || !pinCipher || !pinIv || !pinTag) {
    if (pinCipher && !pinIv && !pinTag) {
      return Buffer.isBuffer(pinCipher) ? pinCipher.toString('utf8') : String(pinCipher);
    }
    return null;
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, pinIv);
    decipher.setAuthTag(pinTag);
    return Buffer.concat([decipher.update(pinCipher), decipher.final()]).toString('utf8');
  } catch (err) {
    console.error('❌ decryptPin:');
    return null;
  }
}

/* ─── Auto-Sync Engine ───────────────────────────────────────── */
function available() {
  return (
    !!EXAMPIN_TOKEN &&
    /^https:\/\//.test(EXAMPIN_BASE) &&
    !(process.env.NODE_ENV === 'production' && EXAMPIN_BASE.includes('sandbox'))
  );
}
async function performAutoSync() {
  if (!available()) return { success: false, error: 'Provider unavailable' };
  if (!EXAMPIN_TOKEN) return { success: false, error: 'Token not set' };

  if (isSyncing) {
    console.log('⏳ [Auto-Sync] Already running — skipping cycle');
    return { success: false, error: 'Sync already in progress' };
  }
  isSyncing = true;

  console.log('🔄 [Auto-Sync] Fetching latest prices from NaijaResultPins...');
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const resp = await fetch(EXAMPIN_BASE, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${EXAMPIN_TOKEN}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!resp.ok) throw new Error(`Provider returned HTTP ${resp.status}`);

    const text = await resp.text();
    let provJson = [];
    try {
      provJson = JSON.parse(text || '[]');
    } catch {
      provJson = [];
    }

    if (!Array.isArray(provJson) || provJson.length === 0) {
      throw new Error('Provider returned empty or invalid data');
    }

    const MARKUP_PERCENT = await require('../lib/rates').get(pool, 'exam.web.markup');
    let syncedCount = 0;
    for (const p of provJson) {
      const card_type_id = String(p.card_type_id || '').trim();
      const card_name = String(p.card_name || '').trim();
      const providerPrice = toMoney(p.unit_amount || 0);
      const availability = String(p.availability || 'Unavailable').trim();

      if (!card_type_id || !card_name || !(providerPrice > 0)) continue;

      const userPrice = applyMarkup(providerPrice, MARKUP_PERCENT);

      await pool.query(
        `INSERT INTO ${PRODUCTS_TABLE}
           (card_type_id, card_name, provider_amount,
            user_price, availability, last_synced_at)
         VALUES ($1,$2,$3,$4,$5,NOW())
         ON CONFLICT (card_type_id)
         DO UPDATE SET
           card_name       = EXCLUDED.card_name,
           provider_amount = EXCLUDED.provider_amount,
           user_price      = EXCLUDED.user_price,
           availability    = EXCLUDED.availability,
           last_synced_at  = NOW()`,
        [card_type_id, card_name, providerPrice, userPrice, availability],
      );
      syncedCount++;
    }

    lastSyncTimestamp = Date.now();
    console.log(`✅ [Auto-Sync] ${syncedCount} products updated (+${MARKUP_PERCENT}%)`);
    return { success: true, count: syncedCount };
  } catch (err) {
    clearTimeout(timeoutId);
    console.error('❌ [Auto-Sync] Failed:');
    return { success: false, error: err.message };
  } finally {
    isSyncing = false;
  }
}

if (require('../lib/jobs')) {
  setTimeout(() => {
    performAutoSync().catch((e) => console.error('Initial sync:', e.message));
  }, 5000);

  setInterval(() => {
    performAutoSync().catch((e) => console.error('Periodic sync:', e.message));
  }, SYNC_INTERVAL_MS);
}

/* ─── Refund Helper ──────────────────────────────────────────── */
async function refundUser(uid, totalUser, txId, message) {
  return require('../lib/settle').atomic(pool, async (c) => {
    const claimed = await c.query(
      `UPDATE transactions SET status='refunded',message=$1 WHERE id=$2 AND uid=$3 AND type='exampin' AND status='processing' AND amount_charged=$4 RETURNING amount_charged`,
      [message, txId, uid, totalUser],
    );
    if (claimed.rowCount !== 1) throw Error('Requires review');
    if (
      (
        await c.query('UPDATE users SET balance=balance+$1 WHERE uid=$2', [
          claimed.rows[0].amount_charged,
          uid,
        ])
      ).rowCount !== 1
    )
      throw Error('Missing wallet');
  });
}
/* ═════════════════════════════════════════════════════════════
   GET /exampins/sync-products   (Admin manual trigger)
   ═════════════════════════════════════════════════════════════ */
router.get('/sync-products', async (req, res) => {
  try {
    if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });
    if (req.session.user.role !== 'admin')
      return res.status(403).json({ success: false, msg: 'Forbidden' });

    const result = await performAutoSync();
    if (result.success) {
      return res.json({
        success: true,
        msg: `${result.count} products synced.`,
      });
    }
    return res.status(502).json({ success: false, msg: result.error });
  } catch (e) {
    console.error('sync-products error:');
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* ═════════════════════════════════════════════════════════════
   GET /exampins/products
   ═════════════════════════════════════════════════════════════ */
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.use(['/products', '/purchase'], (req, res, next) =>
  available() && fulfillment.ready() ? next() : require('../lib/unavailable')(req, res),
);
router.get('/products', async (req, res) => {
  try {
    if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });

    if (!isSyncing && Date.now() - lastSyncTimestamp > SYNC_INTERVAL_MS) {
      performAutoSync().catch(() => {});
    }

    const { rows } = await pool.query(
      `SELECT card_type_id, card_name, user_price AS price, availability
         FROM ${PRODUCTS_TABLE}
        WHERE availability ILIKE 'in stock'
        ORDER BY card_type_id ASC`,
    );

    const products = rows.map((r) => ({
      card_type_id: r.card_type_id,
      card_name: r.card_name,
      price: toMoney(r.price),
      availability: r.availability,
      in_stock: /^in stock$/i.test(r.availability),
    }));

    return res.json({ success: true, count: products.length, products });
  } catch (e) {
    console.error('exampins/products error:');
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* ═════════════════════════════════════════════════════════════
   GET /exampins/my-pins
   ✅ FIX: Only exam pins · Grouped by order · Shows quantity
   ═════════════════════════════════════════════════════════════ */
router.get('/my-pins', async (req, res) => {
  try {
    if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });

    const uid = req.session.user.uid;
    if (!(await pool.query('SELECT 1 FROM users WHERE uid=$1 AND NOT coalesce(is_locked,false)', [uid])).rowCount) return res.status(403).json({success:false,msg:'Account unavailable.'});
    const limit = Math.min(parseInt(req.query.limit, 10) || 20, 50);
    const offset = parseInt(req.query.offset, 10) || 0;

    /* Step 1 — get the most recent N *orders* (not pins) */
    const orderRes = await pool.query(
      `SELECT request_id, MAX(created_at) AS created_at
         FROM epin_vouchers
        WHERE uid = $1
          AND service_type = $2
          AND EXISTS (SELECT 1 FROM transactions t WHERE t.uid=epin_vouchers.uid AND t.request_id=epin_vouchers.request_id AND t.type='exampin' AND lower(t.status) IN ('success','successful','completed','delivered'))
        GROUP BY request_id
        ORDER BY MAX(created_at) DESC
        LIMIT $3 OFFSET $4`,
      [uid, SERVICE_TYPE, limit, offset],
    );

    if (!orderRes.rows.length) {
      return res.json({
        success: true,
        count: 0,
        orders: 0,
        cards: [],
        grouped: [],
      });
    }

    const requestIds = orderRes.rows.map((r) => r.request_id);

    /* Step 2 — pull every pin belonging to those orders */
    const pinRes = await pool.query(
      `SELECT id, request_id, service_name, serial, instruction,
              pin_cipher, pin_iv, pin_tag, created_at
         FROM epin_vouchers
        WHERE uid = $1
          AND service_type = $2
          AND EXISTS (SELECT 1 FROM transactions t WHERE t.uid=epin_vouchers.uid AND t.request_id=epin_vouchers.request_id AND t.type='exampin' AND lower(t.status) IN ('success','successful','completed','delivered'))
          AND request_id = ANY($3::text[])
        ORDER BY created_at DESC, id ASC`,
      [uid, SERVICE_TYPE, requestIds],
    );

    /* Step 3 — group pins under their order */
    const map = new Map();
    for (const rid of requestIds) map.set(rid, null);

    for (const r of pinRes.rows) {
      if (!map.get(r.request_id)) {
        map.set(r.request_id, {
          request_id: r.request_id,
          card_name: r.service_name,
          created_at: r.created_at,
          quantity: 0,
          pins: [],
        });
      }
      const g = map.get(r.request_id);
      g.pins.push({
        id: r.id,
        serial_no: r.serial,
        pin: decryptPin(r.pin_cipher, r.pin_iv, r.pin_tag) || '••••••••••••',
        instruction: r.instruction,
      });
      g.quantity = g.pins.length;
    }

    const grouped = requestIds.map((rid) => map.get(rid)).filter(Boolean);

    /* Step 4 — flat list (backward compatible) */
    const cards = [];
    for (const g of grouped) {
      g.pins.forEach((p, i) => {
        cards.push({
          id: p.id,
          request_id: g.request_id,
          card_name: g.card_name,
          serial_no: p.serial_no,
          pin: p.pin,
          instruction: p.instruction,
          created_at: g.created_at,
          order_index: i + 1,
          order_total: g.quantity,
        });
      });
    }

    return res.json({
      success: true,
      count: cards.length,
      orders: grouped.length,
      grouped,
      cards,
    });
  } catch (err) {
    console.error('exampins/my-pins error:');
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* ═════════════════════════════════════════════════════════════
   GET /exampins/view/:requestId
   ═════════════════════════════════════════════════════════════ */
router.get('/view/:requestId', async (req, res) => {
  try {
    if (!req.session?.user) return res.status(401).json({ success: false, msg: 'Unauthorized' });

    const uid = req.session.user.uid;
    if (!(await pool.query('SELECT 1 FROM users WHERE uid=$1 AND NOT coalesce(is_locked,false)', [uid])).rowCount) return res.status(403).json({success:false,msg:'Account unavailable.'});
    const { requestId } = req.params;

    const txRes = await pool.query(
      `SELECT id, request_id, product, amount, status,
              reference, transaction_ref, units, created_at
         FROM transactions
        WHERE uid = $1
          AND type = 'exampin' AND lower(status) IN ('success','successful','completed','delivered')
          AND (request_id = $2 OR reference = $2 OR transaction_ref = $2)
        LIMIT 1`,
      [uid, requestId],
    );

    if (!txRes.rows[0]) return res.status(404).json({ success: false, msg: 'Purchase not found' });

    const tx = txRes.rows[0];

    const cardRes = await pool.query(
      `SELECT id, service_name, serial, instruction,
              pin_cipher, pin_iv, pin_tag, created_at
         FROM epin_vouchers
        WHERE request_id = $1
          AND uid = $2
          AND service_type = $3
        ORDER BY id ASC`,
      [tx.request_id, uid, SERVICE_TYPE],
    );

    const cards = cardRes.rows.map((c, i) => ({
      id: c.id,
      card_name: c.service_name,
      serial_no: c.serial,
      pin: decryptPin(c.pin_cipher, c.pin_iv, c.pin_tag) || 'Decryption failed',
      instruction: c.instruction,
      order_index: i + 1,
      order_total: cardRes.rows.length,
    }));

    return res.json({
      success: true,
      transaction: {
        request_id: tx.request_id,
        product: tx.product,
        amount: tx.amount,
        status: tx.status,
        quantity: tx.units || cards.length,
        reference: tx.reference || tx.transaction_ref,
        created_at: tx.created_at,
      },
      cards,
    });
  } catch (err) {
    console.error('exampins/view error:');
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* ═════════════════════════════════════════════════════════════
   POST /exampins/purchase
   ═════════════════════════════════════════════════════════════ */
router.post('/purchase', async (req, res) => {
  let reserved = null;
  const client = await pool.connect().catch(() => null);
  if (!client) return require('../lib/unavailable')(req, res);
  let released = false;
  const safeRelease = () => {
    if (!released) {
      released = true;
      client.release();
    }
  };

  try {
    if (!req.session?.user) {
      safeRelease();
      return res.status(401).json({ success: false, msg: 'Unauthorized' });
    }

    const uid = req.session.user.uid;
    let { card_type_id, quantity, pin } = req.body || {};
    card_type_id = String(card_type_id || '').trim();
    const qty = Number(quantity);

    /* ── Validation ── */
    if (!card_type_id || !qty || !Number.isSafeInteger(qty)) {
      safeRelease();
      return res.status(400).json({ success: false, msg: 'card_type_id and quantity are required' });
    }
    if (qty < 1 || qty > 100) {
      safeRelease();
      return res.status(400).json({ success: false, msg: 'Quantity must be between 1 and 100' });
    }
    if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) {
      safeRelease();
      return res.status(400).json({ success: false, msg: 'Transaction PIN is required' });
    }
    if (!EXAMPIN_TOKEN) {
      safeRelease();
      return res.status(500).json({ success: false, msg: 'Exam-pin provider not configured' });
    }

    const requestId = fulfillment.reference('exampin', uid, req.body.request_id);
    if (!requestId)
      return res.status(400).json({ success: false, msg: 'Refresh for a new purchase reference.' });
    /* ── 1. Lock user · verify PIN · read balance ── */
    await client.query('BEGIN');

    const uRes = await client.query(
      'SELECT balance, pin, is_locked FROM users WHERE uid=$1 FOR UPDATE',
      [uid],
    );
    const user = uRes.rows[0];

    if (!user) {
      await client.query('ROLLBACK');
      safeRelease();
      return res.status(404).json({ success: false, msg: 'User not found' });
    }
    if (user.is_locked) {
      await client.query('ROLLBACK');
      safeRelease();
      return res.status(423).json({ success: false, msg: 'Account is locked' });
    }

    const validPin = await bcrypt.compare(String(pin), user.pin || '');
    if (!validPin) {
      await client.query('ROLLBACK');
      safeRelease();
      return res.status(400).json({ success: false, msg: 'Invalid PIN' });
    }

    const balanceBefore = toMoney(user.balance);

    /* ── 2. Pricing from local synced table ── */
    const priceRes = await client.query(
      `SELECT card_name, provider_amount, user_price, availability
         FROM ${PRODUCTS_TABLE}
        WHERE card_type_id = $1 FOR SHARE`,
      [card_type_id],
    );
    const card = priceRes.rows[0];

    if (!card) {
      await client.query('ROLLBACK');
      safeRelease();
      return res.status(400).json({ success: false, msg: 'Invalid card type' });
    }
    if (!/^in stock$/i.test(card.availability || '') || !(Number(card.user_price) > 0)) {
      await client.query('ROLLBACK');
      safeRelease();
      return res.status(400).json({
        success: false,
        msg: `${card.card_name} is currently out of stock`,
      });
    }

    const providerUnit = toMoney(card.provider_amount);
    const userUnit = toMoney(card.user_price);

    if (!(providerUnit > 0) || !(userUnit > 0)) {
      await client.query('ROLLBACK');
      safeRelease();
      return res.status(400).json({ success: false, msg: 'Pricing error. Contact support.' });
    }

    if (
      req.body.quoted_price !== userUnit ||
      (await client.query('SELECT 1 FROM transactions WHERE request_id=$1', [requestId])).rowCount
    ) {
      await client.query('ROLLBACK');
      return res
        .status(409)
        .json({
          success: false,
          msg: 'Check your order history and refresh the price before continuing.',
        });
    }
    const totalProvider = toMoney(providerUnit * qty);
    const totalUser = toMoney(userUnit * qty);

    if (balanceBefore < totalUser) {
      await client.query('ROLLBACK');
      safeRelease();
      return res.status(402).json({
        success: false,
        msg: `Insufficient balance. Need ₦${totalUser}, have ₦${balanceBefore}`,
      });
    }

    const balanceAfter = toMoney(balanceBefore - totalUser);

    /* ── 3. Debit wallet + create pending transaction ── */
    await client.query('UPDATE users SET balance=$1 WHERE uid=$2', [balanceAfter, uid]);

    const txInsert = await client.query(
      `INSERT INTO transactions
        (request_id, uid, provider, type, status,
         amount, amount_charged, discount,
         balance_before, balance_after,
         product, service_id, reference,
         message, units, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())
       RETURNING id`,
      [
        requestId,
        uid,
        'naijaresultpins',
        'exampin',
        'processing',
        totalUser,
        totalUser,
        0,
        balanceBefore,
        balanceAfter,
        card.card_name,
        card_type_id,
        requestId,
        'Purchase initiated',
        qty,
      ],
    );

    const txId = txInsert.rows[0].id;
    reserved = requestId;
    await client.query('COMMIT');
    safeRelease(); // main client no longer needed

    /* ── 4. Call provider ── */
    let provJson;
    try {
      const resp = await fetch(`${EXAMPIN_BASE}/exam-card/buy`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${EXAMPIN_TOKEN}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ card_type_id, quantity: String(qty) }),
        signal: AbortSignal.timeout(25000),
      });

      const text = await resp.text();
      try {
        provJson = JSON.parse(text || '{}');
      } catch {
        provJson = {};
      }

      if (
        resp.status < 500 &&
        resp.status !== 202 &&
        provJson?.status === false &&
        ['011', '012', '013'].includes(String(provJson.code)) &&
        !provJson.cards?.length &&
        !provJson.reference
      ) {
        await refundUser(uid, totalUser, txId, 'Exam provider declined before issuance');
        return res
          .status(422)
          .json({
            success: false,
            status: 'refunded',
            request_id: requestId,
            msg: 'Provider declined the order. Funds returned.',
          });
      }
      if (
        !resp.ok ||
        resp.status === 202 ||
        ![true, 'success'].includes(provJson?.status) ||
        provJson.error
      )
        return fulfillment.pending(res, requestId);
    } catch {
      return fulfillment.pending(res, requestId);
    }
    /* ── 5. Store pins ── */
    const cards = Array.isArray(provJson.cards) ? provJson.cards : [];
    const providerRef = provJson.reference || null;
    const providerMsg = 'Exam PINs issued';
    if (
      !providerRef ||
      cards.length !== qty ||
      cards.some(
        (c) => typeof c?.pin !== 'string' || !c.pin.trim() || !String(c.serial_no || '').trim(),
      ) ||
      new Set(cards.map((c) => String(c.serial_no))).size !== qty ||
      new Set(cards.map((c) => c.pin)).size !== qty ||
      (provJson.amount != null && toMoney(provJson.amount) !== totalProvider)
    )
      return fulfillment.pending(res, requestId);
    await fulfillment.store(
      pool,
      'exam',
      uid,
      requestId,
      cards.map((c) => ({ pin: c.pin, serial: String(c.serial_no) })),
    );
    let storedCount = 0;
    const c3 = await pool.connect();
    try {
      await c3.query('BEGIN');

      const locked = await c3.query(
        "SELECT id FROM transactions WHERE id=$1 AND status='processing' AND uid=$2 AND type='exampin' FOR UPDATE",
        [txId, uid],
      );
      if (locked.rowCount !== 1) throw Error('Order closed');
      for (const c of [...cards].sort((a, b) =>
        String(a.serial_no).localeCompare(String(b.serial_no)),
      )) {
        const pinPlain = c.pin,
          serial = String(c.serial_no);
        await c3.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          'exam:' + card.card_name + ':' + serial,
        ]);
        if (
          (
            await c3.query(
              'SELECT 1 FROM epin_vouchers WHERE service_type=$1 AND service_name=$2 AND serial=$3',
              [SERVICE_TYPE, card.card_name, serial],
            )
          ).rowCount
        )
          throw Error('Serial requires reconciliation');
        const { enc, iv, tag } = encryptPin(pinPlain);

        /* ✅ service_type tags this as an EXAM pin */
        await c3.query(
          `INSERT INTO epin_vouchers
             (request_id, uid, service_name, service_type,
              value, serial, instruction,
              pin_cipher, pin_iv, pin_tag, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())`,
          [requestId, uid, card.card_name, SERVICE_TYPE, providerUnit, serial, null, enc, iv, tag],
        );
        storedCount++;
      }

      if (storedCount !== qty) throw Error('Incomplete issue');
      await c3.query(
        "UPDATE transactions SET status='success',reference=$1,message=$2,units=$3 WHERE id=$4",
        [providerRef, providerMsg, storedCount, txId],
      );
      await c3.query('COMMIT');
    } catch {
      await c3.query('ROLLBACK');
      return fulfillment.pending(res, requestId);
    } finally {
      c3.release();
    }
    /* ── 5c. Referral hook ── */
    if (req.app?.locals?.recordReferralTransaction) {
      req.app.locals
        .recordReferralTransaction(uid, totalUser, requestId)
        .catch((e) => console.error('Referral hook:', e.message));
    }

    /* ── 6. Respond ── */
    return res.json({
      success: true,
      msg: providerMsg,
      request_id: requestId,
      reference: providerRef || requestId,
      card_type_id,
      card_name: card.card_name,
      quantity: qty,
      stored: storedCount,
      unit_price: userUnit,
      total_charged: totalUser,
      balance_before: balanceBefore,
      balance_after: balanceAfter,
      status: 'success',
      transaction_date: provJson.transaction_date || new Date().toISOString(),
      cards: req.body.library_only === true ? [] : cards.map((c, i) => ({
        pin: c.pin,
        serial_no: c.serial_no,
        order_index: i + 1,
        order_total: cards.length,
      })),
    });
  } catch (err) {
    if (!released)
      try {
        await client.query('ROLLBACK');
      } catch {}
    if (reserved) return fulfillment.pending(res, reserved);
    res.status(500).json({ success: false, msg: 'Server error' });
  } finally {
    safeRelease();
  }
});

router.readIssued = decryptPin;
router.syncCatalogue = performAutoSync;
module.exports = router;
