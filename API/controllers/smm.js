// Social API. Use local order IDs for status requests. The provider acceptance
// reserves funds; final fulfilment, ledger and outbox commit together.
// Only run polling on a dedicated jobs instance with reviewed contracts.
'use strict';

const axios = require('axios');
const qs = require('qs');
const { pool } = require('../../db');

const { payReq, conflict } = require('../utils/errors');
const responders = require('../utils/responders');
const { createOrder, updateStatus, refund, partialRefund } = require('./_createOrder');

// ─── Provider credentials from .env ───────────────────────────
const EXO_API_URL = process.env.EXO_API_URL;
const EXO_API_KEY = process.env.EXO_API_KEY;

// ══════════════════════════════════════════════════════════════
//  SMALL HELPERS
// ══════════════════════════════════════════════════════════════
function isSubscription(type) {
  return String(type || '')
    .toLowerCase()
    .includes('subscription');
}

function isCustomComments(type) {
  return String(type || '')
    .toLowerCase()
    .includes('custom');
}

function parseExpiryToISO(s) {
  if (!s) return null;
  const parts = String(s).split('/');
  if (parts.length !== 3) return null;
  const [d, m, y] = parts;
  if (!d || !m || !y) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function isoToProviderExpiry(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).split('-');
  if (!y || !m || !d) return null;
  return `${d}/${m}/${y}`;
}

// ══════════════════════════════════════════════════════════════
//  CALL EXOSUPPLIER PROVIDER API
// ══════════════════════════════════════════════════════════════
async function providerCall(payload) {
  if (!/^https:\/\//i.test(EXO_API_URL || '') || !EXO_API_KEY) {
    const e = new Error('Provider credentials missing (EXO_API_URL / EXO_API_KEY)');
    e.status = 500;
    throw e;
  }
  const data = qs.stringify({ key: EXO_API_KEY, ...payload });
  const resp = await axios.post(EXO_API_URL, data, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 30000,
    maxRedirects: 0,
  });
  if (resp.status !== 200) throw Error('Unconfirmed response');
  return resp.data;
}

// ══════════════════════════════════════════════════════════════
//  CALCULATE NGN COST
// ══════════════════════════════════════════════════════════════
function calcNGN(quantity, priceNgnPer1k) {
  return Number(((Number(quantity) / 1000) * Number(priceNgnPer1k)).toFixed(2));
}

// ══════════════════════════════════════════════════════════════
//  GET INPUT FROM REQUEST
// ══════════════════════════════════════════════════════════════
function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) return req.input;
  return { ...req.query, ...req.params, ...req.body };
}

// ══════════════════════════════════════════════════════════════
//  STATUS RECONCILIATION HELPERS
// ══════════════════════════════════════════════════════════════
//
//  mapProviderStatus(providerStatus)
//    Converts ExoSupplier status strings to our internal action.
//    Case-insensitive. Handles US/UK spellings.
//
//  Returns: { next, action }
//    next   → target status for api_transactions
//    action → 'complete' | 'partial' | 'refund' | 'none'
// ══════════════════════════════════════════════════════════════
function mapProviderStatus(providerStatus) {
  const s = String(providerStatus || '')
    .toLowerCase()
    .trim();

  if (['completed', 'complete', 'success', 'successful'].includes(s)) {
    return { next: 'completed-api', action: 'complete' };
  }
  if (s === 'partial') {
    return { next: 'completed-api', action: 'partial' };
  }
  if (['canceled', 'cancelled'].includes(s)) {
    return { next: 'refunded-api', action: 'refund' };
  }
  if (s === 'refunded') {
    return { next: 'refunded-api', action: 'refund' };
  }
  if (['failed', 'error', 'rejected'].includes(s)) {
    return { next: 'refunded-api', action: 'refund' };
  }
  // Anything else (in progress, pending, processing, awaiting, …) → no action
  return { next: 'processing-api', action: 'none' };
}

