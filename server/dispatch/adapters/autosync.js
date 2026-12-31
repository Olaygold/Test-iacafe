// routes/autosync_webhook.js
const express = require('express');
const { createHash, randomBytes, timingSafeEqual } = require('crypto');
const { pool } = require('../../../db');
const webElectricity = require('../../../routes/electricity');
const { updateStatus, refund } = require('../../../API/controllers/_createOrder');

const router = express.Router();
const STATUS_WORD = /^(successful|success|failed|failure|pending|processing|ok|completed|true|false)$/i;

function reply(res, httpStatus, reason, details = {}) {
  const updated = details.updated === true;
  const result = {
    trace: res.locals.autosyncTrace ?? null,
    httpStatus,
    updated,
    confirmed: updated ? 'yes' : 'no',
    customerWebhook: details.customerWebhook === 'yes' ? 'yes' : 'no',
    reason,
    source: details.source ?? null,
    eventStatus: details.eventStatus ?? null,
    request_id: details.request_id ?? null,
  };
  const logger = httpStatus >= 500 ? console.error : httpStatus >= 400 ? console.warn : console.info;
  logger('[AutoSync webhook] result', result);
  return res.sendStatus(httpStatus);
}

router.use((req, res, next) => {
  if (req.method === 'POST' && !res.locals.autosyncTrace) {
    res.locals.autosyncTrace = randomBytes(6).toString('hex');
    console.info('[AutoSync webhook] POST received', { trace: res.locals.autosyncTrace });
  }
  next();
});

