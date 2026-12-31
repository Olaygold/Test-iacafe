'use strict';
const { createOrder, updateStatus, refund } = require('./_createOrder');
const responders = require('../utils/responders');
const vtu = require('../utils/provider_vtu');
const crypto = require('crypto');
const { pool } = require('../../db');
const { parseProviderError } = require('../utils/provider_errors');

// ─────────────────────────────────────────────────────────────────────────────
// SUPPORTED BETTING PLATFORMS
// ─────────────────────────────────────────────────────────────────────────────
const BET_MAP = {
  '1xbet': '1xBet',
  bangbet: 'BangBet',
  bet9ja: 'Bet9ja',
  betking: 'BetKing',
  betland: 'BetLand',
  betlion: 'BetLion',
  betway: 'BetWay',
  cloudbet: 'CloudBet',
  livescorebet: 'LiveScoreBet',
  merrybet: 'MerryBet',
  naijabet: 'NaijaBet',
  nairabet: 'NairaBet',
  supabet: 'SupaBet',
};

// ─────────────────────────────────────────────────────────────────────────────
// DISCOUNT PER PLATFORM (in %)
// ─────────────────────────────────────────────────────────────────────────────
const BETTING_DISCOUNTS = {
  '1xBet': 0,
  BangBet: 0,
  Bet9ja: 0,
  BetKing: 0,
  BetLand: 0,
  BetLion: 0,
  BetWay: 0,
  CloudBet: 0,
  LiveScoreBet: 0,
  MerryBet: 0,
  NaijaBet: 0,
  NairaBet: 0,
  SupaBet: 0,
};

const SAFE_HTTP_CODES = new Set([400, 401, 403, 404, 422, 429]);

const isTruthy = (v) => /^(true|1|yes|on)$/i.test(String(v ?? '').trim());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────
function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) return req.input;
  return { ...req.query, ...req.params, ...req.body };
}

function normalizeBettingService(value) {
  if (!value) return null;
  const v = String(value).toLowerCase().trim();
  return BET_MAP[v] || null;
}

function makeProviderRequestId(uid, clientReqId, maxLen = 40) {
  const safeUid =
    String(uid)
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 12) || 'u';
  const safeClient = String(clientReqId).replace(/[^a-zA-Z0-9]/g, '');
  const hash = crypto.createHash('sha1').update(`${uid}:${clientReqId}`).digest('hex').slice(0, 10);
  let out = `${safeUid}-${safeClient}-${hash}`.toLowerCase();
  if (out.length > maxLen) {
    const keep = Math.max(8, maxLen - (safeUid.length + 1 + hash.length + 1));
    out = `${safeUid}-${safeClient.slice(0, keep)}-${hash}`.toLowerCase();
  }
  return out;
}

function buildWebhookFields({
  sid,
  cleanCustomerId,
  verifiedCustomerName,
  providerRequestId,
  provResp = null,
  note = null,
  ambiguous = false,
  extra = {},
}) {
  return {
    provider: 'vtu',
    provider_request_id: providerRequestId,
    provider_response: provResp,
    customer_name: verifiedCustomerName || null,
    phone_number: cleanCustomerId || null,
    network: sid || null,
    note: note || null,
    ambiguous: ambiguous || undefined,
    extra: {
      betting_platform: sid,
      customer_id: cleanCustomerId,
      ...extra,
    },
  };
}