// ══════════════════════════════════════════════════════════════
// Only a confirmed, coherent provider outcome can advance a local order.
// The callback shares the API wallet transaction. Failure keeps the order retryable.
async function reconcileTransaction(order, stat) {
  const { uid, request_id: ref, provider_order_id: providerId } = order;
  if (!uid || !ref || !providerId || !stat || stat.error) return false;
  if ([stat.order, stat.order_id].some((id) => id != null && String(id) !== String(providerId)))
    return false;
  const count = (v) => (/^\d+$/.test(String(v)) && Number.isSafeInteger(Number(v)) ? Number(v) : null);
  const remains = count(stat.remains),
    start = count(stat.start_count),
    qty = count(order.quantity);
  if (stat.remains != null && remains === null) return false;
  const status = String(stat.status || '')
    .trim()
    .toLowerCase();
  const { action } = mapProviderStatus(status);
  const state =
    action === 'complete'
      ? 'completed'
      : action === 'refund'
        ? status.startsWith('cancel')
          ? 'cancelled'
          : 'failed'
        : status;
  const save = async (c, tx) => {
    if (tx.category !== 'smm' || Number(tx.amount_charged) !== Number(order.amount_ngn))
      throw Error('Order mismatch');
    const saved = await c.query(
      `UPDATE smm_orders SET status=$1,start_count=coalesce($2,start_count),remains=coalesce($3,remains),updated_at=now()
   WHERE id=$4 AND uid=$5 AND request_id=$6 AND provider_order_id=$7 AND lower(status)=ANY($8::text[]) AND quantity IS NOT DISTINCT FROM $9 AND amount_ngn=$10`,
      [
        state,
        start,
        remains,
        order.id,
        uid,
        ref,
        providerId,
        ACTIVE_STATUSES,
        order.quantity,
        order.amount_ngn,
      ],
    );
    if (saved.rowCount !== 1) throw Error('Order changed');
  };
  const fields = {
    provider: 'smm',
    provider_status: status,
    smm_order_id: order.id,
    start_count: start,
    remains,
  };
  if (action === 'complete' && (remains === null || remains === 0))
    return !!(await updateStatus(uid, ref, 'completed-api', fields, save));
  if (
    action === 'refund' &&
    qty > 0 &&
    remains === qty &&
    ['cancelled', 'canceled', 'refunded', 'failed', 'rejected'].includes(status)
  )
    return !!(await refund(uid, ref, 'provider_' + status, fields, save)).refunded;
  if (
    action === 'partial' &&
    process.env.SMM_PARTIAL_FINAL === 'true' &&
    qty > 0 &&
    remains > 0 &&
    remains < qty
  ) {
    const amount = Math.round(Number(order.amount_ngn) * 100);
    if (!Number.isSafeInteger(amount) || amount <= 0) return false;
    const cents = Number((BigInt(amount) * BigInt(remains) + BigInt(Math.floor(qty / 2))) / BigInt(qty));
    if (cents <= 0 || cents >= amount) return false;
    const result = await partialRefund(
      uid,
      ref,
      cents / 100,
      'partial_delivery',
      { ...fields, quantity: qty, delivered: qty - remains },
      save,
    );
    return !!result.ok;
  }
  if (action === 'none' && ACTIVE_STATUSES.includes(status)) {
    const updated = await pool.query(
      `UPDATE smm_orders SET status=$1,start_count=coalesce($2,start_count),remains=coalesce($3,remains),updated_at=now() WHERE id=$4 AND uid=$5 AND request_id=$6 AND provider_order_id=$7 AND lower(status)=ANY($8::text[])`,
      [status, start, remains, order.id, uid, ref, providerId, ACTIVE_STATUSES],
    );
    return updated.rowCount === 1;
  }
  return false;
}

//  GET /smm/services
// ══════════════════════════════════════════════════════════════
exports.services = async (req, res) => {
  const client = await pool.connect();
  try {
    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
    }

    const categoryFilter = input.category || input.cat || null;
    const searchFilter = input.search || input.query || input.q || null;

    let sql = `
      SELECT
        id, provider_service_id, category, name, type,
        min, max, cancelable, refill, dripfeed,
        price_ngn_per_1k, price_ngn_per_1k_api
      FROM smm_services
      WHERE active = TRUE
    `;
    const params = [];
    let i = 1;

    if (categoryFilter) {
      sql += ` AND LOWER(category) = LOWER($${i++})`;
      params.push(categoryFilter);
    }

    if (searchFilter) {
      sql += ` AND (
        LOWER(name)     LIKE LOWER($${i})
        OR
        LOWER(category) LIKE LOWER($${i})
      )`;
      params.push(`%${searchFilter}%`);
      i++;
    }

    sql += ' ORDER BY category, name';

    const { rows } = await client.query(sql, params);

    const services = rows.map((r) => ({
      id: r.id,
      provider_service_id: r.provider_service_id,
      category: r.category,
      name: r.name,
      type: r.type || 'Default',
      min: Number(r.min),
      max: Number(r.max),
      cancelable: !!r.cancelable,
      refill: !!r.refill,
      dripfeed: !!r.dripfeed,
      rate_ngn_per_1k: Number(r.price_ngn_per_1k_api || 0),
    }));

    const categories = [...new Set(services.map((s) => s.category))].sort();

    res.json({
      success: true,
      message: 'SMM services retrieved',
      count: services.length,
      categories,
      filters: { category: categoryFilter, search: searchFilter },
      data: { services },
    });
  } catch (err) {
    console.error('[SMM API] services error:', err.message);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Could not load services' },
    });
  } finally {
    client.release();
  }
};

