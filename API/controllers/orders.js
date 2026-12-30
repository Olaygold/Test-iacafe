// /API/controllers/orders.js
const { pool } = require('../../db');
const { notFound } = require('../utils/errors');

// Status message mapping
const STATUS_MESSAGES = {
  'completed-api': 'ORDER COMPLETED',
  completed: 'ORDER COMPLETED',
  success: 'ORDER COMPLETED',
  'refunded-api': 'ORDER REFUNDED',
  refunded: 'ORDER REFUNDED',
  'queued-api': 'ORDER QUEUED',
  queued: 'ORDER QUEUED',
  'initiated-api': 'ORDER INITIATED',
  initiated: 'ORDER INITIATED',
  pending: 'ORDER PENDING',
  processing: 'ORDER PROCESSING',
  'processing-api': 'ORDER PROCESSING',
  failed: 'ORDER FAILED',
  'failed-api': 'ORDER FAILED',
  error: 'ORDER FAILED',
};

function getStatusMessage(status) {
  return STATUS_MESSAGES[status] || 'ORDER PROCESSING';
}

function prettyService(sid = '') {
  const s = String(sid).toLowerCase();

  const map = {
    mtn: 'MTN',
    glo: 'Glo',
    airtel: 'Airtel',
    '9mobile': '9mobile',
    dstv: 'DStv',
    gotv: 'GOtv',
    startimes: 'Startimes',
    showmax: 'Showmax',
    smile: 'Smile',
    'ikeja-electric': 'Ikeja Electric (IKEDC)',
    'eko-electric': 'Eko Electric (EKEDC)',
    'kano-electric': 'Kano Electric (KEDCO)',
    'portharcourt-electric': 'Port Harcourt Electric (PHED)',
    'jos-electric': 'Jos Electric (JEDC)',
    'ibadan-electric': 'Ibadan Electric (IBEDC)',
    'kaduna-electric': 'Kaduna Electric (KAEDCO)',
    'abuja-electric': 'Abuja Electric (AEDC)',
    'enugu-electric': 'Enugu Electric (EEDC)',
    'benin-electric': 'Benin Electric (BEDC)',
    'aba-electric': 'Aba Electric',
    'yola-electric': 'Yola Electric (YEDC)',
  };

  if (map[s]) return map[s];
  if (s.includes('electric')) return s.replace(/-/g, ' ').toUpperCase();

  return sid;
}

/**
 * Helper to get input from multiple sources
 */
function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) {
    return req.input;
  }
  return {
    ...req.query,
    ...req.params,
    ...req.body,
  };
}

function isFinalStatus(value) {
  return /^(success|successful|completed|failed|refunded|reversed|delivered)(-api)?$/i.test(
    String(value).trim(),
  );
}
/**
 * 🔥 Format order data for response - NOW INCLUDES ELECTRICITY INFO!
 */
