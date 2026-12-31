
'use strict';
// /API/controllers/a2c.js
// Airtime to Cash — API Users (token-based)
// Provider: 2FAST — 3-step state machine

const { badRequest }             = require('../utils/errors');
const { updateStatus }           = require('./_createOrder');
const amaksub                    = require('../utils/provider_amaksub');
const crypto                     = require('crypto');

// ── DB ────────────────────────────────────────────────────────────────────
let pool;
try       { pool = require('../../db').pool; }
catch (_) { pool = require('../db').pool;    }

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG — all from .env
// ─────────────────────────────────────────────────────────────────────────────
const A2C_CHARGE_PERCENT     = Number(process.env.A2C_CHARGE_PERCENT_API  ?? 8);
const A2C_FLAT_FEE           = Number(process.env.A2C_FLAT_FEE            ?? 0);
const A2C_FLAT_FEE_THRESHOLD = Number(process.env.A2C_FLAT_FEE_THRESHOLD  ?? 500);
const A2C_MIN_AMOUNT         = Number(process.env.A2C_MIN_AMOUNT           ?? 100);
const A2C_MAX_AMOUNT         = Number(process.env.A2C_MAX_AMOUNT           ?? 50000);
const A2C_SESSION_HOURS      = Number(process.env.A2C_SESSION_HOURS        ?? 2);

// ── Network mapping ───────────────────────────────────────────────────────
const NETWORKS = {
  'mtn'    : { id: '1', name: 'MTN'     },
  'airtel' : { id: '2', name: 'Airtel'  },
  'glo'    : { id: '3', name: 'Glo'     },
  '9mobile': { id: '4', name: '9mobile' }
};

const NETWORK_BY_ID = {
  '1': 'mtn', '2': 'airtel', '3': 'glo', '4': '9mobile'
};

// ─────────────────────────────────────────────────────────────────────────────
// CLEAN RESPONSE MESSAGES
// ─────────────────────────────────────────────────────────────────────────────
const A2C_MESSAGES = {
  otp_sent              : 'OTP sent to your number. Enter it to continue.',
  otp_send_failed       : 'Could not send OTP. Please check your number and try again.',
  session_active_step2  : 'You have an active session. Continue with OTP verification.',
  session_active_step3  : 'OTP already verified. Proceed to transfer.',
  otp_verified          : 'OTP verified successfully. Proceed to transfer.',
  otp_already_verified  : 'OTP already verified. Proceed to transfer.',
  otp_invalid           : 'Invalid OTP. Please check and try again.',
  otp_verify_failed     : 'OTP verification failed. Please try again.',
  transfer_success      : (payout) => `₦${payout.toLocaleString()} has been added to your wallet.`,
  transfer_failed_pin   : 'Transfer failed. Please check your SIM PIN and try again.',
  transfer_failed_airtime: 'Transfer failed. Ensure you have sufficient airtime to transfer.',
  transfer_failed_generic: 'Transfer could not be completed. Please check your details and try again.',
  transfer_error_generic : 'An error occurred during transfer. Please try again.',
  session_expired       : 'Your session has expired. Please start again from step 1.',
  session_not_found     : 'Session not found. Please start again from step 1.',
  otp_not_verified      : 'Please complete OTP verification (step 2) before transferring.',
};