// ══════════════════════════════════════════════════════════════
//  POST /smm/order
//
//  Response `order_id` is ALWAYS smm_orders.id — the same ID
//  the user will see in GET /smm/orders.
// ══════════════════════════════════════════════════════════════
exports.order = async (req, res) => {
  let client, reservation;
  try {
    const uid = req.api?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'API authentication required' },
      });
    }

    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
    }

    const reqId = input.request_id || input.requestId || input.ref;
    const svcId = Number(input.serviceId || input.service_id || input.service || 0);
    const link = input.link || input.url || input.target || null;
    const qty = input.quantity || input.qty || input.count || null;
    const comments = input.comments || input.comment || null;

    const username = input.username || input.user || null;
    const subMin = input.subMin || input.sub_min || input.min || null;
    const subMax = input.subMax || input.sub_max || input.max || null;
    const posts = input.posts || input.post_count || null;
    const oldPosts = input.old_posts || input.oldPosts || null;
    const delay = input.delay || 0;
    const expiry = input.expiry || input.expire || input.expiry_date || null;

    if (typeof reqId !== 'string' || !reqId.trim() || reqId.length > 100) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_field', message: 'request_id is required' },
        hint: 'Send a unique request_id with every order to prevent duplicates',
        names: ['request_id', 'requestId', 'ref'],
      });
    }

    if (!svcId) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_field', message: 'serviceId is required' },
        hint: 'Get service IDs from GET /smm/services',
        names: ['serviceId', 'service_id', 'service'],
      });
    }

    client = await pool.connect();

    const { rows: svcRows } = await client.query(
      `
      SELECT
        id, provider_service_id, name, category, type,
        min, max, cancelable, refill, dripfeed,
        price_ngn_per_1k, price_ngn_per_1k_api,
        provider_rate_usd_per_1k
      FROM smm_services
      WHERE id = $1 AND active = TRUE
      LIMIT 1
    `,
      [svcId],
    );

    if (!svcRows[0]) {
      client.release();
      client = null;
      return res.status(404).json({
        success: false,
        error: { code: 'not_found', message: 'Service not found or no longer active' },
        hint: 'Use GET /smm/services to see available services',
      });
    }

    const svc = svcRows[0];
    const type = String(svc.type || '');
    const isSub = isSubscription(type);
    const isCust = isCustomComments(type);

    // ── Type-specific validation ──────────────────────────
    if (isSub) {
      if (!username) {
        client.release();
        client = null;
        return res.status(400).json({
          success: false,
          error: { code: 'missing_field', message: 'username is required for subscription services' },
          service_type: type,
          names: ['username', 'user'],
        });
      }
      if (!subMin || !subMax) {
        client.release();
        client = null;
        return res.status(400).json({
          success: false,
          error: {
            code: 'missing_field',
            message: 'subMin and subMax are required for subscription services',
          },
          service_type: type,
          names: {
            subMin: ['subMin', 'sub_min', 'min'],
            subMax: ['subMax', 'sub_max', 'max'],
          },
        });
      }
    } else {
      if (!link) {
        client.release();
        client = null;
        return res.status(400).json({
          success: false,
          error: { code: 'missing_field', message: 'link is required' },
          names: ['link', 'url', 'target'],
        });
      }
      if (isCust) {
        if (!comments) {
          client.release();
          client = null;
          return res.status(400).json({
            success: false,
            error: {
              code: 'missing_field',
              message: 'comments is required for Custom Comments services',
            },
            service_type: type,
            names: ['comments', 'comment'],
          });
        }
      } else {
        const qtyNum = Number(qty || 0);
        if (!qtyNum || qtyNum < Number(svc.min) || qtyNum > Number(svc.max)) {
          client.release();
          client = null;
          return res.status(400).json({
            success: false,
            error: {
              code: 'invalid_quantity',
              message: `Quantity must be between ${svc.min} and ${svc.max}`,
            },
            received: qtyNum,
            min: Number(svc.min),
            max: Number(svc.max),
            names: ['quantity', 'qty', 'count'],
          });
        }
      }
    }

    // ── Quantity used for billing ─────────────────────────
    let qtyForCharge = Number(qty || 0);
    if (isCust) {
      const lines = String(comments || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      qtyForCharge = lines.length || qtyForCharge;
    }
    if (isSub) {
      const p = Number(posts || 1);
      const oldP = Number(oldPosts || 0);
      const minQ = Number(subMin);
      qtyForCharge = (p + oldP) * minQ;
    }

    // ── Price (API tier — 8% profit) ──────────────────────
    const priceNgnPer1k = Number(svc.price_ngn_per_1k_api || 0);
    if (!priceNgnPer1k) {
      client.release();
      client = null;
      return res.status(500).json({
        success: false,
        error: {
          code: 'price_unavailable',
          message: 'Service price is not available. Please try again later.',
        },
        hint: 'Admin needs to run a sync to update prices',
      });
    }

    const amountNgn = calcNGN(qtyForCharge, priceNgnPer1k);

    client.release();
    client = null;
    if (
      !Number.isSafeInteger(qtyForCharge) ||
      qtyForCharge < 1 ||
      !Number.isFinite(amountNgn) ||
      amountNgn <= 0
    )
      return res.status(400).json({ success: false, message: 'Invalid quantity or quote' });
    if (
      !EXO_API_KEY ||
      !/^https:\/\//i.test(EXO_API_URL) ||
      !/^(true|1|yes|on)$/i.test(process.env.FULFILL_UPSTREAM || '')
    )
      return require('../../lib/unavailable')(req, res);
    const expiryISO = isSub ? parseExpiryToISO(expiry) : null;

    let smmOrderId;
    const reserve = async (tx, charged) => {
      const live = await tx.query(
        'SELECT id FROM smm_services WHERE id=$1 AND active AND provider_service_id=$2 AND price_ngn_per_1k_api=$3 AND min=$4 AND max=$5 AND type IS NOT DISTINCT FROM $6 FOR SHARE',
        [svc.id, svc.provider_service_id, priceNgnPer1k, svc.min, svc.max, svc.type],
      );
      if (!live.rowCount) throw Error('Catalog changed');
      const { rows: insRows } = await tx.query(
        `
      INSERT INTO smm_orders (
        uid, service_id, provider_service_id,
        link, comments, quantity,
        username, sub_min, sub_max,
        posts, old_posts, delay, expiry_date,
        is_subscription, status, amount_ngn,
        cancelable, provider_order_id,
        request_id,
        created_at, updated_at
      ) VALUES (
        $1,$2,$3,
        $4,$5,$6,
        $7,$8,$9,
        $10,$11,$12,$13,
        $14,$15,$16,
        $17,$18,
        $19,
        NOW(), NOW()
      )
      RETURNING id
    `,
        [
          uid,
          svc.id,
          Number(svc.provider_service_id),
          isSub ? null : link || null,
          isCust ? comments || null : null,
          isSub || isCust ? null : Number(qty || 0),
          isSub ? username : null,
          isSub ? Number(subMin || 0) : null,
          isSub ? Number(subMax || 0) : null,
          isSub ? Number(posts || 0) : null,
          isSub ? Number(oldPosts || 0) : null,
          isSub ? Number(delay || 0) : null,
          expiryISO,
          isSub,
          'queued', // start as queued
          charged,
          !!svc.cancelable,
          null, // provider_order_id filled after upstream
          reqId, // link to api_transactions
        ],
      );

      smmOrderId = insRows[0].id;
    };
    // ── Deduct wallet ─────────────────────────────────────
    const r = await createOrder({
      reserve,
      uid,
      category: 'smm',
      product_name: 'SMM',
      service_id: 'smm',
      request_id: reqId,
      baseAmount: amountNgn,
      customer_id: link || username || null,
      meta_data: {
        smm_service_id: svc.id,
        provider_service_id: svc.provider_service_id,
        service_name: svc.name,
        type: svc.type,
        link: link || null,
        username: username || null,
        comments: isCust ? comments || null : null,
        quantity: !isSub && !isCust ? Number(qty || 0) : null,
        qty_for_charge: qtyForCharge,
        price_tier: 'api',
        price_ngn_per_1k: priceNgnPer1k,
        subscription: isSub
          ? {
              sub_min: Number(subMin || 0),
              sub_max: Number(subMax || 0),
              posts: Number(posts || 0),
              old_posts: Number(oldPosts || 0),
              delay: Number(delay || 0),
              expiry: expiry || null,
            }
          : null,
      },
    });

    if (r.duplicate) {
      return conflict(res);
    }

    if (r.insuff) {
      return payReq(res);
    }

    reservation = { order_id: smmOrderId, request_id: reqId };
    let providerPayload;
    if (isSub) {
      providerPayload = {
        action: 'add',
        service: Number(svc.provider_service_id),
        username,
        min: Number(subMin),
        max: Number(subMax),
        delay: Number(delay || 0),
      };
      if (posts) providerPayload.posts = Number(posts);
      if (oldPosts) providerPayload.old_posts = Number(oldPosts);
      if (expiryISO) providerPayload.expiry = isoToProviderExpiry(expiryISO);
    } else if (isCust) {
      providerPayload = {
        action: 'add',
        service: Number(svc.provider_service_id),
        link,
        comments,
      };
    } else {
      providerPayload = {
        action: 'add',
        service: Number(svc.provider_service_id),
        link,
        quantity: Number(qty),
      };
    }

    // ── Send to ExoSupplier ───────────────────────────────
    let pResp;
    try {
      pResp = await providerCall(providerPayload);
    } catch (err) {
      pResp = null;
    }
    const providerOrderId = Number(pResp?.order);
    if (!Number.isSafeInteger(providerOrderId) || providerOrderId <= 0 || pResp?.error) {
      await updateStatus(uid, reqId, 'processing-api', {
        provider: 'smm',
        smm_order_id: smmOrderId,
        note: 'Requires provider verification',
      });
      return res
        .status(202)
        .json(responders.processing('SMM', svc.name, { order_id: smmOrderId, request_id: reqId }));
    }
    // ── Update smm_orders with provider ID + status ───────
    const linked = await pool.query(
      `
      UPDATE smm_orders
      SET provider_order_id = $1,
          status            = 'processing',
          updated_at        = NOW()
      WHERE id = $2 AND uid=$3 AND request_id=$4 AND status='queued' AND provider_order_id IS NULL
    `,
      [providerOrderId, smmOrderId, uid, reqId],
    );

    if (linked.rowCount !== 1) throw Error('Order needs verification');
    await updateStatus(uid, reqId, 'processing-api', {
      provider: 'smm',
      smm_order_id: smmOrderId,
      provider_order_id: providerOrderId,

      smm_service_id: svc.id,
    });

    return res.status(202).json(
      responders.processing('SMM', svc.name, {
        order_id: smmOrderId, // ✅ smm_orders.id
        service_name: svc.name,
        link: link || undefined,
        username: username || undefined,
        quantity: !isSub && !isCust ? Number(qty || 0) : qtyForCharge,
        amount: r.amount.toFixed(2),
        discount: r.discount.toFixed(2),
        amount_charged: r.amount_charged.toFixed(2),
        initial_balance: r.balance_before.toFixed(2),
        final_balance: r.balance_after.toFixed(2),
        request_id: reqId,
      }),
    );
  } catch (err) {
    if (reservation)
      return res.status(202).json(responders.processing('SMM', 'Social order', reservation));
    console.error('[SMM API] order error:', err.code || err.name);
    try {
      if (client) client.release();
    } catch (_) {}
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Check order status by request_id before retrying.' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
//  GET /smm/orders
//  (provider_order_id is NOT returned — internal only)
// ══════════════════════════════════════════════════════════════
exports.myOrders = async (req, res) => {
  try {
    const uid = req.api?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'API authentication required' },
      });
    }

    const input = getInput(req);
    const limit = Math.min(Number(input.limit || input.per_page || input.perPage) || 20, 100);
    const page = Math.max(1, Number(input.page) || 1);
    const offset = (page - 1) * limit;
    const status = input.status || null;
    const svcId = input.service_id || input.serviceId || null;

    let sql = `
      SELECT
        o.id,
        o.link, o.username, o.quantity,
        o.amount_ngn, o.status,
        o.start_count, o.remains,
        o.created_at, o.updated_at,
        s.name       AS service_name,
        s.category   AS category,
        s.refill     AS can_refill,
        s.cancelable AS can_cancel
      FROM smm_orders o
      JOIN smm_services s ON s.id = o.service_id
      WHERE o.uid = $1 AND o.request_id IS NOT NULL
    `;
    const params = [uid];
    let i = 2;

    if (status) {
      sql += ` AND o.status = $${i++}`;
      params.push(status);
    }
    if (svcId) {
      sql += ` AND o.service_id = $${i++}`;
      params.push(Number(svcId));
    }

    sql += ` ORDER BY o.created_at DESC LIMIT $${i} OFFSET $${i + 1}`;
    params.push(limit, offset);

    const { rows } = await pool.query(sql, params);

    let countSql = 'SELECT COUNT(*)::int AS n FROM smm_orders WHERE uid = $1 AND request_id IS NOT NULL';
    const countParams = [uid];
    let ci = 2;
    if (status) {
      countSql += ` AND status = $${ci++}`;
      countParams.push(status);
    }
    if (svcId) {
      countSql += ` AND service_id = $${ci++}`;
      countParams.push(Number(svcId));
    }

    const { rows: cr } = await pool.query(countSql, countParams);
    const total = cr[0]?.n || 0;

    res.json({
      success: true,
      message: 'SMM orders retrieved',
      data: {
        orders: rows.map((r) => ({
          id: r.id,
          service_name: r.service_name,
          category: r.category,
          link: r.link,
          username: r.username,
          quantity: r.quantity,
          amount_ngn: Number(r.amount_ngn || 0),
          status: r.status,
          start_count: r.start_count,
          remains: r.remains,
          can_refill: !!r.can_refill,
          can_cancel: !!r.can_cancel,
          created_at: r.created_at,
          updated_at: r.updated_at,
        })),
      },
      pagination: {
        total,
        count: rows.length,
        limit,
        page,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    console.error('[SMM API] myOrders error:', err.message);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Could not load orders' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
//  GET /smm/status/:id
//  Syncs api_transactions + ledger when status changes.
// ══════════════════════════════════════════════════════════════
exports.statusOne = async (req, res) => {
  try {
    const uid = req.api?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'API authentication required' },
      });
    }

    const input = getInput(req);
    const id = Number(req.params.id || input.id || input.order_id || input.orderId);

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_field', message: 'order id is required' },
        names: ['id', 'order_id', 'orderId'],
      });
    }

    const { rows } = await pool.query(
      `
      SELECT
        o.*,
        s.name       AS service_name,
        s.refill     AS can_refill,
        s.cancelable AS can_cancel
      FROM smm_orders o
      JOIN smm_services s ON s.id = o.service_id
      WHERE o.id = $1 AND o.uid = $2 AND o.request_id IS NOT NULL
      LIMIT 1
    `,
      [id, uid],
    );

    if (!rows[0]) {
      return res.status(404).json({
        success: false,
        error: { code: 'not_found', message: 'Order not found' },
      });
    }

    const order = rows[0];
    if (order.provider_order_id && ACTIVE_STATUSES.includes(String(order.status).toLowerCase())) {
      try {
        const stat = await providerCall({ action: 'status', order: order.provider_order_id });
        await reconcileTransaction(order, stat);
      } catch {
        /* serve only committed local evidence */
      }
      const saved = await pool.query(
        'SELECT status,start_count,remains,updated_at FROM smm_orders WHERE id=$1 AND uid=$2',
        [id, uid],
      );
      Object.assign(order, saved.rows[0]);
    }
    res.json({
      success: true,
      data: {
        order: {
          id: order.id,
          service_name: order.service_name,
          link: order.link,
          username: order.username,
          quantity: order.quantity,
          amount_ngn: Number(order.amount_ngn || 0),
          status: order.status,
          start_count: order.start_count,
          remains: order.remains,
          can_refill: !!order.can_refill,
          can_cancel: !!order.can_cancel,
          created_at: order.created_at,
          updated_at: order.updated_at,
        },
      },
    });
  } catch (err) {
    console.error('[SMM API] statusOne error:', err.message);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Status check failed' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
//  POST /smm/status  (bulk)
//  Syncs api_transactions + ledger for every changed order.
// ══════════════════════════════════════════════════════════════
exports.statusBulk = async (req, res) => {
  try {
    const uid = req.api?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'API authentication required' },
      });
    }

    const input = getInput(req);
    const orderIds = input.orderIds || input.order_ids || input.ids;

    if (!Array.isArray(orderIds) || !orderIds.length) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_field', message: 'orderIds array is required' },
        example: { orderIds: [1, 2, 3] },
        names: ['orderIds', 'order_ids', 'ids'],
      });
    }

    // Pull full rows so reconcile has access to request_id, quantity, etc.
    const { rows } = await pool.query(
      `SELECT id, uid, provider_order_id, request_id,
              quantity, amount_ngn, status
       FROM smm_orders
       WHERE uid = $1 AND request_id IS NOT NULL
         AND id = ANY($2::bigint[])
         AND provider_order_id IS NOT NULL`,
      [uid, orderIds.map(Number)],
    );

    if (!rows.length) {
      return res.json({
        success: true,
        message: 'No orders found with provider IDs',
        data: [],
      });
    }

    // One bulk call to ExoSupplier
    const resp = await providerCall({
      action: 'status',
      orders: rows.map((r) => r.provider_order_id).join(','),
    });

    // Normalize provider response into { providerId: statusObj }
    const byProv = {};
    if (resp && typeof resp === 'object' && !Array.isArray(resp)) {
      for (const [provId, statusObj] of Object.entries(resp)) {
        byProv[String(provId)] = statusObj;
      }
    } else if (Array.isArray(resp)) {
      for (const item of resp) {
        if (item && item.order != null) {
          byProv[String(item.order)] = item;
        }
      }
    }

    for (const r of rows) {
      try {
        await reconcileTransaction(r, byProv[String(r.provider_order_id)]);
      } catch {
        /* retain last confirmed state */
      }
    }
    const results = (
      await pool.query(
        'SELECT id,status,start_count,remains FROM smm_orders WHERE uid=$1 AND id=ANY($2::bigint[]) ORDER BY id',
        [uid, rows.map((r) => r.id)],
      )
    ).rows;
    res.json({
      success: true,
      message: 'Bulk status retrieved',
      data: results,
    });
  } catch (err) {
    console.error('[SMM API] statusBulk error:', err.message);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Bulk status failed' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
//  POST /smm/refill
// ══════════════════════════════════════════════════════════════
exports.refill = async (req, res) => {
  try {
    const uid = req.api?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'API authentication required' },
      });
    }

    const input = getInput(req);
    const orderId = input.orderId || input.order_id || input.id;

    if (!orderId) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_field', message: 'orderId is required' },
        names: ['orderId', 'order_id', 'id'],
      });
    }

    const { rows } = await pool.query(
      `
      SELECT o.id, o.provider_order_id, s.refill AS can_refill
      FROM smm_orders o
      JOIN smm_services s ON s.id = o.service_id
      WHERE o.id = $1 AND o.uid = $2 AND o.request_id IS NOT NULL
      LIMIT 1
    `,
      [Number(orderId), uid],
    );

    if (!rows[0]) {
      return res.status(404).json({
        success: false,
        error: { code: 'not_found', message: 'Order not found' },
      });
    }
    if (!rows[0].can_refill) {
      return res.status(400).json({
        success: false,
        error: { code: 'not_supported', message: 'This service does not support refills' },
      });
    }
    if (!rows[0].provider_order_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'not_ready', message: 'Order is not yet confirmed with the provider' },
      });
    }

    const resp = await providerCall({
      action: 'refill',
      order: rows[0].provider_order_id,
    });

    res.json({
      success: true,
      message: 'Refill request submitted successfully',
      order_id: rows[0].id, // ✅ our id
      refill_id: resp?.refill ?? null, // refill id user needs for /smm/refill-status
    });
  } catch (err) {
    console.error('[SMM API] refill error:', err.message);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Refill failed. Please try again.' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
//  GET /smm/refill-status
// ══════════════════════════════════════════════════════════════
exports.refillStatus = async (req, res) => {
  try {
    const input = getInput(req);
    const single = input.refill || input.refill_id || input.refillId || null;
    const multi = input.refills || input.refill_ids || input.refillIds || null;

    if (!single && !multi) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_field', message: 'refill or refills parameter is required' },
        example: { single: '?refill=123', multiple: '?refills=123,456,789' },
      });
    }

    if (single) {
      const resp = await providerCall({ action: 'refill_status', refill: single });
      return res.json({ success: true, message: 'Refill status retrieved', data: resp });
    }

    const resp = await providerCall({ action: 'refill_status', refills: multi });
    res.json({ success: true, message: 'Refill statuses retrieved', data: resp });
  } catch (err) {
    console.error('[SMM API] refillStatus error:', err.message);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Could not get refill status' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
//  POST /smm/cancel
//  When provider confirms a cancellation we also reconcile the
//  api_transactions ledger via refund().
// ══════════════════════════════════════════════════════════════
exports.cancel = async (req, res) => {
  try {
    const uid = req.api?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'API authentication required' },
      });
    }

    const input = getInput(req);
    const orderIds = input.orderIds || input.order_ids || input.ids;

    if (!Array.isArray(orderIds) || !orderIds.length) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_field', message: 'orderIds array is required' },
        example: { orderIds: [1, 2, 3] },
        names: ['orderIds', 'order_ids', 'ids'],
      });
    }

    const { rows } = await pool.query(
      `
      SELECT o.id, o.uid, o.provider_order_id, o.request_id,
             o.quantity, o.amount_ngn, o.status
      FROM smm_orders o
      JOIN smm_services s ON s.id = o.service_id
      WHERE
        o.uid = $1 AND o.request_id IS NOT NULL
        AND o.id = ANY($2::bigint[])
        AND o.provider_order_id IS NOT NULL
        AND s.cancelable = TRUE
        AND lower(o.status) IN ('processing','queued','in progress','pending','awaiting','in_progress','inprogress')
    `,
      [uid, orderIds.map(Number)],
    );

    if (!rows.length) {
      return res.json({
        success: true,
        message: 'No cancelable orders found',
        data: [],
        note: 'Orders must be cancelable, still active, and confirmed with provider',
      });
    }

    const resp = await providerCall({
      action: 'cancel',
      orders: rows.map((r) => r.provider_order_id).join(','),
    });

    const results = [];

    if (Array.isArray(resp)) {
      for (const r of resp) {
        const ok = Number(r.cancel) === 1;
        const local = rows.find((row) => String(row.provider_order_id) === String(r.order));
        // An acknowledgment does not establish cancellation or refund eligibility.
        if (local) {
          results.push({
            order_id: local.id,
            success: !!ok,
            error: ok ? null : r.cancel?.error || 'cancel failed',
          });
        }
      }
    }

    const accepted = results.filter((x) => x.success).length;
    res
      .status(accepted ? 202 : 409)
      .json({
        success: accepted > 0,
        message: accepted ? 'Cancellation requested; check status' : 'Cancellation not confirmed',
        accepted_count: accepted,
        data: results,
      });
  } catch (err) {
    console.error('[SMM API] cancel error:', err.message);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Cancel failed. Please try again.' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
//  GET /smm/provider/balance
// ══════════════════════════════════════════════════════════════
exports.providerBalance = async (req, res) => {
  try {
    const resp = await providerCall({ action: 'balance' });
    res.json({
      success: true,
      message: 'Provider balance retrieved',
      data: resp,
    });
  } catch (err) {
    console.error('[SMM API] providerBalance error:', err.message);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Could not get provider balance' },
    });
  }
};

