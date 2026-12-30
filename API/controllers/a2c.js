'use strict';
// /API/controllers/a2c.js
// Airtime to Cash — API Users (token-based)
// Provider: 2FAST — 3-step state machine

const { badRequest } = require('../utils/errors');

const amaksub = require('../utils/provider_amaksub');
const crypto = require('crypto');

// ── DB ────────────────────────────────────────────────────────────────────
let pool;
try {
  pool = require('../../db').pool;
} catch (_) {
  pool = require('../db').pool;
}

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG — all from .env
// ─────────────────────────────────────────────────────────────────────────────
const A2C_MIN_AMOUNT = Number(process.env.A2C_MIN_AMOUNT ?? 100);
const A2C_MAX_AMOUNT = Number(process.env.A2C_MAX_AMOUNT ?? 50000);
const A2C_SESSION_HOURS = Number(process.env.A2C_SESSION_HOURS ?? 2);

// ── Network mapping ───────────────────────────────────────────────────────
const NETWORKS = {
  mtn: { id: '1', name: 'MTN' },
  airtel: { id: '2', name: 'Airtel' },
  glo: { id: '3', name: 'Glo' },
  '9mobile': { id: '4', name: '9mobile' },
};

const NETWORK_BY_ID = {
  1: 'mtn',
  2: 'airtel',
  3: 'glo',
  4: '9mobile',
};

// ─────────────────────────────────────────────────────────────────────────────
// CLEAN RESPONSE MESSAGES
// ─────────────────────────────────────────────────────────────────────────────
const A2C_MESSAGES = {
  otp_sent: 'OTP sent to your number. Enter it to continue.',
  otp_send_failed: 'Could not send OTP. Please check your number and try again.',
  session_active_step2: 'You have an active session. Continue with OTP verification.',
  session_active_step3: 'OTP already verified. Proceed to transfer.',
  otp_verified: 'OTP verified successfully. Proceed to transfer.',
  otp_already_verified: 'OTP already verified. Proceed to transfer.',
  otp_invalid: 'Invalid OTP. Please check and try again.',
  otp_verify_failed: 'OTP verification failed. Please try again.',
  transfer_success: (payout) => `₦${payout.toLocaleString()} has been added to your wallet.`,
  transfer_failed_pin: 'Transfer failed. Please check your SIM PIN and try again.',
  transfer_failed_airtime: 'Transfer failed. Ensure you have sufficient airtime to transfer.',
  transfer_failed_generic: 'Transfer could not be completed. Please check your details and try again.',
  transfer_error_generic: 'An error occurred during transfer. Please try again.',
  session_expired: 'Your session has expired. Please start again from step 1.',
  session_not_found: 'Session not found. Please start again from step 1.',
  otp_not_verified: 'Please complete OTP verification (step 2) before transferring.',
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
  if (NETWORKS[v]) return v;
  if (NETWORK_BY_ID[v]) return NETWORK_BY_ID[v];
  const aliases = {
    'mtn-ng': 'mtn',
    'airtel-ng': 'airtel',
    'glo-ng': 'glo',
    etisalat: '9mobile',
    '9mobile-ng': '9mobile',
  };
  return aliases[v] || null;
}

function calculatePayout(
  amount,
  { charge: A2C_CHARGE_PERCENT, flat: A2C_FLAT_FEE, threshold: A2C_FLAT_FEE_THRESHOLD },
) {
  const chargePercent = A2C_CHARGE_PERCENT;
  const percentCharge = Number(((amount * chargePercent) / 100).toFixed(2));
  const flatFee = A2C_FLAT_FEE > 0 && amount < A2C_FLAT_FEE_THRESHOLD ? A2C_FLAT_FEE : 0;
  const totalCharge = Number((percentCharge + flatFee).toFixed(2));
  const payout = Math.max(0, Number((amount - totalCharge).toFixed(2)));
  return { chargePercent, percentCharge, flatFee, totalCharge, payout };
}