async function verifyBettingCustomer(customerId, serviceId) {
  try {
    const result = await vtu.verifyCustomer({
      customer_id: customerId,
      service_id: serviceId,
    });

    const data = result?.data || result?.customer || result || {};

    return {
      verified: true,
      customerName: data.name || data.customer_name || data.Customer_Name || null,
      raw: data,
    };
  } catch (e) {
    const msg = String(e?.body?.message || e.message || '').toLowerCase();

    if (
      e.status === 404 ||
      msg.includes('not found') ||
      msg.includes('invalid') ||
      msg.includes('does not exist')
    ) {
      return {
        verified: false,
        reason: 'customer_not_found',
        message: 'Betting account ID not found. Please check and retry.',
        raw: e?.body || null,
      };
    }

    if (e.status === 401) {
      return {
        verified: false,
        reason: 'upstream_auth_error',
        message: 'Provider authentication failed. Contact support.',
        raw: e?.body || null,
      };
    }

    if (e.status === 400 || e.status === 422) {
      return {
        verified: false,
        reason: 'validation_error',
        message: e?.body?.message || e.message || 'Invalid customer ID format',
        raw: e?.body || null,
      };
    }

    console.warn('[Betting] Verify ambiguous error:', e.message);
    return {
      verified: true,
      ambiguous: true,
      customerName: null,
      raw: null,
    };
  }
}