// ══════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════
//  BACKGROUND STATUS SYNC WORKER (AUTO-STARTS)
// ══════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════
//
// Runs every SMM_SYNC_INTERVAL_MS (default: 5 minutes).
// Polls ExoSupplier for all in-flight orders and reconciles:
//   ✅ smm_orders         (status, start_count, remains)
//   ✅ api_transactions   (status → completed-api / refunded-api)
//   ✅ transactions       (ledger entries kept in sync)
//   ✅ users.balance      (credited on refund / partial)
//   ✅ webhooks           (transaction.status_changed fires)
//
// User does nothing. Places order → walks away → within
// 5–10 minutes everything is reflected everywhere + their
// webhook URL gets pinged.
//
// Auto-starts when this file is loaded. To disable:
//   SMM_AUTO_SYNC=false
//
// Other env vars (all optional):
//   SMM_SYNC_INTERVAL_MS  (default 300000 = 5 min)
//   SMM_SYNC_BATCH_LIMIT  (default 500  — max orders per tick)
//   SMM_SYNC_CHUNK_SIZE   (default 100  — provider bulk size)
//   SMM_SYNC_FIRST_DELAY  (default 30000 — wait before first run)
// ══════════════════════════════════════════════════════════════

// Statuses we still need to poll the provider about
const ACTIVE_STATUSES = [
  'queued',
  'processing',
  'processing-api',
  'pending',
  'in progress',
  'in_progress',
  'inprogress',
  'awaiting',
];