// ─────────────────────────────────────────────────────────────────────────────
// CLASSIFY TRANSFER FAILURE
// ─────────────────────────────────────────────────────────────────────────────
function classifyTransferFailure(providerMessage) {
  if (!providerMessage) return 'transfer_failed_generic';
  const msg = String(providerMessage).toLowerCase();

  if (/pin|wrong\s*pin|invalid\s*pin|incorrect\s*pin|pin\s*mismatch/.test(msg)) {
    return 'transfer_failed_pin';
  }
  if (/airtime|insufficient|balance|low|fund|not\s*enough|credit/.test(msg)) {
    return 'transfer_failed_airtime';
  }
  return 'transfer_failed_generic';
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────
function normalizePhone(input) {
  if (!input) return null;
  let d = String(input).replace(/\D/g, '');
  if (d.startsWith('234') && d.length >= 13) d = '0' + d.slice(3);
  if (d.length === 10 && !d.startsWith('0')) d = '0' + d;
  return d.length === 11 ? d : null;
}

function normalizeNetwork(value) {
  if (!value) return null;
  const v = String(value).toLowerCase().trim();
  if (NETWORKS[v])      return v;
  if (NETWORK_BY_ID[v]) return NETWORK_BY_ID[v];
  const aliases = {
    'mtn-ng'    : 'mtn',
    'airtel-ng' : 'airtel',
    'glo-ng'    : 'glo',
    'etisalat'  : '9mobile',
    '9mobile-ng': '9mobile'
  };
  return aliases[v] || null;
}

function generateRequestId(uid) {
  return `A2C_${String(uid).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function calculatePayout(amount,R) {
 const A2C_CHARGE_PERCENT=R.api_convert,A2C_FLAT_FEE=R.api_flat,A2C_FLAT_FEE_THRESHOLD=R.api_limit;
  const chargePercent = A2C_CHARGE_PERCENT;
  const percentCharge = Number((amount * chargePercent / 100).toFixed(2));
  const flatFee       = (A2C_FLAT_FEE > 0 && amount < A2C_FLAT_FEE_THRESHOLD) ? A2C_FLAT_FEE : 0;
  const totalCharge   = Number((percentCharge + flatFee).toFixed(2));
  const payout        = Math.max(0, Number((amount - totalCharge).toFixed(2)));
  return { chargePercent, percentCharge, flatFee, totalCharge, payout };
}

function pickProviderStatus(resp) {
  const s   = String(resp?.status  || '').toLowerCase();
  const msg = String(resp?.message || '').toLowerCase();
  if (s === 'success')                                   return 'success';
  if (s === 'failed' || s === 'error')                   return 'failed';
  if (msg.includes('gifted') || msg.includes('success')) return 'success';
  if (msg.includes('fail')   || msg.includes('error')  || msg.includes('insufficient')) return 'failed';
  return 'failed';
}

function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) return req.input;
  return { ...req.query, ...req.params, ...req.body };
}

let txColsCache = null;
async function getTxColumns(client) {
  if (txColsCache) return txColsCache;
  const { rows } = await client.query(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'transactions'`
  );
  txColsCache = rows.map(r => r.column_name);
  return txColsCache;
}

