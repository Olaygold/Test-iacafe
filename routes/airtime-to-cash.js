// /routes/airtime-to-cash.js
// Airtime to Cash — Normal Users (session-based)
// Uses 2FAST 3-step state machine with dynamic identifier caching

const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const crypto = require('crypto');
const amaksub = require('../API/utils/provider_amaksub'); // Links to updated 2FAST provider client

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG (all from .env for easy change)
// ─────────────────────────────────────────────────────────────────────────────

const A2C_MIN_AMOUNT = Number(process.env.A2C_MIN_AMOUNT ?? 100);
const A2C_MAX_AMOUNT = Number(process.env.A2C_MAX_AMOUNT ?? 50000);
const A2C_SESSION_HOURS = Number(process.env.A2C_SESSION_HOURS ?? 2);

// Network mapping
const NETWORKS = {
  mtn: { id: '1', name: 'MTN' },
  airtel: { id: '2', name: 'Airtel' },
  glo: { id: '3', name: 'Glo' },
  '9mobile': { id: '4', name: '9mobile' },
};

// Also accept numeric IDs
const NETWORK_BY_ID = {
  1: 'mtn',
  2: 'airtel',
  3: 'glo',
  4: '9mobile',
};

// ─────────────────────────────────────────────────────────────────────────────
// AUTH
// ─────────────────────────────────────────────────────────────────────────────