// Module-level singleton guards
let _smmSyncTimer = null;
let _smmSyncRunning = false; // overlap guard
let _smmSyncStarted = false; // double-start guard

/**
 * Run ONE sync tick.
 * Safe to call manually for testing.
 */
async function runSmmSyncTick() {
  if (_smmSyncRunning) {
    console.log('[SMM Sync] previous tick still running — skipping this one');
    return { skipped: true };
  }
  _smmSyncRunning = true;
  const t0 = Date.now();

  const BATCH_LIMIT = Math.max(1, Math.min(1000, parseInt(process.env.SMM_SYNC_BATCH_LIMIT, 10) || 500));
  const CHUNK_SIZE = Math.max(1, Math.min(100, parseInt(process.env.SMM_SYNC_CHUNK_SIZE, 10) || 100));

  let totalChecked = 0;
  let totalUpdated = 0;
  let totalFailed = 0;

  try {
    // 1. Find in-flight orders that have a provider_order_id
    const { rows: orders } = await pool.query(
      `SELECT id, uid, provider_order_id, request_id,
              quantity, amount_ngn, status
       FROM smm_orders
       WHERE provider_order_id IS NOT NULL
         AND LOWER(status) = ANY($1::text[])
       ORDER BY updated_at ASC NULLS FIRST,id
       LIMIT $2`,
      [ACTIVE_STATUSES, BATCH_LIMIT],
    );

    if (!orders.length) {
      _smmSyncRunning = false;
      return { checked: 0, updated: 0, took_ms: Date.now() - t0 };
    }

    totalChecked = orders.length;
    // Rotate inconclusive rows to the end of the polling queue even on timeout.
    await pool.query(
      'UPDATE smm_orders SET updated_at=now() WHERE id=ANY($1::bigint[]) AND lower(status)=ANY($2::text[])',
      [orders.map((o) => o.id), ACTIVE_STATUSES],
    );

    // 2. Chunk into groups for bulk provider calls
    for (let i = 0; i < orders.length; i += CHUNK_SIZE) {
      const chunk = orders.slice(i, i + CHUNK_SIZE);

      let resp;
      try {
        resp = await providerCall({
          action: 'status',
          orders: chunk.map((o) => o.provider_order_id).join(','),
        });
      } catch (err) {
        console.error(`[SMM Sync] provider call failed for chunk ${i / CHUNK_SIZE + 1}: ${err.message}`);
        totalFailed += chunk.length;
        continue; // try next chunk
      }

      // Normalize provider response into { providerId: statusObj }
      const byProv = {};
      if (resp && typeof resp === 'object' && !Array.isArray(resp)) {
        for (const [provId, statusObj] of Object.entries(resp)) {
          byProv[String(provId)] = statusObj;
        }
      } else if (Array.isArray(resp)) {
        for (const item of resp) {
          if (item && item.order != null) {
            byProv[String(item.order)] = item;
          }
        }
      }

      // 3. Per-order: update smm_orders + reconcile transactions
      for (const order of chunk) {
        try {
          const stat = byProv[String(order.provider_order_id)];
          if (!stat) continue; // provider returned nothing for this one

          if (
            stat.error ||
            [stat.order, stat.order_id].some(
              (x) => x != null && String(x) !== String(order.provider_order_id),
            )
          )
            continue;
          const web = await require('../../lib/social').update(pool, order.uid, order.id, stat);
          if (web || (await reconcileTransaction(order, stat))) totalUpdated++;
        } catch (perOrderErr) {
          totalFailed++;
          console.error(`[SMM Sync] order id=${order.id} failed:`, perOrderErr.message);
        }
      }
    }

    const took = Date.now() - t0;
    console.log(
      `[SMM Sync] checked ${totalChecked}, updated ${totalUpdated}, failed ${totalFailed}, took ${took}ms`,
    );
    return { checked: totalChecked, updated: totalUpdated, failed: totalFailed, took_ms: took };
  } catch (err) {
    console.error('[SMM Sync] tick crashed:', err.message);
    return { error: err.message };
  } finally {
    _smmSyncRunning = false;
  }
}

