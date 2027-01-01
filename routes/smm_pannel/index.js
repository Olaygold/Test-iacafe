
// routes/smm_pannel/index.js
//
// This handles all user-facing SMM panel actions:
//  - Browse services (prices already in NGN from admin sync)
//  - Place an order  (deducts user wallet in NGN)
//  - Check order status (single + live polling)
//  - Request refill  (if service supports it)
//  - Cancel order    (if service supports it)
//  - View recent orders
//
// Prices come from smm_services.price_ngn_per_1k
// which is calculated by the admin sync with:
//   live NGN/USD rate + 10% profit margin
// So this file does NOT touch FX rates or markups at all.

'use strict';

const express = require('express');
const router  = express.Router();
const axios   = require('axios');
const qs      = require('qs');
const crypto  = require('crypto');
const { pool } = require('../../db');

// ─── Provider credentials from .env ───────────────────────────
const EXO_API_URL = process.env.EXO_API_URL;
const EXO_API_KEY = process.env.EXO_API_KEY;

// ══════════════════════════════════════════════════════════════
//  MIDDLEWARE — make sure user is logged in
//  Checks req.session.user exists before any route runs
// ══════════════════════════════════════════════════════════════

function ensureAuth(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({
      success : false,
      msg     : 'Please log in to continue'
    });
  }
  next();
}

// All routes below require login
router.use(ensureAuth);

// ══════════════════════════════════════════════════════════════
//  HELPER — call ExoSupplier provider API
//  Sends a POST request to the provider with given payload
//  Returns the parsed JSON response
// ══════════════════════════════════════════════════════════════

async function providerCall(payload) {
  if (!EXO_API_URL || !EXO_API_KEY) {
    throw new Error(
      'Provider credentials missing. ' +
      'Check EXO_API_URL and EXO_API_KEY in your .env file'
    );
  }

  const body = qs.stringify({ key: EXO_API_KEY, ...payload });

  const resp = await axios.post(EXO_API_URL, body, {
    headers : { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout : 30000, // 30 second timeout
  });

  return resp.data;
}

// ══════════════════════════════════════════════════════════════
//  HELPER — generate a unique transaction reference
//  e.g. SMM_A1B2C3D4E5F6
// ══════════════════════════════════════════════════════════════

function randomRef() {
  return 'SMM_' + crypto.randomBytes(6).toString('hex').toUpperCase();
}

// ══════════════════════════════════════════════════════════════
//  HELPER — generate a unique request ID
//  Format: smm_<uid>_<timestamp>_<random>
//  e.g.    smm_42_20240115143022_007
// ══════════════════════════════════════════════════════════════

function makeRequestId(uid) {
  const d   = new Date();
  const pad = n => String(n).padStart(2, '0');
  const ts  = [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate()),
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds()),
  ].join('');
  const rand = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  return `smm_${uid}_${ts}_${rand}`;
}

// ══════════════════════════════════════════════════════════════
//  HELPER — calculate how much NGN a user pays
//
//  price_ngn_per_1k = NGN price per 1000 units (already has
//                     profit margin baked in from admin sync)
//
//  Formula:
//    total = (quantity / 1000) × price_ngn_per_1k
//
//  Example:
//    quantity        = 500
//    price_ngn_per_1k = ₦800
//    total           = (500/1000) × 800 = ₦400
// ══════════════════════════════════════════════════════════════

function calcAmount(quantity, priceNgnPer1k) {
  return Number(
    ((Number(quantity) / 1000) * Number(priceNgnPer1k)).toFixed(2)
  );
}

// ══════════════════════════════════════════════════════════════
//  GET /api/smm/services
//
//  Returns all active services with their NGN prices.
//  Prices are already calculated by admin daily sync.
//  Groups by category for the frontend dropdowns.
//
//  Response: { success, services: [...] }
// ══════════════════════════════════════════════════════════════

