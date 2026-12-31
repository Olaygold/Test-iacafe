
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

const A2C_CHARGE_PERCENT_USER = Number(process.env.A2C_CHARGE_PERCENT_USER ?? 10);
const A2C_CHARGE_PERCENT_API  = Number(process.env.A2C_CHARGE_PERCENT_API  ?? 8);
const A2C_FLAT_FEE            = Number(process.env.A2C_FLAT_FEE            ?? 50);
const A2C_FLAT_FEE_THRESHOLD  = Number(process.env.A2C_FLAT_FEE_THRESHOLD  ?? 500);
const A2C_MIN_AMOUNT          = Number(process.env.A2C_MIN_AMOUNT          ?? 100);
const A2C_MAX_AMOUNT          = Number(process.env.A2C_MAX_AMOUNT          ?? 50000);
const A2C_SESSION_HOURS       = Number(process.env.A2C_SESSION_HOURS       ?? 2);

// Network mapping
const NETWORKS = {
  'mtn':     { id: '1', name: 'MTN' },
  'airtel':  { id: '2', name: 'Airtel' },
  'glo':     { id: '3', name: 'Glo' },
  '9mobile': { id: '4', name: '9mobile' }
};

// Also accept numeric IDs
const NETWORK_BY_ID = {
  '1': 'mtn',
  '2': 'airtel',
  '3': 'glo',
  '4': '9mobile'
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
    'mtn-ng': 'mtn', 'airtel-ng': 'airtel',
    'glo-ng': 'glo', 'etisalat': '9mobile', '9mobile-ng': '9mobile'
  };
  return aliases[v] || null;
}

function generateRequestId(uid) {
  const ts = Date.now();
  const rand = crypto.randomBytes(4).toString('hex');
  return `A2C_${uid}_${ts}_${rand}`;
}

function calculateCharges(amount,R,isApi = false) {
 const A2C_CHARGE_PERCENT_USER=R.web_convert,A2C_FLAT_FEE=R.web_flat,A2C_FLAT_FEE_THRESHOLD=R.web_limit;
  const chargePercent = isApi ? A2C_CHARGE_PERCENT_API : A2C_CHARGE_PERCENT_USER;
  const percentCharge = Number((amount * chargePercent / 100).toFixed(2));
  const flatFee = amount < A2C_FLAT_FEE_THRESHOLD ? A2C_FLAT_FEE : 0;
  const totalCharge = Number((percentCharge + flatFee).toFixed(2));
  const payout = Number((amount - totalCharge).toFixed(2));

  return {
    chargePercent,
    percentCharge,
    flatFee,
    totalCharge,
    payout: Math.max(0, payout)
  };
}