/**
 * Start the periodic sync loop.
 * Safe to call multiple times — only starts once.
 */
function startSmmStatusSync() {
  if (_smmSyncStarted) return;
  _smmSyncStarted = true;

  const enabled = String(process.env.SMM_AUTO_SYNC ?? 'true').toLowerCase();
  if (enabled === 'false' || enabled === '0' || enabled === 'no') {
    console.log('[SMM Sync] DISABLED via SMM_AUTO_SYNC env var');
    return;
  }

  // Missing provider credentials? Don't start at all.
  if (!/^https:\/\//i.test(EXO_API_URL || '') || !EXO_API_KEY) {
    console.warn('[SMM Sync] NOT STARTED — EXO_API_URL or EXO_API_KEY missing');
    return;
  }

  const intervalMs = Number(process.env.SMM_SYNC_INTERVAL_MS || 300000); // 5 min
  const firstDelay = Number(process.env.SMM_SYNC_FIRST_DELAY || 30000); // 30 sec

  console.log(
    `[SMM Sync] started — every ${Math.round(intervalMs / 1000)}s ` +
      `(first run in ${Math.round(firstDelay / 1000)}s)`,
  );

  // First run after a short delay (so server boot isn't blocked)
  setTimeout(() => {
    runSmmSyncTick().catch((err) => console.error('[SMM Sync] first tick error:', err.message));

    // Then repeat at interval
    _smmSyncTimer = setInterval(() => {
      runSmmSyncTick().catch((err) => console.error('[SMM Sync] tick error:', err.message));
    }, intervalMs);

    // Don't keep the process alive just for this timer
    if (_smmSyncTimer.unref) _smmSyncTimer.unref();
  }, firstDelay);
}

/**
 * Stop the sync loop (used for graceful shutdown / tests).
 */
function stopSmmStatusSync() {
  if (_smmSyncTimer) {
    clearInterval(_smmSyncTimer);
    _smmSyncTimer = null;
  }
  _smmSyncStarted = false;
  console.log('[SMM Sync] stopped');
}

// Export for testing / manual control (optional)
exports.startSmmStatusSync = startSmmStatusSync;
exports.stopSmmStatusSync = stopSmmStatusSync;
exports.runSmmSyncTick = runSmmSyncTick;

// ── 🚀 AUTO-START ──────────────────────────────────────────────
// Runs automatically as soon as this file is first loaded.
if (require('../../lib/jobs')) startSmmStatusSync();
