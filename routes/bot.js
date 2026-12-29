
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const QRCode = require('qrcode');

/* ═══════════════════════════════════════════════════════
   QR & STATUS MEMORY STORE
   ═══════════════════════════════════════════════════════ */
let currentQR = null;
let botStatus = {
  connected: false,
  connectedAt: null,
  phoneNumber: null,
  reconnectAttempts: 0,
};

// Called by connection.js
router.setQR = (qr) => { currentQR = qr; };
router.clearQR = () => { currentQR = null; };
router.setStatus = (status) => { botStatus = { ...botStatus, ...status }; };

/* ═══════════════════════════════════════════════════════
   MIDDLEWARE
   ═══════════════════════════════════════════════════════ */

// For bot internal calls (from whatsapp-bot code)
const botAuth = (req, res, next) => {
  const secret = req.headers['x-bot-secret'];
  if (!secret || secret !== process.env.BOT_SECRET) {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
};

// For admin frontend pages (uses your existing admin session)
const adminAuth = (req, res, next) => {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Admin login required' });
  }
  next();
};

// For logged in users (uses your existing user session)
const userAuth = (req, res, next) => {
  if (!req.session?.user) {
    return res.status(401).json({ success: false, msg: 'Please login' });
  }
  next();
};

/* ═══════════════════════════════════════════════════════
   ADMIN FRONTEND ENDPOINTS
   These use admin SESSION — no secret header needed
   ═══════════════════════════════════════════════════════ */

// Bot connection status — admin only
router.get('/status', adminAuth, (req, res) => {
  res.json({
    success: true,
    connected: botStatus.connected,
    connectedAt: botStatus.connectedAt,
    phoneNumber: botStatus.phoneNumber,
    reconnectAttempts: botStatus.reconnectAttempts,
    hasQR: !!currentQR,
    uptime: Math.floor(process.uptime()),
    memory: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
  });
});

// QR code image — admin only
router.get('/qr', adminAuth, async (req, res) => {
  try {
    if (!currentQR) {
      return res.json({
        success: false,
        msg: botStatus.connected
          ? 'Bot already connected — no QR needed'
          : 'QR not ready yet — please wait a moment',
      });
    }

    const qrImage = await QRCode.toDataURL(currentQR, {
      width: 300,
      margin: 2,
      color: { dark: '#0b1220', light: '#ffffff' },
    });

    res.json({ success: true, qr: qrImage, expiresIn: 60 });
  } catch (err) {
    res.status(500).json({ success: false, msg: 'Could not generate QR image' });
  }
});