function hexBuffer(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : null;
}
function clean(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text && !/^(null|undefined)$/i.test(text) ? text : null;
}
function readReference(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^a-z0-9._-]/i.test(value)
    ? value
    : null;
}
function lower(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}
function toKobo(value) {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value ?? '').trim());
  return match ? BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0')) : null;
}
function apiState(status) {
  const text = lower(status);
  if (text.includes('refund')) return 'refunded';
  if (text.includes('complete') || text.includes('success')) return 'success';
  if (text.includes('fail')) return 'failed';
  return 'processing';
}
function readMeta(value) {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function readToken(value) {
  const text = clean(value);
  if (!text || STATUS_WORD.test(text)) return null;
  return /^(?:\d{20}|\d{4}(?:[- ]\d{4}){4})$/.test(text) ? text : text;
}
function readUnits(value) {
  const text = clean(value);
  return text && !STATUS_WORD.test(text) && Number.isFinite(Number(text)) ? text : null;
}

function requireWebhookSecret(req, res, next) {
  const configured = (process.env.AUTOSYNC_WEBHOOK_SECRET || '').trim();
  const expected = hexBuffer(configured);
  const received = hexBuffer(req.params.secret);
  if (!configured) return reply(res, 503, 'webhook_secret_missing');
  if (!expected) return reply(res, 503, 'webhook_secret_invalid_format');
  if (!received || !timingSafeEqual(expected, received)) return reply(res, 404, 'url_secret_mismatch');
  next();
}

async function findApiOrder(requestRef, reference) {
  const { rows } = await pool.query(
    `SELECT uid, request_id, status, amount, meta_data
     FROM api_transactions
     WHERE category = 'electricity'
       AND (
         ($1::text IS NOT NULL AND meta_data->>'provider_request_id' = $1)
         OR ($1::text IS NOT NULL AND request_id = $1)
         OR ($2::text IS NOT NULL AND meta_data->>'provider_reference' = $2)
       )
     LIMIT 2`,
    [requestRef, reference],
  );
  return rows;
}

async function settleApi(event, status, reference, requestRef, eventAmount) {
  const rows = await findApiOrder(requestRef, reference);
  if (rows.length === 0)
    return { found: false, updated: false, customerWebhook: 'no', reason: 'no_api_order' };
  if (rows.length !== 1)
    return { found: true, updated: false, customerWebhook: 'no', reason: 'ambiguous_api_order' };

  const row = rows[0];
  const meta = readMeta(row.meta_data);
  const current = apiState(row.status);
  const storedAmount = toKobo(row.amount);
  if (storedAmount == null || storedAmount !== eventAmount) {
    return {
      found: true,
      updated: false,
      customerWebhook: 'no',
      reason: 'recharge_amount_mismatch',
      request_id: row.request_id,
    };
  }
  if (requestRef && meta.provider_request_id && meta.provider_request_id !== requestRef) {
    return {
      found: true,
      updated: false,
      customerWebhook: 'no',
      reason: 'request_ref_mismatch',
      request_id: row.request_id,
    };
  }

  const token =
    readToken(event.electricity_token) ||
    readToken(event.token) ||
    readToken(event.credit_token) ||
    readToken(event.meter_token);
  const units = readUnits(event.units) || readUnits(event.electricity_units);

  if (status === 'failed') {
    if (current === 'refunded' || current === 'failed' || (current === 'success' && readToken(meta.token))) {
      return {
        found: true,
        updated: false,
        customerWebhook: 'no',
        reason: 'already_final',
        request_id: row.request_id,
      };
    }
    const result = await refund(row.uid, row.request_id, 'provider_failed', {
      provider_reference: reference,
      resolved_at: new Date().toISOString(),
    });
    return {
      found: true,
      updated: result?.refunded === true,
      customerWebhook: result?.refunded === true ? 'yes' : 'no',
      reason:
        result?.refunded === true
          ? 'api_refunded'
          : result?.already_refunded
            ? 'already_refunded'
            : 'api_refund_rejected',
      request_id: row.request_id,
    };
  }

  if (current === 'refunded') {
    return {
      found: true,
      updated: false,
      customerWebhook: 'no',
      reason: 'conflict_already_refunded',
      request_id: row.request_id,
    };
  }
  const oldToken = String(readToken(meta.token) || '').replace(/\D/g, '');
  const newToken = String(token || '').replace(/\D/g, '');
  if (current === 'success' && (!newToken || oldToken === newToken)) {
    return {
      found: true,
      updated: false,
      customerWebhook: 'no',
      reason: 'already_completed',
      request_id: row.request_id,
    };
  }

  const saved = await updateStatus(row.uid, row.request_id, 'completed-api', {
    ...meta,
    provider: 'vtu',
    settlement: 'webhook',
    provider_reference: reference,
    token: token || readToken(meta.token),
    units: units || readUnits(meta.units),
    customer_name: clean(event.customer_name) || meta.customer_name || null,
    resolved_at: new Date().toISOString(),
  });
  return {
    found: true,
    updated: Boolean(saved),
    customerWebhook: saved ? 'yes' : 'no',
    reason: saved ? 'api_completed' : 'api_update_missed',
    request_id: row.request_id,
  };
}

router.post('/:secret', requireWebhookSecret, express.json({ limit: '32kb' }), async (req, res) => {
  try {
    const pin = (process.env.AUTOSYNC_PIN || '').trim();
    if (!pin) return reply(res, 503, 'merchant_pin_missing');
    const event = req.body?.transaction;
    const reference = readReference(event?.reference);
    const receivedHash = hexBuffer(req.body?.hash);
    if (!event || !reference || !receivedHash) return reply(res, 400, 'bad_payload');

    const expectedHash = createHash('sha256').update(`${pin}:${reference}`, 'utf8').digest();
    if (!timingSafeEqual(expectedHash, receivedHash)) return reply(res, 401, 'hash_mismatch');
    if (lower(event.type) === 'qr payment' || lower(event.transact_type) === 'credit') {
      return reply(res, 200, 'ignored_non_purchase', { updated: false });
    }

    const vendorStatus = lower(event.status);
    const status = ['successful', 'success', 'completed', 'complete'].includes(vendorStatus)
      ? 'success'
      : vendorStatus === 'failed'
        ? 'failed'
        : null;
    if (!status)
      return reply(res, 200, 'provider_still_pending', {
        updated: false,
        eventStatus: vendorStatus || 'empty',
      });

    const requestRef = event.request_ref == null ? null : readReference(event.request_ref);
    const eventAmount = toKobo(event.amount);
    if (event.request_ref != null && !requestRef)
      return reply(res, 400, 'invalid_request_ref', { eventStatus: status });
    if (eventAmount == null || eventAmount <= 0n)
      return reply(res, 400, 'invalid_transaction_amount', { eventStatus: status });

    const api = await settleApi(event, status, reference, requestRef, eventAmount);
    let web = { updated: false, reason: 'not_web_order' };
    if (!api.found && typeof webElectricity.applyAutoSyncWebhook === 'function') {
      const { rows } = await pool.query(
        `SELECT id, uid, request_id, provider, variation_id, status
         FROM transactions
         WHERE type = 'electricity' AND provider::text IN ('vtu 5', 'autosync')
           AND LEFT(request_id::text, 5) = 'elec_'
           AND ((provider_response::jsonb ->> 'request_ref') = $1::text
             OR (provider_response::jsonb ->> 'provider_reference') = $2::text)
         LIMIT 2`,
        [requestRef, reference],
      );
      if (rows.length === 1) {
        const saved = await webElectricity.applyAutoSyncWebhook(
          rows[0],
          {
            status,
            provider_reference: reference,
            token: readToken(event.token),
            units: readUnits(event.units),
          },
          (locked) => toKobo(locked.amount) === eventAmount,
        );
        web = {
          updated: Boolean(saved) && saved.status !== rows[0].status,
          reason: saved ? saved.status : 'web_not_updated',
        };
      }
    }

    const updated = api.updated === true || web.updated === true;
    return reply(res, 200, api.found ? api.reason : web.reason, {
      updated,
      customerWebhook: api.customerWebhook || 'no',
      source: api.found ? 'api' : 'web',
      eventStatus: status,
      request_id: api.request_id || null,
    });
  } catch (error) {
    return reply(res, 500, 'settlement_error', { updated: false, source: 'api', code: error?.code ?? null });
  }
});

router.use((req, res, next) => (req.method === 'POST' ? reply(res, 404, 'invalid_webhook_path') : next()));
module.exports = router;