// ─────────────────────────────────────────────────────────────────────────────
// FIRE WEBHOOK HELPER
// ─────────────────────────────────────────────────────────────────────────────
async function fireA2CWebhook(uid, requestId, status, {
  phone, networkKey, networkName,
  amount, chargePercent, flatFee,
  totalCharge, payout,
  balanceBefore, balanceAfter,
  failureMessageKey = null,
  note = null
} = {}) {
  try {
    const cleanFailureReason = failureMessageKey
      ? (A2C_MESSAGES[failureMessageKey] || A2C_MESSAGES.transfer_failed_generic)
      : null;

    await updateStatus(uid, requestId, status, {
      phone_number      : phone,
      network           : networkKey,
      network_name      : networkName,
      airtime_amount    : amount,
      charge_percent    : chargePercent,
      flat_fee          : flatFee,
      total_charge      : totalCharge,
      payout            : payout,
      balance_before    : balanceBefore,
      balance_after     : balanceAfter,
      provider          : 'VTU 3',
      failure_reason    : failureMessageKey || null,
      reason_message    : cleanFailureReason,
      note              : note || null,
      extra: {
        type           : 'airtime_to_cash',
        airtime_amount : amount,
        payout_amount  : payout,
        charge_percent : chargePercent,
        flat_fee       : flatFee,
        total_charge   : totalCharge
      }
    });
  } catch (err) {
    console.error('[A2C API] fireA2CWebhook error:', err.message);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SESSION HELPERS
// ─────────────────────────────────────────────────────────────────────────────
async function getCachedSession(uid, phone, networkId) {
  const { rows } = await pool.query(
    `SELECT id, client_id, otp_verified, step, expires_at
     FROM a2c_sessions
     WHERE uid          = $1
       AND phone_number = $2
       AND network_id   = $3
       AND expires_at   > NOW()
       AND client_id    IS NOT NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [uid, phone, networkId]
  );
  return rows[0] || null;
}

async function saveSession(uid, phone, networkId, networkName, clientId) {
  const expiresAt = new Date(Date.now() + A2C_SESSION_HOURS * 60 * 60 * 1000);
  const { rows }  = await pool.query(
    `INSERT INTO a2c_sessions
     (uid, phone_number, network_id, network_name, client_id, step, expires_at)
     VALUES ($1, $2, $3, $4, $5, 1, $6)
     RETURNING id, expires_at`,
    [uid, phone, networkId, networkName, clientId || 'pending_otp', expiresAt]
  );
  return rows[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// CREDIT WALLET
// ─────────────────────────────────────────────────────────────────────────────
async function creditWallet({
  uid, requestId, phone,
  networkKey, networkName,
  amount, payout, flatFee, totalCharge, chargePercent,
  providerResponse
}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const uRes = await client.query(
      'SELECT balance FROM users WHERE uid = $1 FOR UPDATE',
      [uid]
    );
    if (!uRes.rows.length) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'User not found' };
    }

    const balanceBefore = Number(uRes.rows[0].balance || 0);
    const balanceAfter  = Number((balanceBefore + payout).toFixed(2));

    await client.query(
      'UPDATE users SET balance = $1 WHERE uid = $2',
      [balanceAfter, uid]
    );

    await client.query(
      `INSERT INTO api_transactions
       (uid, request_id, category, service_id, product_name, status,
        amount, discount, amount_charged,
        initial_balance, final_balance, customer_id, meta_data)
       VALUES ($1,$2,'airtime_cash',$3,$4,'completed-api',
               $5, 0, $6, $7, $8, $9, $10::jsonb)`,
      [
        uid, requestId, networkKey,
        `Airtime→Cash ${networkName} ₦${amount.toLocaleString()}`,
        payout,
        totalCharge,
        balanceBefore,
        balanceAfter,
        phone,
        JSON.stringify({
          phone,
          network          : networkKey,
          network_name     : networkName,
          airtime_amount   : amount,
          charge_percent   : chargePercent,
          flat_fee         : flatFee,
          total_charge     : totalCharge,
          payout,
          provider         : '2FAST',
          provider_response: providerResponse
        })
      ]
    );

    const colNames = await getTxColumns(client);
    const fields = ['uid','type','status','amount','fee','balance_before','balance_after'];
    const values = [uid, 'airtime_cash_api_credit', 'completed-api', payout, totalCharge, balanceBefore, balanceAfter];

    if (colNames.includes('request_id'))     { fields.push('request_id');     values.push(requestId); }
    if (colNames.includes('transaction_ref')){ fields.push('transaction_ref'); values.push(requestId); }
    if (colNames.includes('phone'))          { fields.push('phone');           values.push(phone); }
    if (colNames.includes('product'))        {
      fields.push('product');
      values.push(`Airtime→Cash ${networkName} ₦${amount.toLocaleString()}`);
    }
    if (colNames.includes('service_id'))     { fields.push('service_id');      values.push(networkKey); }
    if (colNames.includes('message'))        {
      fields.push('message');
      values.push(
        flatFee > 0
          ? `Converted ₦${amount} airtime to ₦${payout} cash (${chargePercent}% + ₦${flatFee} fee)`
          : `Converted ₦${amount} airtime to ₦${payout} cash (${chargePercent}% charge)`
      );
    }
    if (colNames.includes('created_at'))     { fields.push('created_at');      values.push(new Date()); }

    const placeholders = values.map((_, i) => `$${i + 1}`).join(', ');
    await client.query(
      `INSERT INTO transactions (${fields.join(', ')}) VALUES (${placeholders})`,
      values
    );

    await client.query(
      `INSERT INTO a2c_transactions
       (request_id, uid, phone_number, network_id, network_name,
        amount, charge_percent, flat_fee, total_charge, payout_amount,
        balance_before, balance_after,
        status, provider, provider_response, message, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
               'success','2FAST',$13,$14,NOW())`,
      [
        requestId, uid, phone,
        NETWORKS[networkKey]?.id || '1',
        networkKey,
        amount, chargePercent, flatFee, totalCharge, payout,
        balanceBefore, balanceAfter,
        JSON.stringify(providerResponse),
        A2C_MESSAGES.transfer_success(payout)
      ]
    );

    await client.query('COMMIT');
    return { ok: true, balanceBefore, balanceAfter };

  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// LOG FAILED
// ─────────────────────────────────────────────────────────────────────────────
async function logFailed({
  requestId, uid, phone,
  networkKey, networkName,
  amount, flatFee, totalCharge, chargePercent, payout,
  providerResponse, cleanMessage
}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const uRes           = await client.query('SELECT balance FROM users WHERE uid = $1', [uid]);
    const currentBalance = Number(uRes.rows[0]?.balance || 0);
    const safeMessage    = cleanMessage || A2C_MESSAGES.transfer_failed_generic;

    await client.query(
      `INSERT INTO a2c_transactions
       (request_id, uid, phone_number, network_id, network_name,
        amount, charge_percent, flat_fee, total_charge, payout_amount,
        status, provider, provider_response, message)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'failed','2FAST',$11,$12)
       ON CONFLICT (request_id) DO NOTHING`,
      [
        requestId, uid, phone,
        NETWORKS[networkKey]?.id || '1',
        networkKey,
        amount, chargePercent, flatFee, totalCharge, payout,
        JSON.stringify(providerResponse || {}),
        safeMessage
      ]
    );

    await client.query(
      `INSERT INTO api_transactions
       (uid, request_id, category, service_id, product_name, status,
        amount, discount, amount_charged,
        initial_balance, final_balance, customer_id, meta_data)
       VALUES ($1,$2,'airtime_cash',$3,$4,'failed-api',
               $5, 0, $6, $7, $8, $9, $10::jsonb)
       ON CONFLICT (request_id) DO NOTHING`,
      [
        uid, requestId, networkKey,
        `Airtime→Cash ${networkName} ₦${amount.toLocaleString()}`,
        payout,
        totalCharge,
        currentBalance,
        currentBalance,
        phone,
        JSON.stringify({
          phone,
          network       : networkKey,
          network_name  : networkName,
          airtime_amount: amount,
          charge_percent: chargePercent,
          flat_fee      : flatFee,
          total_charge  : totalCharge,
          failure_reason: safeMessage,
          provider      : '2FAST'
        })
      ]
    );

    const colNames = await getTxColumns(client);
    const fields = ['uid','type','status','amount','fee','balance_before','balance_after'];
    const values = [uid, 'airtime_cash_api_credit', 'failed-api', payout, totalCharge, currentBalance, currentBalance];

    if (colNames.includes('request_id'))     { fields.push('request_id');     values.push(requestId); }
    if (colNames.includes('transaction_ref')){ fields.push('transaction_ref'); values.push(requestId); }
    if (colNames.includes('phone'))          { fields.push('phone');           values.push(phone); }
    if (colNames.includes('product'))        {
      fields.push('product');
      values.push(`Airtime→Cash ${networkName} ₦${amount.toLocaleString()}`);
    }
    if (colNames.includes('service_id'))     { fields.push('service_id');      values.push(networkKey); }
    if (colNames.includes('message'))        { fields.push('message');         values.push(safeMessage); }
    if (colNames.includes('created_at'))     { fields.push('created_at');      values.push(new Date()); }

    const placeholders = values.map((_, i) => `$${i + 1}`).join(', ');
    await client.query(
      `INSERT INTO transactions (${fields.join(', ')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
      values
    );

    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[A2C API] logFailed error:', err.message);
  } finally {
    client.release();
  }
}

// ═════════════════════════════════════════════════════════════════════════════
// CONTROLLERS
// ═════════════════════════════════════════════════════════════════════════════

// ─────────────────────────────────────────────────────────────────────────────
// GET /config
// ─────────────────────────────────────────────────────────────────────────────
exports.config = async (req, res) => {
 const A2C_CHARGE_PERCENT=req.rates.api_convert,A2C_FLAT_FEE=req.rates.api_flat,A2C_FLAT_FEE_THRESHOLD=req.rates.api_limit;
  try {
    res.json({
      success: true,
      data: {
        charge_percent    : A2C_CHARGE_PERCENT,
        flat_fee          : A2C_FLAT_FEE,
        flat_fee_threshold: A2C_FLAT_FEE_THRESHOLD,
        min_amount        : A2C_MIN_AMOUNT,
        max_amount        : A2C_MAX_AMOUNT,
        session_hours     : A2C_SESSION_HOURS,
        note: A2C_FLAT_FEE > 0
          ? `${A2C_CHARGE_PERCENT}% charge + ₦${A2C_FLAT_FEE} flat fee below ₦${A2C_FLAT_FEE_THRESHOLD}.`
          : `${A2C_CHARGE_PERCENT}% charge only. No flat fee.`,
        networks: Object.keys(NETWORKS).map(k => ({
          key : k,
          id  : NETWORKS[k].id,
          name: NETWORKS[k].name
        }))
      }
    });
  } catch (e) {
    console.error('[A2C API] config error:', e);
    res.status(500).json({ success: false, error: { code: 'server_error', message: 'Server error' } });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /request-otp — Step 1
// ─────────────────────────────────────────────────────────────────────────────
exports.requestOTP = async (req, res) => {
  try {
    const uid = req.api?.uid || req.user?.uid;
    if (!uid) return badRequest(res, 'unauthorized', 'No user in request');

    const input      = getInput(req);
    const rawPhone   = input.phone || input.mobile || input.phoneNumber || input.phone_number;
    const rawNetwork = input.network || input.service_id || input.network_id;

    const ph = normalizePhone(rawPhone);
    if (!ph) {
      return res.status(400).json({
        success: false,
        error  : { code: 'invalid_phone', message: 'Enter a valid 11-digit phone number' },
        received: rawPhone,
        hint   : 'Format: 08012345678 or 2348012345678'
      });
    }

    const net = normalizeNetwork(rawNetwork);
    if (!net) {
      return res.status(400).json({
        success     : false,
        error       : { code: 'invalid_network', message: 'Invalid network' },
        received    : rawNetwork,
        valid_values: ['mtn', 'airtel', 'glo', '9mobile', '1', '2', '3', '4'],
        hint        : '1=MTN, 2=Airtel'
      });
    }

    const netInfo = NETWORKS[net];

    // Check cached session
    const cached = await getCachedSession(uid, ph, netInfo.id);
    if (cached) {
      return res.json({
        success: true,
        step   : cached.otp_verified ? 3 : 2,
        message: cached.otp_verified ? A2C_MESSAGES.session_active_step3 : A2C_MESSAGES.session_active_step2,
        data: {
          session_id  : cached.id,
          client_id   : cached.client_id,
          phone       : ph,
          network     : net,
          network_name: netInfo.name,
          network_id  : netInfo.id,
          otp_verified: cached.otp_verified,
          expires_at  : cached.expires_at,
          cached      : true
        }
      });
    }

    if (!String(process.env.AMAKSUB_CONTRACT_ID || process.env.TWOFAST_API_KEY || '').trim()) {
      return res.status(503).json({
        success: false,
        error  : { code: 'provider_unavailable', message: 'A2C service not configured' }
      });
    }

    console.log(`[A2C API] Step 1 | phone=${ph} | network=${netInfo.name} | uid=${uid}`);

    let response;
    try {
      response = await amaksub.a2cRequestOTP({
        networkId  : netInfo.id,
        phoneNumber: ph
      });
    } catch (err) {
      console.error('[A2C API] Step 1 error:', err.message);
      return res.status(502).json({
        success: false,
        error  : { code: 'otp_request_failed', message: A2C_MESSAGES.otp_send_failed }
      });
    }

    console.log('[A2C API] Step 1 response:', JSON.stringify(response));

    // Handle 2FAST dynamic outputs: skip_otp or standard pending session
    const isSkipOtp = !!response?.skip_otp;
    const clientId  = response?.identifier || 'pending_otp';

    const saved = await saveSession(uid, ph, netInfo.id, net, clientId);

    if (isSkipOtp) {
      await pool.query(
        `UPDATE a2c_sessions SET otp_verified = TRUE, step = 2, updated_at = NOW() WHERE id = $1`,
        [saved.id]
      );
    }

    return res.json({
      success: true,
      step   : isSkipOtp ? 3 : 2,
      message: isSkipOtp ? A2C_MESSAGES.session_active_step3 : A2C_MESSAGES.otp_sent,
      data   : {
        session_id  : saved.id,
        client_id   : clientId,
        phone       : ph,
        network     : net,
        network_name: netInfo.name,
        network_id  : netInfo.id,
        otp_verified: isSkipOtp,
        expires_at  : saved.expires_at,
        cached      : false
      }
    });

  } catch (e) {
    console.error('[A2C API] requestOTP error:', e);
    return res.status(500).json({ success: false, error: { code: 'server_error', message: 'Server error' } });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /verify-otp — Step 2
// ─────────────────────────────────────────────────────────────────────────────
exports.verifyOTP = async (req, res) => {
  try {
    const uid = req.api?.uid || req.user?.uid;
    if (!uid) return badRequest(res, 'unauthorized', 'No user in request');

    const input                = getInput(req);
    const { session_id, otp } = input;

    if (!session_id || !otp) {
      return res.status(400).json({
        success: false,
        error  : { code: 'missing_fields', message: 'session_id and otp are required' }
      });
    }

    const { rows } = await pool.query(
      `SELECT * FROM a2c_sessions WHERE id = $1 AND uid = $2 AND expires_at > NOW()`,
      [session_id, uid]
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        error  : { code: 'session_expired', message: A2C_MESSAGES.session_expired }
      });
    }

    const session = rows[0];

    if (session.otp_verified && session.client_id !== 'pending_otp') {
      return res.json({
        success: true,
        step   : 3,
        message: A2C_MESSAGES.otp_already_verified,
        data   : {
          session_id  : session.id,
          client_id   : session.client_id,
          phone       : session.phone_number,
          network     : session.network_name,
          network_id  : session.network_id,
          network_name: NETWORKS[session.network_name]?.name || session.network_name,
          otp_verified: true,
          expires_at  : session.expires_at
        }
      });
    }

    console.log(`[A2C API] Step 2 | session=${session_id} | uid=${uid}`);

    let response;
    try {
      response = await amaksub.a2cVerifyOTP({
        networkId  : session.network_id,
        phoneNumber: session.phone_number,
        otp        : String(otp)
      });
    } catch (err) {
      console.error('[A2C API] Step 2 error:', err.message);
      return res.status(502).json({
        success: false,
        error  : { code: 'otp_verify_failed', message: A2C_MESSAGES.otp_verify_failed }
      });
    }

    console.log('[A2C API] Step 2 response:', JSON.stringify(response));

    const s = String(response?.status || '').toLowerCase();
    const verified = s === 'success' || !!response?.identifier;
    const identifier = response?.identifier || response?.data?.identifier;

    if (!verified || !identifier) {
      return res.status(422).json({
        success: false,
        error  : { code: 'otp_invalid', message: A2C_MESSAGES.otp_invalid }
      });
    }

    // Save verified state AND update the identifier returned from 2FAST
    await pool.query(
      `UPDATE a2c_sessions
       SET otp_verified = TRUE, client_id = $2, step = 2, updated_at = NOW()
       WHERE id = $1`,
      [session_id, identifier]
    );

    return res.json({
      success: true,
      step   : 3,
      message: A2C_MESSAGES.otp_verified,
      data   : {
        session_id  : session.id,
        client_id   : identifier,
        phone       : session.phone_number,
        network     : session.network_name,
        network_id  : session.network_id,
        network_name: NETWORKS[session.network_name]?.name || session.network_name,
        otp_verified: true,
        expires_at  : session.expires_at
      }
    });

  } catch (e) {
    console.error('[A2C API] verifyOTP error:', e);
    return res.status(500).json({ success: false, error: { code: 'server_error', message: 'Server error' } });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /transfer — Step 3
// ─────────────────────────────────────────────────────────────────────────────
exports.transfer = async (req, res) => {
  try {
    const uid = req.api?.uid || req.user?.uid;
    if (!uid) return badRequest(res, 'unauthorized', 'No user in request');

    const input      = getInput(req);
    const amtValue   = input.amount     || input.amt;
    const pinValue   = input.pin        || input.sim_pin;
    const reqId      = input.request_id || input.requestId || input.ref;
    const session_id = input.session_id;

    const missing = [];
    if (!session_id) missing.push('session_id');
    if (!amtValue)   missing.push('amount');
    if (!pinValue)   missing.push('pin');

    if (missing.length) {
      return res.status(400).json({
        success: false,
        error  : { code: 'missing_fields', message: `Required: ${missing.join(', ')}` }
      });
    }

    const parsedAmt = Number(amtValue);
    if (!Number.isFinite(parsedAmt) || parsedAmt < A2C_MIN_AMOUNT) {
      return res.status(400).json({
        success : false,
        error   : { code: 'invalid_amount', message: `Minimum amount is ₦${A2C_MIN_AMOUNT}` }
      });
    }
    if (parsedAmt > A2C_MAX_AMOUNT) {
      return res.status(400).json({
        success : false,
        error   : { code: 'invalid_amount', message: `Maximum amount is ₦${A2C_MAX_AMOUNT.toLocaleString()}` }
      });
    }

    const pinStr = String(pinValue).trim();
    if (!/^\d{4,6}$/.test(pinStr)) {
      return res.status(400).json({
        success: false,
        error  : { code: 'invalid_pin', message: 'SIM PIN must be 4-6 digits' }
      });
    }

    const { rows } = await pool.query(
      `SELECT * FROM a2c_sessions WHERE id = $1 AND uid = $2 AND expires_at > NOW()`,
      [session_id, uid]
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        error  : { code: 'session_expired', message: A2C_MESSAGES.session_expired }
      });
    }

    const session = rows[0];

    if (!session.otp_verified || session.client_id === 'pending_otp') {
      return res.status(400).json({
        success: false,
        error  : { code: 'otp_not_verified', message: A2C_MESSAGES.otp_not_verified }
      });
    }

    const { chargePercent, flatFee, totalCharge, payout } = calculatePayout(parsedAmt,req.rates);

    if (payout <= 0) {
      return res.status(400).json({
        success: false,
        error  : { code: 'amount_too_small', message: 'Amount too small after charges' }
      });
    }

    const finalRequestId = reqId || generateRequestId(uid);
    const networkName    = NETWORKS[session.network_name]?.name || session.network_name;

    // Duplicate check
    const dup = await pool.query('SELECT 1 FROM a2c_transactions WHERE request_id = $1', [finalRequestId]);
    if (dup.rowCount > 0) {
      return res.status(409).json({
        success   : false,
        error     : { code: 'duplicate_request', message: 'request_id already used' }
      });
    }

    if (!String(process.env.AMAKSUB_CONTRACT_ID || process.env.TWOFAST_API_KEY || '').trim()) {
      return res.status(503).json({
        success: false,
        error  : { code: 'provider_unavailable', message: 'A2C service not configured' }
      });
    }

    console.log(`[A2C API] Step 3 | phone=${session.phone_number} | network=${networkName} | amount=₦${parsedAmt}`);

    let response;
    try {
      response = await amaksub.a2cTransfer({
        networkId  : session.network_id,
        phoneNumber: session.phone_number,
        identifier : session.client_id, // Passed dynamically from database session mapping
        amount     : parsedAmt,
        pin        : pinStr,
        reference  : finalRequestId
      });
    } catch (err) {
      console.error('[A2C API] Step 3 error:', err.message);

      const failureKey    = classifyTransferFailure(err.message);
      const cleanMessage  = A2C_MESSAGES[failureKey] || A2C_MESSAGES.transfer_error_generic;

      await logFailed({
        requestId       : finalRequestId,
        uid,
        phone           : session.phone_number,
        networkKey      : session.network_name,
        networkName,
        amount          : parsedAmt,
        flatFee,
        totalCharge,
        chargePercent,
        payout,
        providerResponse: err.body || { error: 'provider_error' },
        cleanMessage
      });

      setImmediate(async () => {
        await fireA2CWebhook(uid, finalRequestId, 'failed-api', {
          phone           : session.phone_number,
          networkKey      : session.network_name,
          networkName,
          amount          : parsedAmt,
          chargePercent,
          flatFee,
          totalCharge,
          payout,
          balanceBefore   : null,
          balanceAfter    : null,
          failureMessageKey: failureKey
        });
      });

      return res.status(422).json({
        success   : false,
        message   : cleanMessage,
        error     : { code: 'transfer_failed', message: cleanMessage },
        data: {
          request_id: finalRequestId,
          phone     : session.phone_number,
          network   : session.network_name,
          network_name: networkName,
          airtime_amount: parsedAmt,
          status    : 'failed'
        }
      });
    }

    console.log('[A2C API] Step 3 response:', JSON.stringify(response));

    const outcome = pickProviderStatus(response);

    if (outcome === 'success') {
      const credit = await creditWallet({
        uid,
        requestId       : finalRequestId,
        phone           : session.phone_number,
        networkKey      : session.network_name,
        networkName,
        amount          : parsedAmt,
        payout,
        flatFee,
        totalCharge,
        chargePercent,
        providerResponse: response
      });

      if (!credit.ok) {
        return res.status(500).json({
          success   : false,
          error     : { code: 'credit_failed', message: credit.error || 'Failed to credit wallet' },
          request_id: finalRequestId
        });
      }

      await pool.query(
        'UPDATE a2c_sessions SET step = 3, updated_at = NOW() WHERE id = $1',
        [session_id]
      );

      setImmediate(async () => {
        await fireA2CWebhook(uid, finalRequestId, 'completed-api', {
          phone         : session.phone_number,
          networkKey    : session.network_name,
          networkName,
          amount        : parsedAmt,
          chargePercent,
          flatFee,
          totalCharge,
          payout,
          balanceBefore : credit.balanceBefore,
          balanceAfter  : credit.balanceAfter,
          note          : A2C_MESSAGES.transfer_success(payout)
        });
      });

      return res.json({
        success: true,
        message: A2C_MESSAGES.transfer_success(payout),
        data   : {
          request_id    : finalRequestId,
          phone         : session.phone_number,
          network       : session.network_name,
          network_name  : networkName,
          airtime_amount: parsedAmt,
          charge_percent: chargePercent,
          flat_fee      : flatFee,
          total_charge  : totalCharge,
          payout,
          balance_before: credit.balanceBefore.toFixed(2),
          balance_after : credit.balanceAfter.toFixed(2),
          status        : 'success'
        }
      });
    }

    // Handle standard API fail mapping
    const failureKey   = classifyTransferFailure(response?.message);
    const cleanMessage = A2C_MESSAGES[failureKey] || A2C_MESSAGES.transfer_failed_generic;

    await logFailed({
      requestId       : finalRequestId,
      uid,
      phone           : session.phone_number,
      networkKey      : session.network_name,
      networkName,
      amount          : parsedAmt,
      flatFee,
      totalCharge,
      chargePercent,
      payout,
      providerResponse: response,
      cleanMessage
    });

    setImmediate(async () => {
      await fireA2CWebhook(uid, finalRequestId, 'failed-api', {
        phone            : session.phone_number,
        networkKey       : session.network_name,
        networkName,
        amount           : parsedAmt,
        chargePercent,
        flatFee,
        totalCharge,
        payout,
        balanceBefore    : null,
        balanceAfter     : null,
        failureMessageKey: failureKey
      });
    });

    return res.status(422).json({
      success : false,
      message : cleanMessage,
      error   : { code: 'transfer_failed', message: cleanMessage },
      data: {
        request_id    : finalRequestId,
        phone         : session.phone_number,
        network       : session.network_name,
        network_name  : networkName,
        airtime_amount: parsedAmt,
        status        : 'failed'
      }
    });

  } catch (e) {
    console.error('[A2C API] transfer error:', e);
    return res.status(500).json({ success: false, error: { code: 'server_error', message: 'Server error' } });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /check-session
// ─────────────────────────────────────────────────────────────────────────────
exports.checkSession = async (req, res) => {
  try {
    const uid = req.api?.uid || req.user?.uid;
    if (!uid) return badRequest(res, 'unauthorized', 'No user in request');

    const input      = getInput(req);
    const rawPhone   = input.phone || input.mobile || input.phoneNumber || input.phone_number;
    const rawNetwork = input.network || input.service_id || input.network_id;

    const ph  = normalizePhone(rawPhone);
    const net = normalizeNetwork(rawNetwork);

    if (!ph || !net) {
      return res.json({ success: true, has_session: false, message: 'No active session' });
    }

    const cached = await getCachedSession(uid, ph, NETWORKS[net].id);

    if (cached) {
      return res.json({
        success    : true,
        has_session: true,
        data       : {
          session_id  : cached.id,
          client_id   : cached.client_id,
          phone       : ph,
          network     : net,
          network_name: NETWORKS[net].name,
          otp_verified: cached.otp_verified,
          current_step: cached.otp_verified ? 3 : 2,
          expires_at  : cached.expires_at
        }
      });
    }

    return res.json({ success: true, has_session: false, message: 'No active session. Start with step 1.' });

  } catch (e) {
    console.error('[A2C API] checkSession error:', e);
    return res.status(500).json({ success: false, error: { code: 'server_error', message: 'Server error' } });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /recent
// ─────────────────────────────────────────────────────────────────────────────
exports.recent = async (req, res) => {
  try {
    const uid = req.api?.uid || req.user?.uid;
    if (!uid) return badRequest(res, 'unauthorized', 'No user in request');

    const limit = Math.min(parseInt(req.query?.limit || '10', 10), 50);

    const { rows } = await pool.query(
      `SELECT id, request_id, phone_number, network_name,
              amount, charge_percent, flat_fee, total_charge,
              payout_amount, balance_before, balance_after,
              status, message, created_at, completed_at
       FROM a2c_transactions
       WHERE uid = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [uid, limit]
    );

    return res.json({ success: true, data: rows, count: rows.length });

  } catch (e) {
    console.error('[A2C API] recent error:', e);
    return res.status(500).json({ success: false, error: { code: 'server_error', message: 'Server error' } });
  }
};