function pickStatus(resp) {
  const status = String(resp?.status || '').toLowerCase();
  if (status === 'success') return 'success';
  if (status === 'failed' || status === 'error') return 'failed';

  const msg = String(resp?.message || '').toLowerCase();
  if (msg.includes('gifted') || msg.includes('success')) return 'success';
  if (msg.includes('fail') || msg.includes('error') || msg.includes('insufficient')) return 'failed';

  return 'pending';
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/a2c/config
// Returns A2C pricing config for frontend
// ─────────────────────────────────────────────────────────────────────────────

router.get('/config', (req, res) => {
 const A2C_CHARGE_PERCENT_USER=req.rates.web_convert,A2C_FLAT_FEE=req.rates.web_flat,A2C_FLAT_FEE_THRESHOLD=req.rates.web_limit;
  res.json({
    success: true,
    data: {
      charge_percent: A2C_CHARGE_PERCENT_USER,
      flat_fee: A2C_FLAT_FEE,
      flat_fee_threshold: A2C_FLAT_FEE_THRESHOLD,
      min_amount: A2C_MIN_AMOUNT,
      max_amount: A2C_MAX_AMOUNT,
      networks: Object.keys(NETWORKS).map(k => ({
        id: NETWORKS[k].id,
        name: NETWORKS[k].name,
        key: k
      }))
    }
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
        msg: 'Enter a valid 11-digit phone number'
      });
    }

    // Validate network
    const net = normalizeNetwork(network);
    if (!net) {
      return res.status(400).json({
        success: false,
        msg: 'Select a valid network (MTN, Airtel)'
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
      [uid, ph, netInfo.id]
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
          expires_at: session.expires_at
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
        expires_at: session.expires_at
      });
    }

    // ── Call 2FAST Step 1 ──────────────────────────────────────────────
    console.log(`[A2C] Step 1: Requesting OTP for ${ph} on ${netInfo.name}`);

    let response;
    try {
      response = await amaksub.a2cRequestOTP({
        networkId: netInfo.id,
        phoneNumber: ph
      });
    } catch (err) {
      console.error('[A2C] Step 1 error:', err.message);
      return res.status(502).json({
        success: false,
        msg: err.body?.message || err.message || 'Failed to request OTP. Try again.'
      });
    }

    console.log('[A2C] Step 1 response:', JSON.stringify(response));

    // Handle standard dynamic state
    const isSkipOtp = !!response?.skip_otp;
    const clientId = response?.identifier || 'pending_otp';

    // ── Save session to DB ─────────────────────────────────────────────
    const expiresAt = new Date(Date.now() + A2C_SESSION_HOURS * 60 * 60 * 1000);

    const insertResult = await pool.query(
      `INSERT INTO a2c_sessions
       (uid, phone_number, network_id, network_name, client_id, step, expires_at)
       VALUES ($1, $2, $3, $4, $5, 1, $6)
       RETURNING id`,
      [uid, ph, netInfo.id, net, clientId, expiresAt]
    );

    const sessionId = insertResult.rows[0].id;

    // Fast-track if 2FAST flagged "skip_otp"
    if (isSkipOtp) {
      await pool.query(
        `UPDATE a2c_sessions
         SET otp_verified = TRUE, step = 2, updated_at = NOW()
         WHERE id = $1`,
        [sessionId]
      );
    }

    res.json({
      success: true,
      step: isSkipOtp ? 3 : 2,
      msg: isSkipOtp 
        ? 'This SIM is already active. Proceed to convert airtime.' 
        : (response?.message || 'OTP sent to your phone. Enter it to verify.'),
      session_id: sessionId,
      client_id: clientId,
      phone: ph,
      network: net,
      network_name: netInfo.name,
      otp_verified: isSkipOtp,
      expires_at: expiresAt
    });

  } catch (err) {
    console.error('[A2C] Start error:', err);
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
        msg: 'session_id and otp are required'
      });
    }

    // Get session
    const { rows } = await pool.query(
      `SELECT * FROM a2c_sessions
       WHERE id = $1 AND uid = $2 AND expires_at > NOW()`,
      [session_id, uid]
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        msg: 'Session not found or expired. Please start again.'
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
        otp_verified: true
      });
    }

    // ── Call 2FAST Step 2 ──────────────────────────────────────────────
    console.log(`[A2C] Step 2: Verifying OTP for session ${session_id}`);

    let response;
    try {
      response = await amaksub.a2cVerifyOTP({
        networkId: session.network_id,
        phoneNumber: session.phone_number,
        otp: String(otp)
      });
    } catch (err) {
      console.error('[A2C] Step 2 error:', err.message);
      return res.status(502).json({
        success: false,
        msg: err.body?.message || err.message || 'OTP verification failed. Try again.'
      });
    }

    console.log('[A2C] Step 2 response:', JSON.stringify(response));

    const status = String(response?.status || '').toLowerCase();
    const isVerified = status === 'success' || !!response?.identifier;
    const identifier = response?.identifier || response?.data?.identifier;

    if (!isVerified || !identifier) {
      return res.status(422).json({
        success: false,
        msg: response?.message || 'OTP verification failed. Check the code and try again.'
      });
    }

    // ── Update session (Storing the required 2FAST identifier) ─────────
    await pool.query(
      `UPDATE a2c_sessions
       SET otp_verified = TRUE, client_id = $2, step = 2, updated_at = NOW()
       WHERE id = $1`,
      [session_id, identifier]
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
      otp_verified: true
    });

  } catch (err) {
    console.error('[A2C] Verify OTP error:', err);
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
        msg: 'session_id, amount, and pin are required'
      });
    }

    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt < A2C_MIN_AMOUNT) {
      return res.status(400).json({
        success: false,
        msg: `Minimum amount is ₦${A2C_MIN_AMOUNT}`
      });
    }
    if (amt > A2C_MAX_AMOUNT) {
      return res.status(400).json({
        success: false,
        msg: `Maximum amount is ₦${A2C_MAX_AMOUNT.toLocaleString()}`
      });
    }

    const pinStr = String(pin).trim();
    if (!/^\d{4,6}$/.test(pinStr)) {
      return res.status(400).json({
        success: false,
        msg: 'Enter your SIM share & sell PIN (4-6 digits)'
      });
    }

    // ── Get session ────────────────────────────────────────────────────
    const { rows } = await pool.query(
      `SELECT * FROM a2c_sessions
       WHERE id = $1 AND uid = $2 AND expires_at > NOW()`,
      [session_id, uid]
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        msg: 'Session expired. Please start again.'
      });
    }

    const session = rows[0];

    if (!session.otp_verified || session.client_id === 'pending_otp') {
      return res.status(400).json({
        success: false,
        msg: 'OTP not verified yet. Please verify OTP first.'
      });
    }

    // ── Calculate charges ──────────────────────────────────────────────
    const charges = calculateCharges(amt,req.rates,false); // false = normal user

    if (charges.payout <= 0) {
      return res.status(400).json({
        success: false,
        msg: 'Amount too small after charges. Try a larger amount.'
      });
    }

    const requestId = generateRequestId(uid);

    // ── Check duplicate ────────────────────────────────────────────────
    const dup = await pool.query(
      'SELECT 1 FROM a2c_transactions WHERE request_id = $1',
      [requestId]
    );
    if (dup.rowCount > 0) {
      return res.status(409).json({
        success: false,
        msg: 'Duplicate request. Try again.'
      });
    }

    // ── Call 2FAST Step 3 ──────────────────────────────────────────────
    console.log(`[A2C] Step 3: Transferring ₦${amt} using identifier: ${session.client_id}`);

    let response;
    try {
      response = await amaksub.a2cTransfer({
        networkId: session.network_id,
        phoneNumber: session.phone_number,
        identifier: session.client_id, // Map client_id to the identifier expected by 2FAST
        amount: amt,
        pin: pinStr,
        reference: requestId
      });
    } catch (err) {
      console.error('[A2C] Step 3 error:', err.message);

      // Save failed transaction
      await pool.query(
        `INSERT INTO a2c_transactions
         (request_id, uid, phone_number, network_id, network_name,
          amount, charge_percent, flat_fee, total_charge, payout_amount,
          status, provider, provider_response, message)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'failed','2FAST',$11,$12)`,
        [
          requestId, uid, session.phone_number, session.network_id, session.network_name,
          amt, charges.chargePercent, charges.flatFee, charges.totalCharge, charges.payout,
          JSON.stringify(err.body || { error: err.message }),
          err.body?.message || err.message || 'Transfer failed'
        ]
      );

      return res.status(502).json({
        success: false,
        msg: err.body?.message || err.message || 'Transfer failed. Check your PIN and try again.',
        request_id: requestId
      });
    }

    console.log('[A2C] Step 3 response:', JSON.stringify(response));

    const outcome = pickStatus(response);

    if (outcome === 'success') {
      // ── Credit user wallet ───────────────────────────────────────────
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Lock user row
        const userRes = await client.query(
          'SELECT balance FROM users WHERE uid = $1 FOR UPDATE',
          [uid]
        );

        if (!userRes.rows.length) {
          await client.query('ROLLBACK');
          return res.status(404).json({ success: false, msg: 'User not found' });
        }

        const balanceBefore = Number(userRes.rows[0].balance || 0);
        const balanceAfter = Number((balanceBefore + charges.payout).toFixed(2));

        // Update balance
        await client.query(
          'UPDATE users SET balance = $1 WHERE uid = $2',
          [balanceAfter, uid]
        );

        // Save A2C transaction
        await client.query(
          `INSERT INTO a2c_transactions
           (request_id, uid, phone_number, network_id, network_name,
            amount, charge_percent, flat_fee, total_charge, payout_amount,
            balance_before, balance_after,
            status, provider, provider_response, message, completed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'success','2FAST',$13,$14,NOW())`,
          [
            requestId, uid, session.phone_number, session.network_id, session.network_name,
            amt, charges.chargePercent, charges.flatFee, charges.totalCharge, charges.payout,
            balanceBefore, balanceAfter,
            JSON.stringify(response),
            response?.message || 'Transfer successful'
          ]
        );

        // Log in main transactions ledger
        await client.query(
          `INSERT INTO transactions
           (request_id, uid, type, status, amount, fee, balance_before, balance_after,
            product, phone, transaction_ref, message, created_at)
           VALUES ($1,$2,'airtime_cash','success',$3,$4,$5,$6,$7,$8,$9,$10,NOW())`,
          [
            requestId, uid,
            charges.payout,
            charges.totalCharge,
            balanceBefore, balanceAfter,
            `Airtime→Cash ${(NETWORKS[session.network_name]?.name || session.network_name)} ₦${amt.toLocaleString()}`,
            session.phone_number,
            requestId,
            `Converted ₦${amt} airtime to ₦${charges.payout} cash (${charges.chargePercent}% + ₦${charges.flatFee} fee)`
          ]
        );

        // Update session step
        await client.query(
          `UPDATE a2c_sessions SET step = 3, updated_at = NOW() WHERE id = $1`,
          [session_id]
        );

        await client.query('COMMIT');

        // Update active session memory
        req.session.user.balance = balanceAfter;

        return res.json({
          success: true,
          msg: `₦${charges.payout.toLocaleString()} credited to your wallet!`,
          data: {
            request_id: requestId,
            phone: session.phone_number,
            network: NETWORKS[session.network_name]?.name || session.network_name,
            amount: amt,
            charge_percent: charges.chargePercent,
            flat_fee: charges.flatFee,
            total_charge: charges.totalCharge,
            payout: charges.payout,
            balance_before: balanceBefore,
            balance_after: balanceAfter,
            status: 'success'
          }
        });

      } catch (dbErr) {
        await client.query('ROLLBACK');
        throw dbErr;
      } finally {
        client.release();
      }

    } else {
      // ── Failed ───────────────────────────────────────────────────────
      await pool.query(
        `INSERT INTO a2c_transactions
         (request_id, uid, phone_number, network_id, network_name,
          amount, charge_percent, flat_fee, total_charge, payout_amount,
          status, provider, provider_response, message)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'failed','2FAST',$11,$12)`,
        [
          requestId, uid, session.phone_number, session.network_id, session.network_name,
          amt, charges.chargePercent, charges.flatFee, charges.totalCharge, charges.payout,
          JSON.stringify(response),
          response?.message || 'Transfer failed'
        ]
      );

      return res.status(422).json({
        success: false,
        msg: response?.message || 'Transfer failed. Check your PIN and balance.',
        request_id: requestId
      });
    }

  } catch (err) {
    console.error('[A2C] Transfer error:', err);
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

    const { rows } = await pool.query(
      `SELECT id, request_id, phone_number, network_name, amount,
              charge_percent, flat_fee, total_charge, payout_amount,
              status, message, created_at, completed_at
       FROM a2c_transactions
       WHERE uid = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [uid, limit]
    );

    res.json({ success: true, data: rows });
  } catch (err) {
    console.error('[A2C] Recent error:', err);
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
      [uid, ph, netInfo.id]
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
        expires_at: s.expires_at
      });
    }

    res.json({ success: true, has_session: false });
  } catch (err) {
    console.error('[A2C] Check session error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