function formatOrderResponse(row) {
  const meta = row.meta_data || {};

  // Base response
  const response = {
    order_id: row.id,
    status: row.status,
    status_message: getStatusMessage(row.status),
    product_name: row.product_name,
    category: row.category || null,
    service_id: row.service_id,
    service_name: prettyService(row.service_id),
    customer_id: row.customer_id,
    variation_id: row.variation_id || null,
    amount: Number(row.amount),
    amount_charged: Number(row.amount_charged).toFixed(2),
    discount: Number(row.discount).toFixed(2),
    initial_balance: Number(row.initial_balance).toFixed(2),
    final_balance: Number(row.final_balance).toFixed(2),
    request_id: row.request_id,
    date_created: row.created_at,
    date_updated: row.updated_at || row.created_at,
  };

  // ✅ ELECTRICITY SPECIFIC FIELDS
  if (row.category === 'electricity') {
    response.electricity = {
      meter_number: meta.meter_number || row.customer_id,
      meter_type: meta.meter_type || row.variation_id,
      disco: meta.disco || row.service_id,
      disco_name: prettyService(meta.disco || row.service_id),

      // 🔥 THE IMPORTANT STUFF - Token & Units!
      token: meta.token || null,
      units: meta.units || null,

      // Customer info
      customer_name: meta.customer_name || meta.name || null,
      customer_address: meta.customer_address || meta.address || null,
      band: meta.band || null,

      // Provider info
      provider: meta.provider || null,
      provider_request_id: meta.provider_request_id || null,
    };

    // Also add to top level for easy access
    response.token = meta.token || null;
    response.units = meta.units || null;
    response.customer_name = meta.customer_name || meta.name || null;
    response.customer_address = meta.customer_address || meta.address || null;
  }

  // ✅ AIRTIME SPECIFIC FIELDS
  if (row.category === 'airtime') {
    response.airtime = {
      phone_number: meta.phone_number || meta.phone || row.customer_id,
      network: meta.network || row.service_id,
      network_name: prettyService(meta.network || row.service_id),
      provider: meta.provider || null,
      provider_request_id: meta.provider_request_id || null,
    };

    response.phone_number = meta.phone_number || meta.phone || row.customer_id;
    response.network = prettyService(meta.network || row.service_id);
  }

  // ✅ DATA SPECIFIC FIELDS
  if (row.category === 'data') {
    response.data = {
      phone_number: meta.phone_number || meta.phone || row.customer_id,
      network: meta.network || row.service_id,
      network_name: prettyService(meta.network || row.service_id),
      plan: meta.plan || meta.plan_name || row.variation_id,
      data_balance: meta.data_balance || null,
      validity: meta.validity || null,
      provider: meta.provider || null,
      provider_request_id: meta.provider_request_id || null,
    };

    response.phone_number = meta.phone_number || meta.phone || row.customer_id;
    response.network = prettyService(meta.network || row.service_id);
    response.plan = meta.plan || meta.plan_name || row.variation_id;
  }

  // ✅ CABLE/TV SPECIFIC FIELDS
  if (row.category === 'cable' || row.category === 'tv') {
    response.cable = {
      smartcard_number: meta.smartcard_number || meta.smartcard || row.customer_id,
      decoder_type: meta.decoder_type || row.service_id,
      bouquet: meta.bouquet || meta.plan || row.variation_id,
      customer_name: meta.customer_name || meta.name || null,
      subscription_type: meta.subscription_type || null,
      provider: meta.provider || null,
      provider_request_id: meta.provider_request_id || null,
    };

    response.smartcard_number = meta.smartcard_number || meta.smartcard || row.customer_id;
    response.customer_name = meta.customer_name || meta.name || null;
    response.bouquet = meta.bouquet || meta.plan || row.variation_id;
  }

  // ✅ Include refund info if refunded
  if (row.status === 'refunded-api' || row.status === 'refunded') {
    response.refund = {
      reason: meta.refund_reason || 'Unknown',
      refunded_at: meta.resolved_at || row.updated_at,
    };
  }

  return response;
}

exports.getByRequestId = async (req, res) => {
  try {
    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
      console.log('[Orders] getByRequestId - Method:', req.method);
    }

    const uid = req.api?.uid || req.user?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'No user in request' },
      });
    }

    const { request_id, requestId, ref, order_id, orderId, id } = input;

    const reqId = request_id || requestId || ref || order_id || orderId || id;

    if (!reqId) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_request_id', message: 'request_id is required' },
        alternative_names: ['request_id', 'requestId', 'ref', 'order_id', 'orderId', 'id'],
      });
    }

    // Fetch order from database
    const result = await pool.query('SELECT * FROM api_transactions WHERE uid = $1 AND request_id = $2', [
      uid,
      reqId,
    ]);

    if (!result.rows[0]) {
      return res.status(404).json({
        success: false,
        error: { code: 'not_found', message: 'Order not found' },
        request_id: reqId,
      });
    }

    let row = result.rows[0];

    res.json({
      success: true,
      code: 'success',
      message: getStatusMessage(row.status),
      data: formatOrderResponse(row),
    });
  } catch (e) {
    console.error('orders.getByRequestId', e.code || e.name);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Server error' },
    });
  }
};

/**
 * POST /requery - Requery order status
 * Also supports: GET /requery?request_id=xxx
 */