function auth(req, res, next) {
  if (!req.session?.user) {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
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

  // Check by name
  if (NETWORKS[v]) return v;

  // Check by ID
  if (NETWORK_BY_ID[v]) return NETWORK_BY_ID[v];

  // Aliases
  const aliases = {
    'mtn-ng': 'mtn',
    'airtel-ng': 'airtel',
    'glo-ng': 'glo',
    etisalat: '9mobile',
    '9mobile-ng': '9mobile',
  };
  return aliases[v] || null;
}

function calculateCharges(
  amount,
  { charge: chargePercent, flat: A2C_FLAT_FEE, threshold: A2C_FLAT_FEE_THRESHOLD },
) {
  const percentCharge = Number(((amount * chargePercent) / 100).toFixed(2));
  const flatFee = amount < A2C_FLAT_FEE_THRESHOLD ? A2C_FLAT_FEE : 0;
  const totalCharge = Number((percentCharge + flatFee).toFixed(2));
  const payout = Number((amount - totalCharge).toFixed(2));

  return {
    chargePercent,
    percentCharge,
    flatFee,
    totalCharge,
    payout: Math.max(0, payout),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/a2c/config
// Returns A2C pricing config for frontend
// ─────────────────────────────────────────────────────────────────────────────

router.get('/config', async (req, res) => {
  const rate = await require('../lib/rates')
    .conversion(pool, 'web')
    .catch(() => null);
  if (!rate) return require('../lib/unavailable')(req, res);
  const { charge: A2C_CHARGE_PERCENT_USER, flat: A2C_FLAT_FEE, threshold: A2C_FLAT_FEE_THRESHOLD } = rate;
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    data: {
      charge_percent: A2C_CHARGE_PERCENT_USER,
      flat_fee: A2C_FLAT_FEE,
      flat_fee_threshold: A2C_FLAT_FEE_THRESHOLD,
      min_amount: A2C_MIN_AMOUNT,
      max_amount: A2C_MAX_AMOUNT,
      networks: Object.keys(NETWORKS).map((k) => ({
        id: NETWORKS[k].id,
        name: NETWORKS[k].name,
        key: k,
      })),
    },
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/a2c/start
// Step 1: Request OTP (or return cached session)
// Body: { phone, network }
// ─────────────────────────────────────────────────────────────────────────────

router.post('/start', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { phone, network } = req.body || {};

    // Validate phone
    const ph = normalizePhone(phone);
    if (!ph) {
      return res.status(400).json({
        success: false,
        msg: 'Enter a valid 11-digit phone number',
      });
    }

    // Validate network
    const net = normalizeNetwork(network);
    if (!net) {
      return res.status(400).json({
        success: false,
        msg: 'Select a valid network (MTN, Airtel)',
      });
    }

    const netInfo = NETWORKS[net];

    // ── Check for cached session (within 2 hours) ──────────────────────
    const cached = await pool.query(
      `SELECT id, client_id, otp_verified, step, expires_at
       FROM a2c_sessions
       WHERE uid = $1
         AND phone_number = $2
         AND network_id = $3
         AND expires_at > NOW()
         AND client_id IS NOT NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [uid, ph, netInfo.id],
    );

    if (cached.rows.length > 0) {
      const session = cached.rows[0];

      if (session.otp_verified) {
        return res.json({
          success: true,
          step: 3,
          msg: 'Session active. You can proceed to transfer directly.',
          session_id: session.id,
          client_id: session.client_id,
          phone: ph,
          network: net,
          network_name: netInfo.name,
          otp_verified: true,
          expires_at: session.expires_at,
        });
      }

      return res.json({
        success: true,
        step: 2,
        msg: 'OTP already requested. Enter the OTP sent to your phone.',
        session_id: session.id,
        client_id: session.client_id,
        phone: ph,
        network: net,
        network_name: netInfo.name,
        otp_verified: false,
        expires_at: session.expires_at,
      });
    }

    // ── Call 2FAST Step 1 ──────────────────────────────────────────────

    let response;
    try {
      response = await amaksub.a2cRequestOTP({
        networkId: netInfo.id,
        phoneNumber: ph,
      });
    } catch (err) {
      console.error('[A2C] Step 1 error:', err.name);
      return res.status(502).json({
        success: false,
        msg: 'Failed to request OTP. Try again.',
      });
    }

    // Handle standard dynamic state
    const proof = require('../lib/conversion').authorization(response);
    if (!proof)
      return res
        .status(502)
        .json({
          success: false,
          msg: 'OTP request not confirmed.',
          error: { code: 'otp_unconfirmed', message: 'OTP request not confirmed.' },
        });
    const { skip: isSkipOtp, id: clientId } = proof;

    // ── Save session to DB ─────────────────────────────────────────────
    const expiresAt = new Date(Date.now() + A2C_SESSION_HOURS * 60 * 60 * 1000);

    const insertResult = await pool.query(
      `INSERT INTO a2c_sessions
       (uid, phone_number, network_id, network_name, client_id, step, expires_at)
       VALUES ($1, $2, $3, $4, $5, 1, $6)
       RETURNING id`,
      [uid, ph, netInfo.id, net, clientId, expiresAt],
    );

    const sessionId = insertResult.rows[0].id;

    // Fast-track if 2FAST flagged "skip_otp"
    if (isSkipOtp) {
      await pool.query(
        `UPDATE a2c_sessions
         SET otp_verified = TRUE, step = 2, updated_at = NOW()
         WHERE id = $1`,
        [sessionId],
      );
    }

    res.json({
      success: true,
      step: isSkipOtp ? 3 : 2,
      msg: isSkipOtp
        ? 'This SIM is already active. Proceed to convert airtime.'
        : response?.message || 'OTP sent to your phone. Enter it to verify.',
      session_id: sessionId,
      client_id: clientId,
      phone: ph,
      network: net,
      network_name: netInfo.name,
      otp_verified: isSkipOtp,
      expires_at: expiresAt,
    });
  } catch (err) {
    console.error('[A2C] Start error:');
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/a2c/verify-otp
// Step 2: Verify OTP
// Body: { session_id, otp }
// ─────────────────────────────────────────────────────────────────────────────

router.post('/verify-otp', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { session_id, otp } = req.body || {};

    if (!session_id || !otp) {
      return res.status(400).json({
        success: false,
        msg: 'session_id and otp are required',
      });
    }

    // Get session
    const { rows } = await pool.query(
      `SELECT * FROM a2c_sessions
       WHERE id = $1 AND uid = $2 AND expires_at > NOW()`,
      [session_id, uid],
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        msg: 'Session not found or expired. Please start again.',
      });
    }

    const session = rows[0];

    // Already verified with actual identifier?
    if (session.otp_verified && session.client_id !== 'pending_otp') {
      return res.json({
        success: true,
        step: 3,
        msg: 'OTP already verified. Proceed to transfer.',
        session_id: session.id,
        client_id: session.client_id,
        phone: session.phone_number,
        network: session.network_name,
        otp_verified: true,
      });
    }

    // ── Call 2FAST Step 2 ──────────────────────────────────────────────

    let response;
    try {
      response = await amaksub.a2cVerifyOTP({
        networkId: session.network_id,
        phoneNumber: session.phone_number,
        otp: String(otp),
      });
    } catch (err) {
      console.error('[A2C] Step 2 error:', err.name);
      return res.status(502).json({
        success: false,
        msg: 'OTP verification failed. Try again.',
      });
    }

    const identifier = require('../lib/conversion').authorization(response, true)?.id;
    if (!identifier) {
      return res.status(422).json({
        success: false,
        msg: 'OTP verification failed. Check the code and try again.',
      });
    }

    // ── Update session (Storing the required 2FAST identifier) ─────────
    await pool.query(
      `UPDATE a2c_sessions
       SET otp_verified = TRUE, client_id = $2, step = 2, updated_at = NOW()
       WHERE id = $1`,
      [session_id, identifier],
    );

    res.json({
      success: true,
      step: 3,
      msg: 'OTP verified! You can now transfer airtime.',
      session_id: session.id,
      client_id: identifier,
      phone: session.phone_number,
      network: session.network_name,
      network_name: NETWORKS[session.network_name]?.name || session.network_name,
      otp_verified: true,
    });
  } catch (err) {
    console.error('[A2C] Verify OTP error:');
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/a2c/transfer
// Step 3: Transfer airtime → credit wallet
// Body: { session_id, amount, pin }
// ─────────────────────────────────────────────────────────────────────────────

router.post('/transfer', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { session_id, amount, pin } = req.body || {};

    // Validate inputs
    if (!session_id || !amount || !pin) {
      return res.status(400).json({
        success: false,
        msg: 'session_id, amount, and pin are required',
      });
    }

    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt < A2C_MIN_AMOUNT) {
      return res.status(400).json({
        success: false,
        msg: `Minimum amount is ₦${A2C_MIN_AMOUNT}`,
      });
    }
    if (amt > A2C_MAX_AMOUNT) {
      return res.status(400).json({
        success: false,
        msg: `Maximum amount is ₦${A2C_MAX_AMOUNT.toLocaleString()}`,
      });
    }

    const pinStr = String(pin).trim();
    if (!/^\d{4,6}$/.test(pinStr)) {
      return res.status(400).json({
        success: false,
        msg: 'Enter your SIM share & sell PIN (4-6 digits)',
      });
    }

    // ── Get session ────────────────────────────────────────────────────
    const { rows } = await pool.query(
      `SELECT * FROM a2c_sessions
       WHERE id = $1 AND uid = $2 AND expires_at > NOW()`,
      [session_id, uid],
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        msg: 'Session expired. Please start again.',
      });
    }

    const session = rows[0];

    if (!session.otp_verified || session.client_id === 'pending_otp') {
      return res.status(400).json({
        success: false,
        msg: 'OTP not verified yet. Please verify OTP first.',
      });
    }

    // ── Calculate charges ──────────────────────────────────────────────
    const charges = calculateCharges(amt, await require('../lib/rates').conversion(pool, 'web'));
    if (charges.payout <= 0 || (req.body.quoted_payout != null && req.body.quoted_payout !== charges.payout))
      return res.status(409).json({ success: false, msg: 'Check the current charges and confirm again.' });

    if (charges.payout <= 0) {
      return res.status(400).json({
        success: false,
        msg: 'Amount too small after charges. Try a larger amount.',
      });
    }

    const result = await require('../lib/conversion').convert(pool, {
      uid,
      session,
      amount: amt,
      pin: pinStr,
      charges,
      channel: 'web',
    });
    const { code, ...body } = result;
    if (code === 200) req.session.user.balance = body.data.balance_after;
    return res.status(code).json({ success: code === 200, ...body });
  } catch (err) {
    console.error('[A2C] Transfer error:');
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/a2c/recent?limit=5
// Recent A2C transactions for logged-in user
// ─────────────────────────────────────────────────────────────────────────────

router.get('/recent', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const limit = Math.min(parseInt(req.query.limit || '5', 10), 20);

    const rows = await require('../lib/conversion').recent(pool, uid, limit);
    return res.json({ success: true, data: rows });
  } catch (err) {
    console.error('[A2C] Recent error:');
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/a2c/check-session
// Check if user has active session for a phone+network
// Body: { phone, network }
// ─────────────────────────────────────────────────────────────────────────────

router.post('/check-session', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { phone, network } = req.body || {};

    const ph = normalizePhone(phone);
    const net = normalizeNetwork(network);

    if (!ph || !net) {
      return res.json({ success: true, has_session: false });
    }

    const netInfo = NETWORKS[net];

    const { rows } = await pool.query(
      `SELECT id, client_id, otp_verified, step, expires_at
       FROM a2c_sessions
       WHERE uid = $1
         AND phone_number = $2
         AND network_id = $3
         AND expires_at > NOW()
         AND client_id IS NOT NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [uid, ph, netInfo.id],
    );

    if (rows.length > 0) {
      const s = rows[0];
      return res.json({
        success: true,
        has_session: true,
        session_id: s.id,
        client_id: s.client_id,
        otp_verified: s.otp_verified,
        current_step: s.otp_verified ? 3 : 2,
        expires_at: s.expires_at,
      });
    }

    res.json({ success: true, has_session: false });
  } catch (err) {
    console.error('[A2C] Check session error:');
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
