const serviceEngine=require('../../server/settlement/services');
const settlementCentre=require('../../server/settlement/store');


'use strict';
const { createOrder, updateStatus, refund } = require('./_createOrder');
const responders  = require('../utils/responders');
const vtu         = require('../utils/provider_vtu');
const crypto      = require('crypto');
const { pool }    = require('../../db');
const { parseProviderError } = require('../utils/provider_errors');

// ─────────────────────────────────────────────────────────────────────────────
// SUPPORTED BETTING PLATFORMS
// ─────────────────────────────────────────────────────────────────────────────
const BET_MAP = {
  '1xbet'       : '1xBet',
  'bangbet'     : 'BangBet',
  'bet9ja'      : 'Bet9ja',
  'betking'     : 'BetKing',
  'betland'     : 'BetLand',
  'betlion'     : 'BetLion',
  'betway'      : 'BetWay',
  'cloudbet'    : 'CloudBet',
  'livescorebet': 'LiveScoreBet',
  'merrybet'    : 'MerryBet',
  'naijabet'    : 'NaijaBet',
  'nairabet'    : 'NairaBet',
  'supabet'     : 'SupaBet'
};

// ─────────────────────────────────────────────────────────────────────────────
// DISCOUNT PER PLATFORM (in %)
// ─────────────────────────────────────────────────────────────────────────────
const BETTING_DISCOUNTS = {
  '1xBet'       : 0,
  'BangBet'     : 0,
  'Bet9ja'      : 0,
  'BetKing'     : 0,
  'BetLand'     : 0,
  'BetLion'     : 0,
  'BetWay'      : 0,
  'CloudBet'    : 0,
  'LiveScoreBet': 0,
  'MerryBet'    : 0,
  'NaijaBet'    : 0,
  'NairaBet'    : 0,
  'SupaBet'     : 0
};

const SAFE_HTTP_CODES = new Set([400, 401, 403, 404, 422, 429]);

const isTruthy = v => /^(true|1|yes|on)$/i.test(String(v ?? '').trim());
const sleep    = ms => new Promise(r => setTimeout(r, ms));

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
  const safeUid    = String(uid).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'u';
  const safeClient = String(clientReqId).replace(/[^a-zA-Z0-9]/g, '');
  const hash       = crypto.createHash('sha1')
                       .update(`${uid}:${clientReqId}`)
                       .digest('hex').slice(0, 10);
  let out = `${safeUid}-${safeClient}-${hash}`.toLowerCase();
  if (out.length > maxLen) {
    const keep = Math.max(8, maxLen - (safeUid.length + 1 + hash.length + 1));
    out = `${safeUid}-${safeClient.slice(0, keep)}-${hash}`.toLowerCase();
  }
  return out;
}

function pickStatusFromVTU(resp) {
  const parts = [
    resp?.status, resp?.message, resp?.msg,
    resp?.data?.status, resp?.data?.Status, resp?.data?.message
  ].filter(Boolean).map(s => String(s).toLowerCase());

  if (parts.some(s => /delivered|success|completed|approved|successful/.test(s))) return 'success';
  if (parts.some(s => /fail|error|declin|reject|cancel/.test(s)))                 return 'failed';
  if (parts.some(s => /pending|process|queue|in[-_\s]?progress/.test(s)))         return 'pending';
  return 'pending';
}