router.get('/services', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT
        id,
        provider_service_id,
        category,
        name,
        type,
        min,
        max,
        cancelable,
        refill,
        dripfeed,
        price_ngn_per_1k,
        price_ngn_per_1k_api,
        provider_rate_usd_per_1k,
        fx_rate_used
      FROM smm_services
      WHERE active = TRUE
      ORDER BY category, name
    `);

    // Format each service for the frontend
    const services = rows.map(r => ({
      id                   : r.id,
      provider_service_id  : r.provider_service_id,
      category             : r.category,
      name                 : r.name,
      type                 : r.type || 'Default',
      min                  : Number(r.min),
      max                  : Number(r.max),
      cancelable           : !!r.cancelable,
      refill               : !!r.refill,
      dripfeed             : !!r.dripfeed,

      // This is what the user pays — NGN per 1000 units
      // Already includes profit margin from admin sync
      rate_ngn_per_1k      : Number(r.price_ngn_per_1k || 0),

      // Keep USD rate just for display if needed
      rate_usd_per_1k      : Number(r.provider_rate_usd_per_1k || 0),
    }));

    res.json({ success: true, services });

  } catch (err) {
    console.error('[SMM /services] Error:', err.message);
    res.status(500).json({
      success : false,
      msg     : 'Could not load services. Please try again.'
    });
  }
});

// ══════════════════════════════════════════════════════════════
//  POST /api/smm/order
//
//  Places a new SMM order.
//  Flow:
//   1. Validate inputs
//   2. Load service + price from DB
//   3. Calculate NGN cost
//   4. Check user has enough balance
//   5. Deduct balance from wallet
//   6. Log the transaction
//   7. Send order to ExoSupplier
//   8. Save order with provider order ID
//   9. Commit everything
//
//  If the provider call fails → rollback wallet deduction
//
//  Body: { serviceId, link, quantity, comments? }
//  Response: { success, id, order_id, amount_ngn, balance_after }
// ══════════════════════════════════════════════════════════════

router.post('/order', async (req, res) => {
  const client = await pool.connect();

  try {
    const uid = req.session.user.uid;
    const {
      serviceId,
      link,
      quantity,
      comments, // only for "Custom Comments" type services
    } = req.body;

    // ── Step 1: Basic input validation ────────────────────────
    if (!serviceId) {
      return res.status(400).json({
        success : false,
        msg     : 'Please select a service'
      });
    }

    if (!link || !String(link).trim()) {
      return res.status(400).json({
        success : false,
        msg     : 'Please provide the target link or username'
      });
    }

    // ── Step 2: Load service from database ────────────────────
    const { rows: svcRows } = await client.query(`
      SELECT
        id, provider_service_id, name, category, type,
        min, max, cancelable, refill, price_ngn_per_1k
      FROM smm_services
      WHERE id = $1 AND active = TRUE
      LIMIT 1
    `, [serviceId]);

    if (!svcRows[0]) {
      return res.status(404).json({
        success : false,
        msg     : 'Service not found or no longer available'
      });
    }

    const svc      = svcRows[0];
    const isCustom = (svc.type || '').toLowerCase().includes('custom');

    // ── Step 3: Work out the quantity ─────────────────────────
    // For custom comments — quantity = number of comment lines
    // For everything else — quantity is what user typed
    let qty;
    if (isCustom) {
      if (!comments || !String(comments).trim()) {
        return res.status(400).json({
          success : false,
          msg     : 'Please enter your custom comments (one per line)'
        });
      }
      const lines = String(comments)
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean);
      qty = lines.length;
    } else {
      qty = Number(quantity);
    }

    // ── Step 4: Validate quantity against service limits ──────
    if (!qty || isNaN(qty) || qty < 1) {
      return res.status(400).json({
        success : false,
        msg     : 'Please enter a valid quantity'
      });
    }

    if (qty < Number(svc.min)) {
      return res.status(400).json({
        success : false,
        msg     : `Minimum quantity for this service is ${Number(svc.min).toLocaleString()}`
      });
    }

    if (qty > Number(svc.max)) {
      return res.status(400).json({
        success : false,
        msg     : `Maximum quantity for this service is ${Number(svc.max).toLocaleString()}`
      });
    }

    // ── Step 5: Calculate cost in NGN ─────────────────────────
    // price_ngn_per_1k already includes profit margin
    // Simple: (qty / 1000) × price_ngn_per_1k
    const amountNgn = calcAmount(qty, svc.price_ngn_per_1k);

    if (amountNgn <= 0) {
      return res.status(400).json({
        success : false,
        msg     : 'Could not calculate price. Please try again.'
      });
    }

    // ── Step 6: Begin database transaction ────────────────────
    await client.query('BEGIN');

    // Lock the user row so no concurrent orders can
    // both see the same balance and both pass the check
    const { rows: userRows } = await client.query(
      'SELECT balance FROM users WHERE uid = $1 FOR UPDATE',
      [uid]
    );

    if (!userRows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success : false,
        msg     : 'User account not found'
      });
    }

    const balanceBefore = Number(userRows[0].balance || 0);

    // ── Step 7: Check wallet balance ──────────────────────────
    if (balanceBefore < amountNgn) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success : false,
        msg     : `Insufficient balance. You need ${fmt(amountNgn)} but your wallet has ${fmt(balanceBefore)}`
      });
    }

    const balanceAfter = Number((balanceBefore - amountNgn).toFixed(2));

    // ── Step 8: Deduct from wallet ────────────────────────────
    await client.query(
      'UPDATE users SET balance = $1 WHERE uid = $2',
      [balanceAfter, uid]
    );

    // ── Step 9: Save order to database (no provider ID yet) ───
    const trxRef   = randomRef();
    const requestId = makeRequestId(uid);

    const { rows: orderRows } = await client.query(`
      INSERT INTO smm_orders (
        uid,
        service_id,
        provider_service_id,
        link,
        comments,
        quantity,
        status,
        amount_ngn,
        cancelable,
        created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,'processing',$7,$8,NOW())
      RETURNING id
    `, [
      uid,
      svc.id,
      svc.provider_service_id,
      String(link).trim(),
      isCustom ? String(comments).trim() : null,
      qty,
      amountNgn,
      !!svc.cancelable,
    ]);

    const localOrderId = orderRows[0].id;

    // ── Step 10: Log the transaction ──────────────────────────
    await client.query(`
      INSERT INTO transactions
        (uid, type, status, amount, fee,
         balance_before, balance_after,
         transaction_ref, request_id)
      VALUES ($1,'smm_order','success',$2,0,$3,$4,$5,$6)
    `, [uid, amountNgn, balanceBefore, balanceAfter, trxRef, requestId]);

    // ── Step 11: Send order to ExoSupplier ───────────────────
    // Build the payload based on service type
    let providerPayload;

    if (isCustom) {
      // Custom Comments — send the comments text
      providerPayload = {
        action   : 'add',
        service  : svc.provider_service_id,
        link     : String(link).trim(),
        comments : String(comments).trim(),
      };
    } else {
      // Standard order — send link + quantity
      providerPayload = {
        action   : 'add',
        service  : svc.provider_service_id,
        link     : String(link).trim(),
        quantity : qty,
      };
    }

    const provResp = await providerCall(providerPayload);

    // Provider must return an order ID
    if (!provResp || !provResp.order) {
      throw new Error(
        typeof provResp === 'object'
          ? (provResp.error || 'Provider did not return an order ID')
          : 'Invalid response from provider'
      );
    }

    const providerOrderId = Number(provResp.order);

    // ── Step 12: Save provider order ID to our order ──────────
    await client.query(
      'UPDATE smm_orders SET provider_order_id = $1 WHERE id = $2',
      [providerOrderId, localOrderId]
    );

    // ── Step 13: Commit everything ────────────────────────────
    await client.query('COMMIT');

    // Return success to frontend
    res.json({
      success      : true,
      id           : localOrderId,       // our internal order ID
      order_id     : providerOrderId,    // ExoSupplier order ID
      amount_ngn   : amountNgn,          // what was charged in NGN
      balance_after: balanceAfter,       // new wallet balance
      msg          : 'Order placed successfully!'
    });

  } catch (err) {
    // Something went wrong — roll back wallet deduction
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[SMM /order] Error:', err.message);
    res.status(500).json({
      success : false,
      msg     : err.message || 'Order failed. Please try again.'
    });

  } finally {
    client.release();
  }
});

// ══════════════════════════════════════════════════════════════
//  GET /api/smm/orders
//
//  Returns the last 20 orders for the logged-in user.
//  Used to populate the "Recent Orders" section.
//
//  Response: { success, orders: [...] }
// ══════════════════════════════════════════════════════════════

router.get('/orders', async (req, res) => {
  try {
    const uid = req.session.user.uid;

    const { rows } = await pool.query(`
      SELECT
        o.id,
        o.provider_order_id,
        o.link,
        o.quantity,
        o.amount_ngn,
        o.status,
        o.start_count,
        o.remains,
        o.cancelable,
        o.created_at,
        s.name        AS service_name,
        s.refill      AS refill,
        s.cancelable  AS svc_cancelable
      FROM smm_orders o
      JOIN smm_services s ON s.id = o.service_id
      WHERE o.uid = $1
      ORDER BY o.created_at DESC
      LIMIT 20
    `, [uid]);

    const orders = rows.map(r => ({
      id               : r.id,
      provider_order_id: r.provider_order_id,
      link             : r.link,
      quantity         : Number(r.quantity || 0),
      amount_ngn       : Number(r.amount_ngn || 0),
      status           : r.status || 'processing',
      start_count      : r.start_count,
      remains          : r.remains,

      // Can this order be refilled?
      // Only if the service supports refill
      refill           : !!r.refill,

      // Can this order be cancelled?
      // Only if service allows AND order not finished
      cancelable       : !!(r.svc_cancelable && r.cancelable),

      service_name     : r.service_name,
      created_at       : r.created_at,
    }));

    res.json({ success: true, orders });

  } catch (err) {
    console.error('[SMM /orders] Error:', err.message);
    res.status(500).json({
      success : false,
      msg     : 'Could not load orders. Please try again.'
    });
  }
});

// ══════════════════════════════════════════════════════════════
//  GET /api/smm/status/:id
//
//  Checks the live status of ONE order from ExoSupplier.
//  Used by the frontend 30-second polling for live updates.
//  Also saves the latest status/remains to our database.
//
//  Params:  id = our internal smm_orders.id
//  Response: { success, provider: { status, remains, ... } }
// ══════════════════════════════════════════════════════════════

router.get('/status/:id', async (req, res) => {
  try {
    const uid      = req.session.user.uid;
    const localId  = Number(req.params.id);

    // Load the order — make sure it belongs to this user
    const { rows } = await pool.query(
      `SELECT id, provider_order_id
       FROM smm_orders
       WHERE id = $1 AND uid = $2
       LIMIT 1`,
      [localId, uid]
    );

    if (!rows[0]) {
      return res.status(404).json({
        success : false,
        msg     : 'Order not found'
      });
    }

    if (!rows[0].provider_order_id) {
      return res.status(400).json({
        success : false,
        msg     : 'Order is still being submitted to provider'
      });
    }

    // Ask ExoSupplier for the current status
    const stat = await providerCall({
      action : 'status',
      order  : rows[0].provider_order_id,
    });

    // Save latest status to our database
    // So we always have a local copy of the current state
    await pool.query(`
      UPDATE smm_orders
      SET
        status      = $1,
        start_count = $2,
        remains     = $3,
        updated_at  = NOW()
      WHERE id = $4
    `, [
      (stat.status || 'processing').toLowerCase(),
      stat.start_count || null,
      stat.remains     || null,
      localId,
    ]);

    res.json({ success: true, provider: stat });

  } catch (err) {
    console.error('[SMM /status] Error:', err.message);
    res.status(500).json({
      success : false,
      msg     : 'Could not check order status. Please try again.'
    });
  }
});

// ══════════════════════════════════════════════════════════════
//  POST /api/smm/refill
//
//  Requests a refill for an order that has dropped.
//  Only works if the service has refill = true.
//
//  Body:     { orderId }  ← our internal smm_orders.id
//  Response: { refill: <refillId> }
// ══════════════════════════════════════════════════════════════

router.post('/refill', async (req, res) => {
  try {
    const uid     = req.session.user.uid;
    const orderId = Number(req.body.orderId);

    if (!orderId) {
      return res.status(400).json({
        success : false,
        msg     : 'Order ID is required'
      });
    }

    // Load order — check it belongs to this user
    // and that the service actually supports refill
    const { rows } = await pool.query(`
      SELECT o.id, o.provider_order_id, s.refill AS svc_refill
      FROM smm_orders o
      JOIN smm_services s ON s.id = o.service_id
      WHERE o.id = $1 AND o.uid = $2
      LIMIT 1
    `, [orderId, uid]);

    if (!rows[0]) {
      return res.status(404).json({
        success : false,
        msg     : 'Order not found'
      });
    }

    if (!rows[0].svc_refill) {
      return res.status(400).json({
        success : false,
        msg     : 'This service does not support refills'
      });
    }

    if (!rows[0].provider_order_id) {
      return res.status(400).json({
        success : false,
        msg     : 'Order is not yet confirmed with the provider'
      });
    }

    // Send refill request to ExoSupplier
    const resp = await providerCall({
      action : 'refill',
      order  : rows[0].provider_order_id,
    });

    // resp = { refill: <id> }
    res.json({ success: true, refill: resp.refill });

  } catch (err) {
    console.error('[SMM /refill] Error:', err.message);
    res.status(500).json({
      success : false,
      msg     : err.message || 'Refill request failed. Please try again.'
    });
  }
});

// ══════════════════════════════════════════════════════════════
//  POST /api/smm/cancel
//
//  Cancels one or more orders.
//  Only works if the service has cancelable = true
//  and the order is still active (not completed/failed).
//
//  Body:     { orderIds: [1, 2, 3] }  ← our internal IDs
//  Response: array of { order, cancel } from provider
// ══════════════════════════════════════════════════════════════

router.post('/cancel', async (req, res) => {
  try {
    const uid      = req.session.user.uid;
    const orderIds = req.body.orderIds;

    // Validate input
    if (!Array.isArray(orderIds) || !orderIds.length) {
      return res.status(400).json({
        success : false,
        msg     : 'Please provide at least one order ID'
      });
    }

    // Load the orders — only get ones that:
    //  1. Belong to this user
    //  2. Have a provider order ID
    //  3. Are in a cancellable state (not already done)
    const { rows } = await pool.query(`
      SELECT
        o.id,
        o.provider_order_id,
        o.status,
        o.cancelable,
        s.cancelable AS svc_cancelable
      FROM smm_orders o
      JOIN smm_services s ON s.id = o.service_id
      WHERE
        o.uid = $1
        AND o.id = ANY($2::bigint[])
        AND o.provider_order_id IS NOT NULL
        AND o.status NOT IN ('completed', 'failed', 'cancelled', 'canceled')
    `, [uid, orderIds.map(Number)]);

    if (!rows.length) {
      return res.status(400).json({
        success : false,
        msg     : 'No cancellable orders found'
      });
    }

    // Only cancel orders where BOTH the service AND
    // the order itself are marked as cancelable
    const cancellable = rows.filter(r => r.svc_cancelable && r.cancelable);

    if (!cancellable.length) {
      return res.status(400).json({
        success : false,
        msg     : 'None of the selected orders can be cancelled'
      });
    }

    // Get the provider order IDs to send to ExoSupplier
    const providerIds = cancellable.map(r => r.provider_order_id);

    // Send cancel request to ExoSupplier
    // Sends up to 100 order IDs at once (provider limit)
    const resp = await providerCall({
      action : 'cancel',
      orders : providerIds.join(','),
    });

    // Update our database for any successfully cancelled orders
    // resp is an array: [{ order: 9, cancel: 1 }, { order: 2, cancel: { error: '...' } }]
    if (Array.isArray(resp)) {
      for (const r of resp) {
        // cancel: 1 means success, cancel: { error: '...' } means failed
        const success = r.cancel && typeof r.cancel !== 'object';
        if (success) {
          // Find our local ID for this provider order ID
          const local = cancellable.find(
            c => String(c.provider_order_id) === String(r.order)
          );
          if (local) {
            await pool.query(
              `UPDATE smm_orders
               SET status = 'cancelled', updated_at = NOW()
               WHERE id = $1`,
              [local.id]
            );
          }
        }
      }
    }

    res.json({ success: true, results: resp });

  } catch (err) {
    console.error('[SMM /cancel] Error:', err.message);
    res.status(500).json({
      success : false,
      msg     : err.message || 'Cancel failed. Please try again.'
    });
  }
});

// ══════════════════════════════════════════════════════════════
//  HELPER — format NGN (used in error messages above)
// ══════════════════════════════════════════════════════════════

function fmt(n) {
  return '₦' + Number(n || 0).toLocaleString('en-NG', {
    minimumFractionDigits : 2,
    maximumFractionDigits : 2,
  });
}

module.exports = router;