exports.create = async (req, res) => {
  try {
    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
      console.log('[Betting] input:', input);
    }

    const {
      request_id,
      requestId,
      ref,
      customer_id,
      customerId,
      user_id,
      userId,
      account_id,
      accountId,
      betting_id,
      service_id,
      serviceId,
      provider,
      platform,
      amount,
      amt: amtInput,
      force,
      skip_verify,
    } = input;

    const reqId = request_id || requestId || ref;
    const custId = customer_id || customerId || user_id || userId || account_id || accountId || betting_id;
    const serviceValue = service_id || serviceId || provider || platform;
    const amountValue = amount || amtInput;

    // ── Required fields ────────────────────────────────────────────────────
    const missing = [];
    if (!reqId) missing.push('request_id');
    if (!custId) missing.push('customer_id');
    if (!serviceValue) missing.push('service_id');
    if (!amountValue) missing.push('amount');

    if (missing.length > 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'missing_fields',
          message: `Required fields missing: ${missing.join(', ')}`,
        },
        received: {
          request_id: reqId || null,
          customer_id: custId || null,
          service_id: serviceValue || null,
          amount: amountValue || null,
        },
        hint: 'Send via query string, JSON body, or form-data',
        example: {
          json: '{"request_id":"abc123","customer_id":"12345678","service_id":"Bet9ja","amount":1000}',
          query: '?request_id=abc123&customer_id=12345678&service_id=Bet9ja&amount=1000',
        },
      });
    }

    // ── Auth ───────────────────────────────────────────────────────────────
    const uid = req.api?.uid || req.user?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error: { code: 'unauthorized', message: 'No user in request' },
      });
    }

    // ── Normalize service ──────────────────────────────────────────────────
    const sid = normalizeBettingService(serviceValue);
    if (!sid) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'invalid_service_id',
          message: 'Invalid or unsupported betting platform',
        },
        received: serviceValue,
        valid_platforms: Object.values(BET_MAP).sort(),
        hint: 'service_id is case-insensitive',
      });
    }

    // ── Validate amount ────────────────────────────────────────────────────
    const amt = Number(amountValue);

    if (Number.isNaN(amt) || amt <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_amount', message: 'Amount must be a positive number' },
        received: amountValue,
      });
    }
    if (amt < 100) {
      return res.status(400).json({
        success: false,
        error: { code: 'below_minimum_amount', message: 'Minimum is ₦100' },
        received: amt,
        minimum: 100,
      });
    }
    if (amt > 100000) {
      return res.status(400).json({
        success: false,
        error: { code: 'above_maximum_amount', message: 'Maximum is ₦100,000' },
        received: amt,
        maximum: 100000,
      });
    }

    // ── Validate customer ID ───────────────────────────────────────────────
    const cleanCustomerId = String(custId).trim();
    if (cleanCustomerId.length < 3) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_customer_id', message: 'Customer ID is too short' },
        received: custId,
      });
    }

    // ── VTU API key check ──────────────────────────────────────────────────
    if (!String(process.env.VTU_TOKEN || '').trim()) {
      return res.status(503).json({
        success: false,
        error: { code: 'provider_unavailable', message: 'Provider not configured' },
      });
    }

    // ── VERIFY CUSTOMER ───────────────────────────────────────────────────
    const shouldSkipVerify = isTruthy(skip_verify);
    let verifiedCustomerName = null;
    let verifyWasAmbiguous = false;

    if (!shouldSkipVerify) {
      const verify = await verifyBettingCustomer(cleanCustomerId, sid);

      if (!verify.verified) {
        return res.status(404).json({
          success: false,
          error: {
            code: verify.reason || 'customer_not_found',
            message: verify.message || 'Betting account not found',
          },
          customer_id: cleanCustomerId,
          service_id: sid,
          hint: 'Double-check your betting account ID',
        });
      }

      verifiedCustomerName = verify.customerName || null;
      verifyWasAmbiguous = verify.ambiguous || false;
    }

    // ── Discount ───────────────────────────────────────────────────────────
    const discountPercent = req.rates.api_bet;
    const discountFactor = discountPercent / 100;
    const providerRequestId = makeProviderRequestId(uid, reqId);

    console.log(
      `[Betting] ₦${amt} → ${sid} | ` + `Customer: ${cleanCustomerId} | ` + `Discount: ${discountPercent}%`,
    );

    // ── Create order (deduct wallet) ───────────────────────────────────────
    const r = await createOrder({
      uid,
      category: 'betting',
      product_name: 'Betting',
      service_id: sid,
      request_id: reqId,
      baseAmount: amt,
      customer_id: cleanCustomerId,
      discountPercent: discountFactor,
      meta_data: {
        customer_id: cleanCustomerId,
        customer_name: verifiedCustomerName,
        betting_platform: sid,
        provider: 'vtu',
        provider_request_id: providerRequestId,
        discount_percent: discountPercent,
        verify_skipped: shouldSkipVerify,
        verify_ambiguous: verifyWasAmbiguous,
      },
    });

    if (r.duplicate) {
      return res.status(409).json({
        success: false,
        error: { code: 'duplicate_transaction', message: 'This request_id already exists' },
        request_id: reqId,
      });
    }

    if (r.insuff) {
      return res.status(402).json({
        success: false,
        error: { code: 'insufficient_balance', message: 'Insufficient wallet balance' },
        balance: r.balance_before,
        required: r.amount_charged,
        shortfall: Number((r.amount_charged - r.balance_before).toFixed(2)),
        request_id: reqId,
      });
    }

    // ── Response payload ───────────────────────────────────────────────────
    const responsePayload = {
      order_id: r.order_id,
      customer_id: cleanCustomerId,
      customer_name: verifiedCustomerName,
      betting_platform: sid,
      amount: amt,
      amount_charged: r.amount_charged.toFixed(2),
      discount: r.discount.toFixed(2),
      initial_balance: r.balance_before.toFixed(2),
      final_balance: r.balance_after.toFixed(2),
      request_id: reqId,
    };

    // ── Upstream disabled ──────────────────────────────────────────────────
    const fulfillUpstream =
      isTruthy(process.env.FULFILL_UPSTREAM) || isTruthy(req.query?.force) || isTruthy(force);

    if (!fulfillUpstream) {
      await updateStatus(
        uid,
        reqId,
        'processing-api',
        buildWebhookFields({
          sid,
          cleanCustomerId,
          verifiedCustomerName,
          providerRequestId,
          note: 'upstream disabled — cron will resolve',
        }),
      );

      return res.status(202).json(responders.processing('Betting', sid, responsePayload));
    }

    // ── Call VTU betting API ───────────────────────────────────────────────
    let provResp;
    let outcome;

    try {
      provResp = await require('../../server/dispatch/attempt').run(
        'api',
        'betting',
        providerRequestId,
        'VTU 1',
        () =>
          vtu.betting({
            request_id: providerRequestId,
            customer_id: cleanCustomerId,
            service_id: sid,
            amount: amt,
          }),
        amt,
        String(sid).toLowerCase(),
      );

      outcome = require('../../server/dispatch/vtu-check')(provResp, providerRequestId);
    } catch (e) {
      console.error('[Betting] VTU error:', e.message);
      const pe = parseProviderError(e);

      // ── Safe 4xx → refund immediately ──────────────────────────────────
      if (
        require('../../server/dispatch/attempt').reason(e) !== 'not_found' &&
        SAFE_HTTP_CODES.has(e.httpStatus || pe.httpStatus)
      ) {
        await refund(
          uid,
          reqId,
          'provider_error',
          buildWebhookFields({
            sid,
            cleanCustomerId,
            verifiedCustomerName,
            providerRequestId,
            note: `Safe HTTP ${e.httpStatus || pe.httpStatus} — auto refunded`,
            extra: { provider_error_code: pe.code },
          }),
        );

        return res.status(pe.httpStatus || 422).json({
          success: false,
          error: { code: pe.code || 'provider_error', message: pe.displayMessage || 'Provider rejected' },
          order_id: r.order_id,
          request_id: reqId,
          refunded: true,
        });
      }

      // Ambiguous response: hand off to the engine.
      await updateStatus(
        uid,
        reqId,
        'processing-api',
        buildWebhookFields({
          sid,
          cleanCustomerId,
          verifiedCustomerName,
          providerRequestId,
          note: 'Awaiting verified history',
          ambiguous: true,
          extra: { original_error: e.message, attempts: 0 },
        }),
      );

      return res.status(202).json({
        success: false,
        error: { code: 'provider_timeout', message: 'Transaction being verified automatically.' },
        order_id: r.order_id,
        request_id: reqId,
        status: 'pending',
        note: 'You will be notified via webhook once confirmed. Do NOT retry.',
      });
    }

    // ── Success ────────────────────────────────────────────────────────────
    if (outcome === 'success') {
      await updateStatus(
        uid,
        reqId,
        'completed-api',
        buildWebhookFields({
          sid,
          cleanCustomerId,
          verifiedCustomerName,
          providerRequestId,
          provResp,
          note: `Betting funded successfully — ${sid}`,
          extra: { amount_funded: amt },
        }),
      );

      return res.json(responders.completed('Betting', sid, responsePayload));
    }

    // ── Failed → refund ────────────────────────────────────────────────────
    if (outcome === 'failed') {
      await refund(
        uid,
        reqId,
        'provider_failed',
        buildWebhookFields({
          sid,
          cleanCustomerId,
          verifiedCustomerName,
          providerRequestId,
          provResp,
          note: `${sid} declined the transaction`,
          extra: { fail_reason: 'provider_declined' },
        }),
      );

      const msg =
        provResp?.message || provResp?.msg || provResp?.data?.message || 'Provider declined the transaction';

      return res.status(422).json({
        success: false,
        error: { code: 'provider_failed', message: String(msg) },
        order_id: r.order_id,
        request_id: reqId,
        refunded: true,
        hint: 'Check your betting account ID and try again',
      });
    }

    // ── Still pending → cron will resolve ──────────────────────────────────
    await updateStatus(
      uid,
      reqId,
      'processing-api',
      buildWebhookFields({
        sid,
        cleanCustomerId,
        verifiedCustomerName,
        providerRequestId,
        provResp,
        note: 'Still pending — cron worker will auto-resolve',
        extra: { cron_will_resolve: true },
      }),
    );

    return res.status(202).json({
      ...responders.processing('Betting', sid, responsePayload),
      note: 'Transaction is being processed. You will be notified via webhook.',
    });
  } catch (e) {
    console.error('[Betting] create error:', e);
    return res.status(500).json({
      success: false,
      error: { code: 'server_error', message: 'Internal server error' },
    });
  }
};

// ═══════════════════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════