// ─────────────────────────────────────────────────────────────────────────────
// BUILD WEBHOOK FIELDS
// ─────────────────────────────────────────────────────────────────────────────
function buildWebhookFields({
  sid, cleanCustomerId, verifiedCustomerName,
  providerRequestId, provResp = null,
  note = null, ambiguous = false, extra = {}
}) {
  return {
    provider            : 'vtu',
    provider_request_id : providerRequestId,
    provider_response   : provResp,
    customer_name       : verifiedCustomerName || null,
    phone_number        : cleanCustomerId      || null,
    network             : sid                  || null,
    note                : note                 || null,
    ambiguous           : ambiguous || undefined,
    extra: {
      betting_platform  : sid,
      customer_id       : cleanCustomerId,
      ...extra
    }
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// REQUERY VTU — single attempt (used by both API flow and cron)
// ─────────────────────────────────────────────────────────────────────────────
async function requeryOnce(providerRequestId) {
  try {
    const rq     = await vtu.requery(providerRequestId);
    const status = pickStatusFromVTU(rq);
    return { status, raw: rq };
  } catch (err) {
    console.warn(`[Requery] Error for ${providerRequestId}: ${err.message}`);
    return { status: 'pending', raw: null, error: err.message };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// REQUERY VTU — Keep retrying until final (used during API call)
// ─────────────────────────────────────────────────────────────────────────────
async function requeryUntilFinal(providerRequestId, maxTries = 10, baseDelay = 1000) {
  if(require('../../server/settlement/store').active())return {status:'pending',attempts:0,raw:null};
  for (let i = 0; i < maxTries; i++) {
    const delay = Math.min(baseDelay * Math.pow(2, i), 10000);
    await sleep(delay);

    console.log(
      `[Betting:Requery] Attempt ${i + 1}/${maxTries} ` +
      `for: ${providerRequestId} | delay: ${delay}ms`
    );

    const result = await requeryOnce(providerRequestId);

    console.log(`[Betting:Requery] Attempt ${i + 1} → status: ${result.status}`);

    if (result.status === 'success' || result.status === 'failed') {
      return { ...result, attempts: i + 1 };
    }
  }

  console.error(
    `[Betting:Requery] All ${maxTries} attempts done. ` +
    `Still pending: ${providerRequestId}`
  );

  return { status: 'pending', raw: null, attempts: maxTries };
}

// ─────────────────────────────────────────────────────────────────────────────
// VERIFY BETTING CUSTOMER
// ─────────────────────────────────────────────────────────────────────────────
async function verifyBettingCustomer(customerId, serviceId) {
  try {
    const result = await vtu.verifyCustomer({
      customer_id: customerId,
      service_id : serviceId
    });

    const data = result?.data || result?.customer || result || {};

    return {
      verified    : true,
      customerName: data.name          ||
                    data.customer_name ||
                    data.Customer_Name || null,
      raw         : data
    };

  } catch (e) {
    const msg = String(e?.body?.message || e.message || '').toLowerCase();

    if (
      e.status === 404           ||
      msg.includes('not found')  ||
      msg.includes('invalid')    ||
      msg.includes('does not exist')
    ) {
      return {
        verified: false,
        reason  : 'customer_not_found',
        message : 'Betting account ID not found. Please check and retry.',
        raw     : e?.body || null
      };
    }

    if (e.status === 401) {
      return {
        verified: false,
        reason  : 'upstream_auth_error',
        message : 'Provider authentication failed. Contact support.',
        raw     : e?.body || null
      };
    }

    if (e.status === 400 || e.status === 422) {
      return {
        verified: false,
        reason  : 'validation_error',
        message : e?.body?.message || e.message || 'Invalid customer ID format',
        raw     : e?.body || null
      };
    }

    console.warn('[Betting] Verify ambiguous error:', e.message);
    return {
      verified    : true,
      ambiguous   : true,
      customerName: null,
      raw         : null
    };
  }
}


// ═══════════════════════════════════════════════════════════════════════════════
//
//  🔄 CRON WORKER — RESOLVE ALL PENDING BETTING ORDERS
//
//  Finds every pending betting order in the DB, requeries VTU,
//  and marks them completed or refunded.
//
//  Call this from a cron job, setInterval, or manual trigger.
//
// ═══════════════════════════════════════════════════════════════════════════════

// Track if cron is already running to prevent overlap
let cronRunning = false;

/**
 * resolvePendingBettingOrders
 *
 * Fetches ALL pending betting orders from api_transactions,
 * requeries each one with VTU, and resolves them.
 *
 * Options:
 *   maxAge       — only process orders created within last N hours (default: 72)
 *   batchSize    — how many to process per run (default: 50)
 *   delayBetween — ms delay between each requery to avoid rate limits (default: 500)
 */
async function resolvePendingBettingOrders({
  maxAge       = 72,
  batchSize    = 50,
  delayBetween = 500
} = {}) {

  if (settlementCentre.active())return {skipped:true,reason:'central_worker'};
  if (cronRunning) {
    console.log('[Betting:Cron] Already running — skipping this cycle');
    return { skipped: true, reason: 'already_running' };
  }

  cronRunning = true;
  const startTime = Date.now();

  console.log('═══════════════════════════════════════════════════════════');
  console.log('[Betting:Cron] Starting pending orders resolver...');
  console.log('═══════════════════════════════════════════════════════════');

  const stats = {
    found    : 0,
    completed: 0,
    refunded : 0,
    pending  : 0,
    errors   : 0,
    skipped  : 0
  };

  try {
    // ── Fetch all pending betting orders ──────────────────────────────────
    const { rows: pendingOrders } = await pool.query(
      `SELECT
         id, uid, request_id, service_id,
         amount, amount_charged, customer_id,
         meta_data, created_at, status
       FROM api_transactions
       WHERE category = 'betting' AND meta_data->>'provider'='vtu'
         AND status IN ('processing-api', 'pending')
         AND created_at >= NOW() - INTERVAL '${Math.floor(maxAge)} hours'
       ORDER BY created_at ASC
       LIMIT $1`,
      [batchSize]
    );

    stats.found = pendingOrders.length;

    if (pendingOrders.length === 0) {
      console.log('[Betting:Cron] No pending betting orders found. ✅');
      return stats;
    }

    console.log(`[Betting:Cron] Found ${pendingOrders.length} pending betting orders`);

    // ── Process each pending order ────────────────────────────────────────
    for (let i = 0; i < pendingOrders.length; i++) {
      const order = pendingOrders[i];

      const {
        id: orderId,
        uid,
        request_id,
        service_id: sid,
        amount,
        customer_id,
        meta_data
      } = order;

      const providerRequestId = meta_data?.provider_request_id;
      const customerName      = meta_data?.customer_name || null;

      console.log(
        `\n[Betting:Cron] ── Order ${i + 1}/${pendingOrders.length} ──────────\n` +
        `  Order ID   : ${orderId}\n` +
        `  Request ID : ${request_id}\n` +
        `  UID        : ${uid}\n` +
        `  Platform   : ${sid}\n` +
        `  Amount     : ₦${amount}\n` +
        `  Customer   : ${customer_id}\n` +
        `  Provider ID: ${providerRequestId || 'MISSING'}`
      );

      // ── No provider request ID → can't requery → skip ────────────────
      if (!providerRequestId) {
        console.warn(
          `[Betting:Cron] ⚠️ Order ${orderId} has no provider_request_id — skipping`
        );
        stats.skipped++;
        continue;
      }

      // ── Requery VTU ──────────────────────────────────────────────────
      try {
        const result = await requeryOnce(providerRequestId);

        console.log(
          `[Betting:Cron] Order ${orderId} → VTU status: ${result.status}`
        );

        // ── SUCCESS → mark completed ───────────────────────────────────
        if (result.status === 'success') {
          await updateStatus(uid, request_id, 'completed-api',
            buildWebhookFields({
              sid,
              cleanCustomerId    : customer_id,
              verifiedCustomerName: customerName,
              providerRequestId,
              provResp           : result.raw,
              note               : 'Resolved by cron worker',
              extra              : {
                resolved_by    : 'cron',
                amount_funded  : amount
              }
            })
          );

          console.log(`[Betting:Cron] ✅ Order ${orderId} → COMPLETED`);
          stats.completed++;
        }

        // ── FAILED → refund ────────────────────────────────────────────
        else if (result.status === 'failed') {
          await refund(uid, request_id, 'provider_failed',
            buildWebhookFields({
              sid,
              cleanCustomerId    : customer_id,
              verifiedCustomerName: customerName,
              providerRequestId,
              provResp           : result.raw,
              note               : 'Failed — refunded by cron worker',
              extra              : {
                resolved_by : 'cron',
                fail_reason : 'provider_declined'
              }
            })
          );

          console.log(`[Betting:Cron] 💰 Order ${orderId} → FAILED → REFUNDED`);
          stats.refunded++;
        }

        // ── STILL PENDING ──────────────────────────────────────────────
        else {
          console.log(`[Betting:Cron] ⏳ Order ${orderId} → still pending`);
          stats.pending++;
        }

      } catch (err) {
        console.error(
          `[Betting:Cron] ❌ Error processing order ${orderId}: ${err.message}`
        );
        stats.errors++;
      }

      // ── Delay between orders to avoid rate limiting ──────────────────
      if (i < pendingOrders.length - 1) {
        await sleep(delayBetween);
      }
    }

  } catch (err) {
    console.error('[Betting:Cron] Fatal error:', err.message);
    stats.errors++;
  } finally {
    cronRunning = false;
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`[Betting:Cron] Finished in ${elapsed}s`);
  console.log(`  Found    : ${stats.found}`);
  console.log(`  Completed: ${stats.completed}`);
  console.log(`  Refunded : ${stats.refunded}`);
  console.log(`  Pending  : ${stats.pending}`);
  console.log(`  Skipped  : ${stats.skipped}`);
  console.log(`  Errors   : ${stats.errors}`);
  console.log('═══════════════════════════════════════════════════════════\n');

  return stats;
}


// ═══════════════════════════════════════════════════════════════════════════════
//
//  ⏰ AUTO-START CRON INTERVAL
//
//  Runs every 2 minutes automatically when this file is loaded.
//  Change CRON_INTERVAL_MS to adjust frequency.
//
// ═══════════════════════════════════════════════════════════════════════════════

const CRON_INTERVAL_MS = 2 * 60 * 1000;  // 2 minutes
let   cronIntervalRef  = null;

function startBettingCron(intervalMs = CRON_INTERVAL_MS) {
  if (cronIntervalRef) {
    console.log('[Betting:Cron] Already started');
    return;
  }

  console.log(
    `[Betting:Cron] ⏰ Auto-resolver started — runs every ${intervalMs / 1000}s`
  );

  // Run once immediately on startup
  setImmediate(() => {
    resolvePendingBettingOrders().catch(err => {
      console.error('[Betting:Cron] Startup run error:', err.message);
    });
  });

  // Then run on interval
  cronIntervalRef = setInterval(() => {
    resolvePendingBettingOrders().catch(err => {
      console.error('[Betting:Cron] Interval run error:', err.message);
    });
  }, intervalMs);

  // Don't prevent Node from exiting
  if (cronIntervalRef.unref) cronIntervalRef.unref();
}

function stopBettingCron() {
  if (cronIntervalRef) {
    clearInterval(cronIntervalRef);
    cronIntervalRef = null;
    console.log('[Betting:Cron] ⏹ Stopped');
  }
}

// ── Auto-start when file loads ────────────────────────────────────────────────
if(!require('../../server/settlement/store').active())startBettingCron();


// ═══════════════════════════════════════════════════════════════════════════════
//
//  🎯 MAIN CONTROLLER — POST /betting
//
// ═══════════════════════════════════════════════════════════════════════════════

exports.create = async (req, res) => {
  try {
    const input = getInput(req);

    if (process.env.DEBUG_API === 'true') {
      console.log('[Betting] input:', input);
    }

    const {
      request_id, requestId, ref,
      customer_id, customerId, user_id, userId,
      account_id,  accountId,  betting_id,
      service_id,  serviceId,  provider,  platform,
      amount,      amt: amtInput,
      force,
      skip_verify
    } = input;

    const reqId        = request_id || requestId || ref;
    const custId       = customer_id || customerId || user_id  || userId  ||
                         account_id  || accountId  || betting_id;
    const serviceValue = service_id  || serviceId  || provider || platform;
    const amountValue  = amount      || amtInput;

    // ── Required fields ────────────────────────────────────────────────────
    const missing = [];
    if (!reqId)        missing.push('request_id');
    if (!custId)       missing.push('customer_id');
    if (!serviceValue) missing.push('service_id');
    if (!amountValue)  missing.push('amount');

    if (missing.length > 0) {
      return res.status(400).json({
        success : false,
        error   : {
          code   : 'missing_fields',
          message: `Required fields missing: ${missing.join(', ')}`
        },
        received: {
          request_id : reqId        || null,
          customer_id: custId       || null,
          service_id : serviceValue || null,
          amount     : amountValue  || null
        },
        hint   : 'Send via query string, JSON body, or form-data',
        example: {
          json : '{"request_id":"abc123","customer_id":"12345678","service_id":"Bet9ja","amount":1000}',
          query: '?request_id=abc123&customer_id=12345678&service_id=Bet9ja&amount=1000'
        }
      });
    }

    // ── Auth ───────────────────────────────────────────────────────────────
    const uid = req.api?.uid || req.user?.uid;
    if (!uid) {
      return res.status(401).json({
        success: false,
        error  : { code: 'unauthorized', message: 'No user in request' }
      });
    }

    // ── Normalize service ──────────────────────────────────────────────────
    const sid = normalizeBettingService(serviceValue);
    if (!sid) {
      return res.status(400).json({
        success        : false,
        error          : {
          code   : 'invalid_service_id',
          message: 'Invalid or unsupported betting platform'
        },
        received       : serviceValue,
        valid_platforms: Object.values(BET_MAP).sort(),
        hint           : 'service_id is case-insensitive'
      });
    }

    // ── Validate amount ────────────────────────────────────────────────────
    const amt = Number(amountValue);

    if (Number.isNaN(amt) || amt <= 0) {
      return res.status(400).json({
        success : false,
        error   : { code: 'invalid_amount', message: 'Amount must be a positive number' },
        received: amountValue
      });
    }
    if (amt < 100) {
      return res.status(400).json({
        success : false,
        error   : { code: 'below_minimum_amount', message: 'Minimum is ₦100' },
        received: amt, minimum: 100
      });
    }
    if (amt > 100000) {
      return res.status(400).json({
        success : false,
        error   : { code: 'above_maximum_amount', message: 'Maximum is ₦100,000' },
        received: amt, maximum: 100000
      });
    }

    // ── Validate customer ID ───────────────────────────────────────────────
    const cleanCustomerId = String(custId).trim();
    if (cleanCustomerId.length < 3) {
      return res.status(400).json({
        success : false,
        error   : { code: 'invalid_customer_id', message: 'Customer ID is too short' },
        received: custId
      });
    }

    // ── VTU API key check ──────────────────────────────────────────────────
    if (!String(process.env.VTU_TOKEN || '').trim()) {
      return res.status(503).json({
        success: false,
        error  : { code: 'provider_unavailable', message: 'Provider not configured' }
      });
    }

    // ── VERIFY CUSTOMER ───────────────────────────────────────────────────
    const shouldSkipVerify   = isTruthy(skip_verify);
    let   verifiedCustomerName = null;
    let   verifyWasAmbiguous   = false;

    if (!shouldSkipVerify) {
      const verify = await verifyBettingCustomer(cleanCustomerId, sid);

      if (!verify.verified) {
        return res.status(404).json({
          success    : false,
          error      : {
            code   : verify.reason  || 'customer_not_found',
            message: verify.message || 'Betting account not found'
          },
          customer_id: cleanCustomerId,
          service_id : sid,
          hint       : 'Double-check your betting account ID'
        });
      }

      verifiedCustomerName = verify.customerName || null;
      verifyWasAmbiguous   = verify.ambiguous    || false;
    }

    // ── Discount ───────────────────────────────────────────────────────────
    const discountPercent   = req.rates.api_bet;
    const discountFactor    = discountPercent / 100;
    const providerRequestId = makeProviderRequestId(uid, reqId);

    console.log(
      `[Betting] ₦${amt} → ${sid} | ` +
      `Customer: ${cleanCustomerId} | ` +
      `Discount: ${discountPercent}%`
    );

    // ── Create order (deduct wallet) ───────────────────────────────────────
    const r = await createOrder({
      centreService:!!serviceEngine.selected('api','betting','vtu'),
      uid,
      category       : 'betting',
      product_name   : 'Betting',
      service_id     : sid,
      request_id     : reqId,
      baseAmount     : amt,
      customer_id    : cleanCustomerId,
      discountPercent: discountFactor,
      meta_data      : {
        customer_id         : cleanCustomerId,
        customer_name       : verifiedCustomerName,
        betting_platform    : sid,
        provider            : 'vtu',
        provider_request_id : providerRequestId,
        discount_percent    : discountPercent,
        verify_skipped      : shouldSkipVerify,
        verify_ambiguous    : verifyWasAmbiguous
      }
    });

    if (r.duplicate) {
      return res.status(409).json({
        success   : false,
        error     : { code: 'duplicate_transaction', message: 'This request_id already exists' },
        request_id: reqId
      });
    }

    if (r.insuff) {
      return res.status(402).json({
        success   : false,
        error     : { code: 'insufficient_balance', message: 'Insufficient wallet balance' },
        balance   : r.balance_before,
        required  : r.amount_charged,
        shortfall : Number((r.amount_charged - r.balance_before).toFixed(2)),
        request_id: reqId
      });
    }

    // ── Response payload ───────────────────────────────────────────────────
    const responsePayload = {
      order_id        : r.order_id,
      customer_id     : cleanCustomerId,
      customer_name   : verifiedCustomerName,
      betting_platform: sid,
      amount          : amt,
      amount_charged  : r.amount_charged.toFixed(2),
      discount        : r.discount.toFixed(2),
      initial_balance : r.balance_before.toFixed(2),
      final_balance   : r.balance_after.toFixed(2),
      request_id      : reqId
    };

    // ── Upstream disabled ──────────────────────────────────────────────────
    const fulfillUpstream = isTruthy(process.env.FULFILL_UPSTREAM) ||
                            isTruthy(req.query?.force) ||
                            isTruthy(force);

    if (!fulfillUpstream) {
      await updateStatus(uid, reqId, 'processing-api',
        buildWebhookFields({
          sid, cleanCustomerId, verifiedCustomerName,
          providerRequestId,
          note: 'upstream disabled — cron will resolve'
        })
      );

      return res.status(202).json(
        responders.processing('Betting', sid, responsePayload)
      );
    }

    // ── Call VTU betting API ───────────────────────────────────────────────
    let provResp;
    let outcome;

    try {
      if(r.centreService)return serviceEngine.api(res,r,reqId,()=>vtu.betting({
        request_id : providerRequestId,
        customer_id: cleanCustomerId,
        service_id : sid,
        amount     : amt
      }));
      provResp = await vtu.betting({
        request_id : providerRequestId,
        customer_id: cleanCustomerId,
        service_id : sid,
        amount     : amt
      });

      outcome = pickStatusFromVTU(provResp);

    } catch (e) {
      console.error('[Betting] VTU error:', e.message);
      const pe = parseProviderError(e);

      // ── Safe 4xx → refund immediately ──────────────────────────────────
      if (SAFE_HTTP_CODES.has(e.httpStatus || pe.httpStatus)) {
        if(settlementCentre.active())return settlementCentre.pending(res,reqId);
        await refund(uid, reqId, 'provider_error',
          buildWebhookFields({
            sid, cleanCustomerId, verifiedCustomerName,
            providerRequestId,
            note: `Safe HTTP ${e.httpStatus || pe.httpStatus} — auto refunded`,
            extra: { provider_error_code: pe.code }
          })
        );

        return res.status(pe.httpStatus || 422).json({
          success   : false,
          error     : { code: pe.code || 'provider_error', message: pe.displayMessage || 'Provider rejected' },
          order_id  : r.order_id,
          request_id: reqId,
          refunded  : true
        });
      }

      // ── Ambiguous error → requery immediately ──────────────────────────
      console.warn('[Betting] Ambiguous error — starting requery loop');

      const rqAfterError = await requeryUntilFinal(providerRequestId, 10, 1000);

      if (rqAfterError.status === 'success') {
        await updateStatus(uid, reqId, 'completed-api',
          buildWebhookFields({
            sid, cleanCustomerId, verifiedCustomerName,
            providerRequestId, provResp: rqAfterError.raw,
            note: 'Recovered via requery after ambiguous error',
            extra: { recovered: true, attempts: rqAfterError.attempts }
          })
        );
        return res.json(responders.completed('Betting', sid, responsePayload));
      }

      if (rqAfterError.status === 'failed') {
        if(settlementCentre.active())return settlementCentre.pending(res,reqId);
        await refund(uid, reqId, 'provider_failed',
          buildWebhookFields({
            sid, cleanCustomerId, verifiedCustomerName,
            providerRequestId, provResp: rqAfterError.raw,
            note: 'Failed confirmed via requery after ambiguous error',
            extra: { attempts: rqAfterError.attempts }
          })
        );
        return res.status(422).json({
          success   : false,
          error     : { code: 'provider_failed', message: 'Transaction failed. Wallet refunded.' },
          order_id  : r.order_id,
          request_id: reqId,
          refunded  : true
        });
      }

      // ── Still pending → cron will handle it ────────────────────────────
      await updateStatus(uid, reqId, 'processing-api',
        buildWebhookFields({
          sid, cleanCustomerId, verifiedCustomerName,
          providerRequestId,
          note     : `Pending after ${rqAfterError.attempts} requery attempts — cron will resolve`,
          ambiguous: true,
          extra    : { original_error: e.message, attempts: rqAfterError.attempts }
        })
      );

      return res.status(202).json({
        success   : false,
        error     : { code: 'provider_timeout', message: 'Transaction being verified automatically.' },
        order_id  : r.order_id,
        request_id: reqId,
        status    : 'pending',
        note      : 'You will be notified via webhook once confirmed. Do NOT retry.'
      });
    }

    // ── Pending → requery until final ─────────────────────────────────────
    if (outcome === 'pending') {
      console.log(`[Betting] Initial response pending — starting requery loop`);

      const rq = await requeryUntilFinal(providerRequestId, 10, 1000);

      console.log(`[Betting] Requery finished → status: ${rq.status} | attempts: ${rq.attempts}`);

      if (rq.status !== 'pending') {
        outcome = rq.status;
        if (rq.raw) provResp = rq.raw;
      }
    }

    // ── Success ────────────────────────────────────────────────────────────
    if (outcome === 'success') {
      await updateStatus(uid, reqId, 'completed-api',
        buildWebhookFields({
          sid, cleanCustomerId, verifiedCustomerName,
          providerRequestId, provResp,
          note : `Betting funded successfully — ${sid}`,
          extra: { amount_funded: amt }
        })
      );

      return res.json(responders.completed('Betting', sid, responsePayload));
    }

    // ── Failed → refund ────────────────────────────────────────────────────
    if (outcome === 'failed') {
      if(settlementCentre.active())return settlementCentre.pending(res,reqId);
      await refund(uid, reqId, 'provider_failed',
        buildWebhookFields({
          sid, cleanCustomerId, verifiedCustomerName,
          providerRequestId, provResp,
          note : `${sid} declined the transaction`,
          extra: { fail_reason: 'provider_declined' }
        })
      );

      const msg = provResp?.message     ||
                  provResp?.msg         ||
                  provResp?.data?.message ||
                  'Provider declined the transaction';

      return res.status(422).json({
        success   : false,
        error     : { code: 'provider_failed', message: String(msg) },
        order_id  : r.order_id,
        request_id: reqId,
        refunded  : true,
        hint      : 'Check your betting account ID and try again'
      });
    }

    // ── Still pending → cron will resolve ──────────────────────────────────
    await updateStatus(uid, reqId, 'processing-api',
      buildWebhookFields({
        sid, cleanCustomerId, verifiedCustomerName,
        providerRequestId, provResp,
        note : 'Still pending — cron worker will auto-resolve',
        extra: { cron_will_resolve: true }
      })
    );

    return res.status(202).json({
      ...responders.processing('Betting', sid, responsePayload),
      note: 'Transaction is being processed. You will be notified via webhook.'
    });

  } catch (e) {
    console.error('[Betting] create error:', e);
    return res.status(500).json({
      success: false,
      error  : { code: 'server_error', message: 'Internal server error' }
    });
  }
};


// ═══════════════════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════
exports.resolvePendingBettingOrders = resolvePendingBettingOrders;
exports.startBettingCron            = startBettingCron;
exports.stopBettingCron             = stopBettingCron;
