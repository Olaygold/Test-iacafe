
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
router.use(['/services','/order'],(req,res,next)=>EXO_API_KEY&&/^https:\/\//i.test(EXO_API_URL)?next():require('../../lib/unavailable')(req,res));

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
      WHERE active = TRUE AND price_ngn_per_1k>0 AND min>0 AND max>=min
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
//  Ambiguous provider outcomes remain reserved for reconciliation.
//
//  Body: { serviceId, link, quantity, comments? }
//  Response: { success, id, order_id, amount_ngn, balance_after }
// ══════════════════════════════════════════════════════════════

router.post('/order', async (req, res) => {
  const client=await pool.connect().catch(()=>null);
  if(!client)return require('../../lib/unavailable')(req,res);
  let reserved=false,orderId;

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

    const {requestId:reference,quotedRate,pin}=req.body;
    if(typeof reference!=='string'||!/^[-a-f0-9]{36}$/i.test(reference)||typeof link!=='string'||link.length>2048||!(/^(?:@?[a-zA-Z0-9_.-]{1,100}|https?:\/\/[^\s<>]+)$/.test(link.trim())))return res.status(400).json({success:false,msg:'Enter a valid link or username and refresh your quote.'});
    if(link.includes('://')){try{const url=new URL(link);if(url.username||url.password)throw Error();}catch{return res.status(400).json({success:false,msg:'Invalid link'});}}
    const requestId='SMM_'+crypto.createHash('sha256').update(uid+':'+reference).digest('hex').slice(0,32);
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
    if (!Number.isSafeInteger(qty) || qty < 1) {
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

    if (!Number.isFinite(amountNgn)||amountNgn <= 0) {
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
      'SELECT balance,pin FROM users WHERE uid = $1 AND is_locked IS NOT TRUE FOR UPDATE',
      [uid]
    );

    if (!userRows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success : false,
        msg     : 'User account not found'
      });
    }

    const reject=async(code,msg)=>{await client.query('ROLLBACK');return res.status(code).json({success:false,msg});};
    if(!userRows[0].pin||typeof pin!=='string'||!/^\d{4}$/.test(pin)||!await require('bcrypt').compare(pin,userRows[0].pin))return await reject(403,'Enter your transaction PIN');
    if((await client.query('SELECT 1 FROM transactions WHERE request_id=$1',[requestId])).rowCount)return await reject(409,'Order already submitted. Check your orders.');
    if(quotedRate!==Number(svc.price_ngn_per_1k)||!(await client.query('SELECT id FROM smm_services WHERE id=$1 AND active AND price_ngn_per_1k=$2 AND min<=$3 AND max>=$3 AND provider_service_id=$4 AND type IS NOT DISTINCT FROM $5 FOR SHARE',[svc.id,quotedRate,qty,svc.provider_service_id,svc.type])).rowCount)return await reject(409,'Service changed. Refresh before continuing.');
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
      VALUES ($1,'smm_order','processing',$2,0,$3,$4,$5,$6)
    `, [uid, amountNgn, balanceBefore, balanceAfter, trxRef, requestId]);

    orderId=localOrderId;
    await client.query('INSERT INTO cafe_ops.social_orders(order_id,request_id,uid) VALUES($1,$2,$3)',[orderId,requestId,uid]);
    await client.query('COMMIT');reserved=true;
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

    const providerId=Number(provResp?.order);
    if(!Number.isSafeInteger(providerId)||providerId<1||provResp?.error)throw Error('Unconfirmed order');
    await client.query('UPDATE smm_orders SET provider_order_id=$1 WHERE id=$2',[providerId,localOrderId]);
    return res.status(202).json({success:true,status:'processing',id:localOrderId,request_id:requestId,amount_ngn:amountNgn,balance_after:balanceAfter,msg:'Order accepted; delivery is pending.'});
  }catch(err){
    if(reserved)return res.status(202).json({success:false,status:'processing',id:orderId,msg:'Delivery unconfirmed. Check Orders before trying again.'});
    try{await client.query('ROLLBACK');}catch{}
    return res.status(503).json({success:false,msg:'Could not confirm order. Check history before retrying.'});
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

    if(!stat?.status)return res.status(503).json({success:false,msg:'Status unavailable'});
    const saved=await require('../../lib/social').update(pool,uid,localId,stat);
    res.json({success:true,provider:{status:saved||stat.status,start_count:stat.start_count,remains:stat.remains}});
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
    if(!resp?.refill||resp.error)return res.status(502).json({success:false,msg:'Refill not confirmed'});
    res.json({success:true,refill:resp.refill});

  } catch (err) {
    console.error('[SMM /refill] Error:', err.message);
    res.status(500).json({
      success : false,
      msg     : 'Refill not confirmed. Check the order.'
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

    const accepted=cancellable.filter(item=>Array.isArray(resp)&&resp.some(r=>String(r.order)===String(item.provider_order_id)&&Number(r.cancel)===1)).map(r=>r.id);
    res.status(accepted.length?202:409).json({success:accepted.length>0,accepted,msg:accepted.length?'Cancellation requested. Check order status.':'Cancellation not confirmed.'});
  } catch (err) {
    console.error('[SMM /cancel] Error:', err.message);
    res.status(500).json({
      success : false,
      msg     : 'Cancellation not confirmed. Check the order.'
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