exports.requery = async (req, res) => {
  try {
    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
      console.log('[Orders] requery - Method:', req.method);
    }

    const uid = req.api?.uid || req.user?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'No user in request' },
      });
    }

    const { request_id, requestId, ref, order_id, orderId, id } = input;

    const reqId = request_id || requestId || ref || order_id || orderId || id;

    if (!reqId) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_request_id', message: 'request_id is required' },
        example: { query: '/requery?request_id=abc123', json: '{"request_id":"abc123"}' },
        alternative_names: ['request_id', 'requestId', 'ref', 'order_id', 'orderId', 'id'],
      });
    }

    // Fetch order from database
    const result = await pool.query('SELECT * FROM api_transactions WHERE uid = $1 AND request_id = $2', [
      uid,
      reqId,
    ]);

    if (!result.rows[0]) {
      return res.status(404).json({
        success: false,
        error: { code: 'not_found', message: 'Order not found' },
        request_id: reqId,
      });
    }

    let row = result.rows[0];
    const currentStatus = row.status;
    let requeryResult = 'stored_status';
    let statusChanged = false;
    // 🔥 If already final, just return
    if (isFinalStatus(currentStatus)) {
      return res.json({
        success: true,
        code: 'success',
        message: getStatusMessage(row.status),
        requery_result: 'already_final',
        note: `Order already ${currentStatus}`,
        data: formatOrderResponse(row),
      });
    }

    if (currentStatus === 'processing-api' && ['airtime', 'data'].includes(row.category)) {
      if (row.category === 'airtime') {
        const tracked = await pool.query(
          `select reference from cafe_ops.air_watch where channel='api' and request=$1 and uid=$2 and state='pending' and due<=now()`,
          [reqId, uid],
        );
        if (tracked.rowCount === 1) {
          await require('../../lib/airDelivery').check(pool, tracked.rows[0].reference);
          requeryResult = 'history_requested';
        }
      } else {
        const tracked = await pool.query(
          `update cafe_ops.dp_checks c set checked=now() from cafe_ops.dp_orders d where c.reference=d.reference and d.channel='api' and d.request=$1 and d.uid=$2 and c.state='pending' and c.attempts<12 and c.checked<now()-interval '2 minutes' returning c.reference`,
          [reqId, uid],
        );
        if (tracked.rowCount === 1) {
          await require('../../server/plans/orders').review(pool, tracked.rows[0].reference);
          requeryResult = 'history_requested';
        }
      }
      row = (await pool.query('select * from api_transactions where uid=$1 and id=$2', [uid, row.id]))
        .rows[0];
      statusChanged = row.status !== currentStatus;
    }
    res.json({
      success: true,
      code: 'success',
      message: getStatusMessage(row.status),
      requery_result: requeryResult,
      status_changed: statusChanged,
      data: formatOrderResponse(row),
    });
  } catch (e) {
    console.error('orders.requery', e.code || e.name);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Server error' },
    });
  }
};

/**
 * GET /orders - List recent orders
 */
exports.list = async (req, res) => {
  try {
    const input = getInput(req);

    const uid = req.api?.uid || req.user?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'No user in request' },
      });
    }

    const {
      limit,
      per_page,
      perPage,
      page_size,
      pageSize,
      page,
      offset,
      skip,
      status,
      category,
      type,
      service_id,
      serviceId,
      network,
    } = input;

    const limitValue = Math.min(Number(limit || per_page || perPage || page_size || pageSize) || 20, 100);
    const pageValue = Number(page) || 1;
    const offsetValue = Number(offset || skip) || (pageValue - 1) * limitValue;
    const statusFilter = status || null;
    const categoryFilter = category || type || null;
    const serviceFilter = service_id || serviceId || network || null;

    // Build query
    let query = 'SELECT * FROM api_transactions WHERE uid = $1';
    const params = [uid];
    let paramIndex = 2;

    if (statusFilter) {
      query += ` AND status = $${paramIndex}`;
      params.push(statusFilter);
      paramIndex++;
    }

    if (categoryFilter) {
      query += ` AND category = $${paramIndex}`;
      params.push(categoryFilter);
      paramIndex++;
    }

    if (serviceFilter) {
      query += ` AND service_id = $${paramIndex}`;
      params.push(serviceFilter.toLowerCase());
      paramIndex++;
    }

    query += ` ORDER BY created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limitValue, offsetValue);

    const result = await pool.query(query, params);

    // Get total count
    let countQuery = 'SELECT COUNT(*) FROM api_transactions WHERE uid = $1';
    const countParams = [uid];
    let countIndex = 2;

    if (statusFilter) {
      countQuery += ` AND status = $${countIndex}`;
      countParams.push(statusFilter);
      countIndex++;
    }

    if (categoryFilter) {
      countQuery += ` AND category = $${countIndex}`;
      countParams.push(categoryFilter);
      countIndex++;
    }

    if (serviceFilter) {
      countQuery += ` AND service_id = $${countIndex}`;
      countParams.push(serviceFilter.toLowerCase());
    }

    const countResult = await pool.query(countQuery, countParams);
    const totalCount = parseInt(countResult.rows[0].count, 10);

    res.json({
      success: true,
      message: 'Orders retrieved successfully',
      data: result.rows.map(formatOrderResponse),
      pagination: {
        total: totalCount,
        count: result.rows.length,
        limit: limitValue,
        page: pageValue,
        pages: Math.ceil(totalCount / limitValue),
      },
    });
  } catch (e) {
    console.error('orders.list', e.code || e.name);
    res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Server error' },
    });
  }
};