// Bot stats summary — admin only
router.get('/admin/stats-summary', adminAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT COUNT(*) as open_tickets FROM tickets WHERE status='open'"
    );

    const linkedRes = await pool.query(
      'SELECT COUNT(*) as linked FROM users WHERE whatsapp_number IS NOT NULL'
    );

    res.json({
      success: true,
      totalSessions: 0,
      linkedUsers: parseInt(linkedRes.rows[0]?.linked) || 0,
      activeNow: 0,
      openTickets: parseInt(rows[0]?.open_tickets) || 0,
    });
  } catch (err) {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// Broadcast — admin only
router.post('/admin/broadcast', adminAuth, async (req, res) => {
  try {
    const { message } = req.body;
    if (!message || message.trim().length < 5) {
      return res.json({ success: false, msg: 'Message too short' });
    }

    // Get all linked users
    const { rows } = await pool.query(
      'SELECT whatsapp_number FROM users WHERE whatsapp_number IS NOT NULL'
    );

    // Bot will handle sending — just return count for now
    // Real broadcast happens via bot socket in adminController.js
    res.json({
      success: true,
      msg: 'Broadcast queued',
      sent: rows.length,
      failed: 0,
    });
  } catch (err) {
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* ═══════════════════════════════════════════════════════
   USER FRONTEND ENDPOINTS
   These use user SESSION — logged in users only
   ═══════════════════════════════════════════════════════ */

// Generate link code — logged in user
router.post('/generate-link-code', userAuth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expiry = Date.now() + 5 * 60 * 1000;

    await pool.query(
      'UPDATE users SET whatsapp_link_code=$1, whatsapp_link_expiry=$2 WHERE uid=$3',
      [code, expiry, uid]
    );

    res.json({ success: true, code });
  } catch (err) {
    res.status(500).json({ success: false, msg: 'Could not generate code' });
  }
});

/* ═══════════════════════════════════════════════════════
   BOT INTERNAL ENDPOINTS
   These use BOT SECRET — called only by whatsapp-bot code
   ═══════════════════════════════════════════════════════ */

// Find user by WhatsApp number
router.get('/user/by-whatsapp/:number', botAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT uid, full_name, email, phone, balance, whatsapp_number FROM users WHERE whatsapp_number=$1',
      [req.params.number]
    );
    res.json({ success: !!rows[0], user: rows[0] || null });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Find user by phone
router.get('/user/by-phone/:phone', botAuth, async (req, res) => {
  try {
    const phone = req.params.phone;
    const phone2 = phone.startsWith('234')
      ? '0' + phone.slice(3)
      : '234' + phone.slice(1);

    const { rows } = await pool.query(
      'SELECT uid, full_name, email, phone, balance, whatsapp_number FROM users WHERE phone=$1 OR phone=$2 LIMIT 1',
      [phone, phone2]
    );
    res.json({ success: !!rows[0], user: rows[0] || null });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Find user by email
router.get('/user/by-email/:email', botAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT uid, full_name, email, phone, balance, whatsapp_number FROM users WHERE email=$1',
      [req.params.email.toLowerCase()]
    );
    res.json({ success: !!rows[0], user: rows[0] || null });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Get user details
router.get('/user/:uid', botAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT uid, full_name, email, phone, balance, pin, whatsapp_number, created_at FROM users WHERE uid=$1',
      [req.params.uid]
    );
    if (!rows[0]) return res.json({ success: false, msg: 'User not found' });
    const user = rows[0];
    res.json({ success: true, user: { ...user, hasPin: !!user.pin, pin: undefined } });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Get user balance
router.get('/balance/:uid', botAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT balance FROM users WHERE uid=$1',
      [req.params.uid]
    );
    res.json({ success: true, balance: rows[0]?.balance || 0 });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Link WhatsApp to account
router.post('/link-whatsapp', botAuth, async (req, res) => {
  try {
    const { uid, whatsappNumber } = req.body;
    await pool.query(
      'UPDATE users SET whatsapp_number=$1 WHERE uid=$2',
      [whatsappNumber, uid]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Unlink WhatsApp
router.post('/unlink-whatsapp', botAuth, async (req, res) => {
  try {
    const { uid } = req.body;
    await pool.query(
      'UPDATE users SET whatsapp_number=NULL WHERE uid=$1',
      [uid]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Verify link code (bot calls this when user sends code)
router.post('/verify-link-code', botAuth, async (req, res) => {
  try {
    const { code, whatsappNumber } = req.body;

    const { rows } = await pool.query(
      'SELECT uid, full_name, email, phone, balance FROM users WHERE whatsapp_link_code=$1 AND whatsapp_link_expiry>$2',
      [code, Date.now()]
    );

    if (!rows[0]) {
      return res.json({ success: false, msg: 'Invalid or expired code' });
    }

    // Clear code and save WhatsApp number
    await pool.query(
      'UPDATE users SET whatsapp_link_code=NULL, whatsapp_link_expiry=NULL, whatsapp_number=$1 WHERE uid=$2',
      [whatsappNumber, rows[0].uid]
    );

    res.json({ success: true, user: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Send OTP via email
router.post('/send-otp', botAuth, async (req, res) => {
  try {
    const { uid } = req.body;
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiry = Date.now() + 5 * 60 * 1000;

    await pool.query(
      'UPDATE users SET bot_otp=$1, bot_otp_expiry=$2 WHERE uid=$3',
      [otp, expiry, uid]
    );

    const { rows } = await pool.query(
      'SELECT email, full_name FROM users WHERE uid=$1',
      [uid]
    );

    if (!rows[0]) return res.json({ success: false });

    const { sendEmail } = require('../email/email');
    await sendEmail({
      category:'bot-otp',to: rows[0].email,
      subject: 'IA-Café WhatsApp Bot — Verification Code',
      html: `
        <div style="font-family:Arial,sans-serif;max-width:500px;margin:auto;padding:20px;">
          <h2 style="color:#0ea5a0;">WhatsApp Bot Verification</h2>
          <p>Hello <strong>${require('../email/templates').escape(rows[0].full_name)}</strong>,</p>
          <p>Your verification code is:</p>
          <div style="background:#f0f9ff;border:2px solid #0ea5a0;border-radius:8px;padding:20px;text-align:center;margin:20px 0;">
            <h1 style="color:#0ea5a0;font-size:40px;letter-spacing:10px;margin:0;">${otp}</h1>
          </div>
          <p>Expires in <strong>5 minutes</strong>.</p>
        </div>
      `,
    });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Verify OTP
router.post('/verify-otp', botAuth, async (req, res) => {
  try {
    const { uid, otp } = req.body;
    const { rows } = await pool.query(
      'SELECT bot_otp, bot_otp_expiry FROM users WHERE uid=$1',
      [uid]
    );

    if (!rows[0]) return res.json({ success: false });
    if (Date.now() > rows[0].bot_otp_expiry) return res.json({ success: false, msg: 'OTP expired' });
    if (rows[0].bot_otp !== otp.toString()) return res.json({ success: false, msg: 'Wrong OTP' });

    await pool.query(
      'UPDATE users SET bot_otp=NULL, bot_otp_expiry=NULL WHERE uid=$1',
      [uid]
    );

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Get transactions
router.get('/transactions/:uid', botAuth, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 5;
    const { rows } = await pool.query(
      `SELECT id, type, status, amount, fee, balance_before, balance_after,
              transaction_ref, created_at
       FROM transactions WHERE uid=$1
       ORDER BY created_at DESC LIMIT $2`,
      [req.params.uid, limit]
    );
    res.json({ success: true, transactions: rows });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Get single transaction
router.get('/transaction/:uid/:ref', botAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM transactions WHERE uid=$1 AND transaction_ref ILIKE $2 LIMIT 1',
      [req.params.uid, `%${req.params.ref}%`]
    );
    if (!rows[0]) return res.json({ success: false });
    res.json({ success: true, transaction: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Get latest problem transaction
router.get('/transaction/latest-problem/:uid', botAuth, async (req, res) => {
  try {
    const type = req.query.type;
    let query = `SELECT * FROM transactions WHERE uid=$1 AND status IN ('failed','pending') AND created_at > NOW() - INTERVAL '24 hours'`;
    const params = [req.params.uid];
    if (type) { query += ` AND type ILIKE $2`; params.push(`%${type}%`); }
    query += ` ORDER BY created_at DESC LIMIT 1`;
    const { rows } = await pool.query(query, params);
    if (!rows[0]) return res.json({ success: false });
    res.json({ success: true, transaction: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Get referral info
router.get('/referrals/:uid', botAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT COUNT(*) as total, SUM(CASE WHEN claimed=true THEN 1 ELSE 0 END) as claimed
       FROM referrals WHERE referrer_uid=$1`,
      [req.params.uid]
    );
    const balRes = await pool.query(
      'SELECT referral_balance FROM users WHERE uid=$1',
      [req.params.uid]
    );
    res.json({
      success: true,
      totalReferrals: parseInt(rows[0]?.total) || 0,
      claimed: parseInt(rows[0]?.claimed) || 0,
      referralBalance: balRes.rows[0]?.referral_balance || 0,
    });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Get ticket
router.get('/ticket/:id/:uid', botAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT * FROM tickets WHERE id=$1 AND uid=$2',
      [req.params.id, req.params.uid]
    );
    if (!rows[0]) return res.json({ success: false });
    res.json({ success: true, ticket: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Admin user lookup
router.get('/admin/user/:phone', botAuth, async (req, res) => {
  try {
    const phone = req.params.phone;
    const phone2 = phone.startsWith('234') ? '0' + phone.slice(3) : '234' + phone.slice(1);
    const { rows } = await pool.query(
      `SELECT u.*, (SELECT COUNT(*) FROM transactions WHERE uid=u.uid) as total_transactions
       FROM users u WHERE u.phone=$1 OR u.phone=$2 LIMIT 1`,
      [phone, phone2]
    );
    if (!rows[0]) return res.json({ success: false });
    res.json({ success: true, user: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Admin open tickets
router.get('/admin/tickets/open', botAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT t.*, u.full_name as user_name, u.phone as user_phone
       FROM tickets t LEFT JOIN users u ON t.uid=u.uid
       WHERE t.status='open' ORDER BY t.created_at DESC LIMIT 20`
    );
    res.json({ success: true, tickets: rows });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Admin resolve ticket
router.post('/admin/ticket/resolve/:id', botAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE tickets SET status='resolved', resolved_at=NOW()
       WHERE id=$1 RETURNING *`,
      [req.params.id]
    );
    if (!rows[0]) return res.json({ success: false });
    res.json({ success: true, ticket: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// Admin stats
router.get('/admin/stats', botAuth, async (req, res) => {
  try {
    const period = req.query.period || 'today';
    const interval = period === 'week' ? '7 days' : period === 'month' ? '30 days' : '1 day';
    const { rows } = await pool.query(`
      SELECT
        COUNT(*) as total_transactions,
        SUM(CASE WHEN status='success' THEN 1 ELSE 0 END) as successful,
        SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) as failed,
        SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN status='success' THEN amount ELSE 0 END) as total_revenue,
        COUNT(DISTINCT uid) as active_users
      FROM transactions
      WHERE created_at > NOW() - INTERVAL '${interval}'
    `);
    res.json({ success: true, stats: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// ── Bot state shared module ───────────────────────────
const botState = (() => {
  try { return require('../whatsapp-bot/botState'); }
  catch { return { isEnabled: () => true, setEnabled: () => {} }; }
})();

// ── Get bot enabled state (admin frontend) ────────────
router.get('/bot-enabled', adminAuth, (req, res) => {
  res.json({ success: true, enabled: botState.isEnabled() });
});

// ── Toggle bot enabled state (admin frontend) ─────────
router.post('/toggle', adminAuth, async (req, res) => {
  try {
    const { enabled } = req.body;
    botState.setEnabled(!!enabled);

    // Save to DB so it survives restart
    try {
      await pool.query(
        `INSERT INTO bot_settings (key, value)
         VALUES ('bot_enabled', $1)
         ON CONFLICT (key) DO UPDATE SET value=$1`,
        [enabled ? 'true' : 'false']
      );
    } catch { /* table may not exist yet — ignore */ }

    res.json({ success: true, enabled: !!enabled });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
});

// ── Active human chats count ──────────────────────────
router.get('/human-chats', adminAuth, (req, res) => {
  try {
    const adminCtrl = require('../whatsapp-bot/controllers/adminController');
    const chats     = [...adminCtrl.humanSessions.entries()].map(([phone, d]) => ({
      phone,
      name:      d.name,
      uid:       d.uid,
      startedAt: d.startedAt,
      count:     d.count || 0,
      mins:      Math.floor((Date.now() - d.startedAt) / 60000),
    }));
    res.json({ success: true, chats, total: chats.length });
  } catch (err) {
    res.json({ success: true, chats: [], total: 0 });
  }
});

module.exports = router;