function getInput(req) {
  if (req.input && Object.keys(req.input).length > 0) return req.input;
  return { ...req.query, ...req.params, ...req.body };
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
    [uid, phone, networkId],
  );
  return rows[0] || null;
}

async function saveSession(uid, phone, networkId, networkName, clientId) {
  const expiresAt = new Date(Date.now() + A2C_SESSION_HOURS * 60 * 60 * 1000);
  const { rows } = await pool.query(
    `INSERT INTO a2c_sessions
     (uid, phone_number, network_id, network_name, client_id, step, expires_at)
     VALUES ($1, $2, $3, $4, $5, 1, $6)
     RETURNING id, expires_at`,
    [uid, phone, networkId, networkName, clientId || 'pending_otp', expiresAt],
  );
  return rows[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// CREDIT WALLET
// ─────────────────────────────────────────────────────────────────────────────
// ═════════════════════════════════════════════════════════════════════════════
// CONTROLLERS
// ═════════════════════════════════════════════════════════════════════════════

// ─────────────────────────────────────────────────────────────────────────────
// GET /config
// ─────────────────────────────────────────────────────────────────────────────
exports.config = async (req, res) => {
  try {
    const {
      charge: A2C_CHARGE_PERCENT,
      flat: A2C_FLAT_FEE,
      threshold: A2C_FLAT_FEE_THRESHOLD,
    } = await require('../../lib/rates').conversion(pool, 'api');
    res.set('Cache-Control', 'no-store').json({
      success: true,
      data: {
        charge_percent: A2C_CHARGE_PERCENT,
        flat_fee: A2C_FLAT_FEE,
        flat_fee_threshold: A2C_FLAT_FEE_THRESHOLD,
        min_amount: A2C_MIN_AMOUNT,
        max_amount: A2C_MAX_AMOUNT,
        session_hours: A2C_SESSION_HOURS,
        note:
          A2C_FLAT_FEE > 0
            ? `${A2C_CHARGE_PERCENT}% charge + ₦${A2C_FLAT_FEE} flat fee below ₦${A2C_FLAT_FEE_THRESHOLD}.`
            : `${A2C_CHARGE_PERCENT}% charge only. No flat fee.`,
        networks: Object.keys(NETWORKS).map((k) => ({
          key: k,
          id: NETWORKS[k].id,
          name: NETWORKS[k].name,
        })),
      },
    });
  } catch (e) {
    console.error('[A2C API] config error:');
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

    const input = getInput(req);
    const rawPhone = input.phone || input.mobile || input.phoneNumber || input.phone_number;
    const rawNetwork = input.network || input.service_id || input.network_id;

    const ph = normalizePhone(rawPhone);
    if (!ph) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_phone', message: 'Enter a valid 11-digit phone number' },
        received: rawPhone,
        hint: 'Format: 08012345678 or 2348012345678',
      });
    }

    const net = normalizeNetwork(rawNetwork);
    if (!net) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_network', message: 'Invalid network' },
        received: rawNetwork,
        valid_values: ['mtn', 'airtel', 'glo', '9mobile', '1', '2', '3', '4'],
        hint: '1=MTN, 2=Airtel',
      });
    }

    const netInfo = NETWORKS[net];

    // Check cached session
    const cached = await getCachedSession(uid, ph, netInfo.id);
    if (cached) {
      return res.json({
        success: true,
        step: cached.otp_verified ? 3 : 2,
        message: cached.otp_verified ? A2C_MESSAGES.session_active_step3 : A2C_MESSAGES.session_active_step2,
        data: {
          session_id: cached.id,
          client_id: cached.client_id,
          phone: ph,
          network: net,
          network_name: netInfo.name,
          network_id: netInfo.id,
          otp_verified: cached.otp_verified,
          expires_at: cached.expires_at,
          cached: true,
        },
      });
    }

    if (!require('../../lib/twofast').key()) {
      return res.status(503).json({
        success: false,
        error: { code: 'provider_unavailable', message: 'A2C service not configured' },
      });
    }

    let response;
    try {
      response = await amaksub.a2cRequestOTP({
        networkId: netInfo.id,
        phoneNumber: ph,
      });
    } catch (err) {
      console.error('[A2C API] Step 1 error:', err.name);
      return res.status(502).json({
        success: false,
        error: { code: 'otp_request_failed', message: A2C_MESSAGES.otp_send_failed },
      });
    }

    // Handle 2FAST dynamic outputs: skip_otp or standard pending session
    const proof = require('../../lib/conversion').authorization(response);
    if (!proof)
      return res
        .status(502)
        .json({
          success: false,
          msg: 'OTP request not confirmed.',
          error: { code: 'otp_unconfirmed', message: 'OTP request not confirmed.' },
        });
    const { skip: isSkipOtp, id: clientId } = proof;

    const saved = await saveSession(uid, ph, netInfo.id, net, clientId);

    if (isSkipOtp) {
      await pool.query(
        `UPDATE a2c_sessions SET otp_verified = TRUE, step = 2, updated_at = NOW() WHERE id = $1`,
        [saved.id],
      );
    }

    return res.json({
      success: true,
      step: isSkipOtp ? 3 : 2,
      message: isSkipOtp ? A2C_MESSAGES.session_active_step3 : A2C_MESSAGES.otp_sent,
      data: {
        session_id: saved.id,
        client_id: clientId,
        phone: ph,
        network: net,
        network_name: netInfo.name,
        network_id: netInfo.id,
        otp_verified: isSkipOtp,
        expires_at: saved.expires_at,
        cached: false,
      },
    });
  } catch (e) {
    console.error('[A2C API] requestOTP error:');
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

    const input = getInput(req);
    const { session_id, otp } = input;

    if (!session_id || !otp) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_fields', message: 'session_id and otp are required' },
      });
    }

    const { rows } = await pool.query(
      `SELECT * FROM a2c_sessions WHERE id = $1 AND uid = $2 AND expires_at > NOW()`,
      [session_id, uid],
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        error: { code: 'session_expired', message: A2C_MESSAGES.session_expired },
      });
    }

    const session = rows[0];

    if (session.otp_verified && session.client_id !== 'pending_otp') {
      return res.json({
        success: true,
        step: 3,
        message: A2C_MESSAGES.otp_already_verified,
        data: {
          session_id: session.id,
          client_id: session.client_id,
          phone: session.phone_number,
          network: session.network_name,
          network_id: session.network_id,
          network_name: NETWORKS[session.network_name]?.name || session.network_name,
          otp_verified: true,
          expires_at: session.expires_at,
        },
      });
    }

    let response;
    try {
      response = await amaksub.a2cVerifyOTP({
        networkId: session.network_id,
        phoneNumber: session.phone_number,
        otp: String(otp),
      });
    } catch (err) {
      console.error('[A2C API] Step 2 error:', err.name);
      return res.status(502).json({
        success: false,
        error: { code: 'otp_verify_failed', message: A2C_MESSAGES.otp_verify_failed },
      });
    }

    const identifier = require('../../lib/conversion').authorization(response, true)?.id;
    if (!identifier) {
      return res.status(422).json({
        success: false,
        error: { code: 'otp_invalid', message: A2C_MESSAGES.otp_invalid },
      });
    }

    // Save verified state AND update the identifier returned from 2FAST
    await pool.query(
      `UPDATE a2c_sessions
       SET otp_verified = TRUE, client_id = $2, step = 2, updated_at = NOW()
       WHERE id = $1`,
      [session_id, identifier],
    );

    return res.json({
      success: true,
      step: 3,
      message: A2C_MESSAGES.otp_verified,
      data: {
        session_id: session.id,
        client_id: identifier,
        phone: session.phone_number,
        network: session.network_name,
        network_id: session.network_id,
        network_name: NETWORKS[session.network_name]?.name || session.network_name,
        otp_verified: true,
        expires_at: session.expires_at,
      },
    });
  } catch (e) {
    console.error('[A2C API] verifyOTP error:');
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

    const input = getInput(req);
    const amtValue = input.amount || input.amt;
    const pinValue = input.pin || input.sim_pin;
    const reqId = input.request_id || input.requestId || input.ref;
    const session_id = input.session_id;

    const missing = [];
    if (!session_id) missing.push('session_id');
    if (!amtValue) missing.push('amount');
    if (!pinValue) missing.push('pin');

    if (missing.length) {
      return res.status(400).json({
        success: false,
        error: { code: 'missing_fields', message: `Required: ${missing.join(', ')}` },
      });
    }

    const parsedAmt = Number(amtValue);
    if (!Number.isFinite(parsedAmt) || parsedAmt < A2C_MIN_AMOUNT) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_amount', message: `Minimum amount is ₦${A2C_MIN_AMOUNT}` },
      });
    }
    if (parsedAmt > A2C_MAX_AMOUNT) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_amount', message: `Maximum amount is ₦${A2C_MAX_AMOUNT.toLocaleString()}` },
      });
    }

    const pinStr = String(pinValue).trim();
    if (!/^\d{4,6}$/.test(pinStr)) {
      return res.status(400).json({
        success: false,
        error: { code: 'invalid_pin', message: 'SIM PIN must be 4-6 digits' },
      });
    }

    const { rows } = await pool.query(
      `SELECT * FROM a2c_sessions WHERE id = $1 AND uid = $2 AND expires_at > NOW()`,
      [session_id, uid],
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        error: { code: 'session_expired', message: A2C_MESSAGES.session_expired },
      });
    }

    const session = rows[0];

    if (!session.otp_verified || session.client_id === 'pending_otp') {
      return res.status(400).json({
        success: false,
        error: { code: 'otp_not_verified', message: A2C_MESSAGES.otp_not_verified },
      });
    }

    const { chargePercent, flatFee, totalCharge, payout } = calculatePayout(
      parsedAmt,
      await require('../../lib/rates').conversion(pool, 'api'),
    );
    if (payout <= 0)
      return res.status(422).json({
        success: false,
        error: { code: 'invalid_payout', message: 'Amount does not cover charges' },
      });

    if (payout <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'amount_too_small', message: 'Amount too small after charges' },
      });
    }

    const result = await require('../../lib/conversion').convert(pool, {
      uid,
      session,
      amount: parsedAmt,
      pin: pinStr,
      charges: { chargePercent, flatFee, totalCharge, payout },
      channel: 'api',
      request: reqId,
    });
    const { code, ...body } = result;
    return res.status(code).json({
      success: code === 200,
      message: body.msg,
      ...body,
      ...(code >= 400 ? { error: { code: 'conversion_unavailable', message: body.msg } } : {}),
    });
  } catch (e) {
    console.error('[A2C API] transfer error:');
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

    const input = getInput(req);
    const rawPhone = input.phone || input.mobile || input.phoneNumber || input.phone_number;
    const rawNetwork = input.network || input.service_id || input.network_id;

    const ph = normalizePhone(rawPhone);
    const net = normalizeNetwork(rawNetwork);

    if (!ph || !net) {
      return res.json({ success: true, has_session: false, message: 'No active session' });
    }

    const cached = await getCachedSession(uid, ph, NETWORKS[net].id);

    if (cached) {
      return res.json({
        success: true,
        has_session: true,
        data: {
          session_id: cached.id,
          client_id: cached.client_id,
          phone: ph,
          network: net,
          network_name: NETWORKS[net].name,
          otp_verified: cached.otp_verified,
          current_step: cached.otp_verified ? 3 : 2,
          expires_at: cached.expires_at,
        },
      });
    }

    return res.json({ success: true, has_session: false, message: 'No active session. Start with step 1.' });
  } catch (e) {
    console.error('[A2C API] checkSession error:');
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

    const rows = await require('../../lib/conversion').recent(pool, uid, limit);
    return res.json({ success: true, data: rows, count: rows.length });
  } catch (e) {
    console.error('[A2C API] recent error:');
    return res.status(500).json({ success: false, error: { code: 'server_error', message: 'Server error' } });
  }
};
