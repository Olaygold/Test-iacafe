// server/email.admin.js (or routes/email.admin.js – updated to use central email service)
'use strict';

const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const { pool } = require('../db');

// centralized email service
const { sendEmail } = require('../email/email');

// multer for file uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 4, fileSize: 2 * 1024 * 1024 },
});

const APP_NAME = process.env.APP_NAME || 'IA Café';
const FROM_EMAIL = process.env.EMAIL_FROM || `${APP_NAME} <support@iacafe.com.ng>`;
const EMAIL_BATCH_SIZE = Number(process.env.EMAIL_BATCH_SIZE || 80);

// Optional: require admin session (safer)
function adminAuth(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// Helper: parse CSV or JSON array string to array
function parseList(input) {
  if (!input) return [];
  if (Array.isArray(input)) return input;
  const s = String(input).trim();
  if (!s) return [];
  // try JSON
  try {
    const arr = JSON.parse(s);
    if (Array.isArray(arr)) return arr.filter(Boolean);
  } catch {}
  // fallback CSV
  return s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

function dedupeEmails(emails) {
  const seen = new Set();
  const out = [];
  for (const e of emails) {
    const key = String(e).trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

/**
 * Helper: Fetch recipient list
 */
async function getRecipients(type, explicitEmails) {
  if (type === 'all') {
    const res = await pool.query(`SELECT email FROM users WHERE email IS NOT NULL`);
    return dedupeEmails(res.rows.map((r) => r.email));
  }
  if (type === 'custom') {
    return dedupeEmails(explicitEmails || []);
  }
  // fallback
  return [];
}

/* Search users (for email selection) */
router.get('/users', adminAuth, async (req, res) => {
  try {
    const q = req.query.q || '';
    const r = await pool.query(
      `SELECT uid, full_name, email FROM users
       WHERE email ILIKE $1 OR full_name ILIKE $1 OR uid::text ILIKE $1
       ORDER BY created_at DESC LIMIT 50`,
      [`%${q}%`],
    );
    res.json({ success: true, data: r.rows });
  } catch (err) {
    console.error('email users error', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* All user emails */
router.get('/users/all', adminAuth, async (_req, res) => {
  try {
    const r = await pool.query(`SELECT email FROM users WHERE email IS NOT NULL`);
    res.json({ success: true, data: dedupeEmails(r.rows.map((x) => x.email)) });
  } catch (err) {
    console.error('email users/all error', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/**
 * Send an email immediately or schedule
 */

// Send email route (improved)
router.post('/send', adminAuth, upload.array('attachments'), async (req, res) => {
  try {
    const { subject, body, color, layout, recipientsType, emails, cc, schedule, recurring } = req.body;

    // Get recipient list
    const recipientList = await getRecipients(recipientsType, parseList(emails));
    if (!recipientList.length) {
      return res.status(400).json({ success: false, msg: 'No recipients found' });
    }

    // Build HTML body
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const logoUrl = `${baseUrl}/logo.png`;
    const bodyHtml = `
      <div style="font-family: Arial, sans-serif; max-width:600px; margin:auto; border-radius: 8px; overflow:hidden; border:1px solid #ddd;">
        <div style="background:${color || '#4CAF50'}; padding:15px; text-align:center;">
          <img src="${logoUrl}" alt="${APP_NAME}" style="max-height:60px"/>
        </div>
        <div style="padding:20px;">
          ${body || ''}
        </div>
        <div style="background:#f1f1f1; padding:10px; text-align:center; font-size:12px; color:#777;">
          © ${new Date().getFullYear()} ${APP_NAME}
        </div>
      </div>
    `;

    // Attachments
    const attachments = (req.files || []).map((f) => ({
      filename: f.originalname,
      content: f.buffer.toString('base64'),
    }));

    // Scheduled campaign
    if (schedule) {
      if (attachments.length)
        return res
          .status(400)
          .json({
            success: false,
            msg: 'Scheduled attachments are unavailable. Send immediately instead.',
          });
      const result = await pool.query(
        `INSERT INTO email_campaigns 
        (subject, body_html, recipients, attachments, scheduled_at, recurring_interval, created_by) 
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [
          subject,
          bodyHtml,
          recipientList, // text[] in DB
          JSON.stringify(attachments || []),
          schedule,
          recurring || null,
          req.session.admin.email,
        ],
      );
      return res.json({ success: true, msg: 'Email scheduled', campaign: result.rows[0] });
    }

    // Immediate send (batched)
    const ccList = dedupeEmails(parseList(cc));
    const BATCH_SIZE = 1; // Never disclose the recipient list to other customers.
    const RATE_DELAY = 500; // ms between batches

    const batches = [];
    for (let i = 0; i < recipientList.length; i += BATCH_SIZE) {
      batches.push(recipientList.slice(i, i + BATCH_SIZE));
    }

    let sent = 0;
    let failed = 0;
    const errors = [];

    for (const batch of batches) {
      try {
        await sendEmail({
          from: FROM_EMAIL,
          to: batch,
          cc: ccList.length ? ccList : undefined,
          subject,
          html: bodyHtml,
          attachments,
          tags: ['admin-campaign'],
        });
        sent += batch.length;
      } catch (e) {
        failed += batch.length;
        errors.push(e?.message || String(e));
      }
      // Respect rate limit (2 req/sec)
      await new Promise((r) => setTimeout(r, RATE_DELAY));
    }

    if (failed > 0 && sent === 0) {
      return res.status(500).json({ success: false, msg: 'Failed to send email', errors });
    }

    res.json({
      success: true,
      msg: `Email sent. Success: ${sent}${failed ? `, Failed: ${failed}` : ''}`,
      failed,
      errors: errors.slice(0, 5),
    });
  } catch (err) {
    console.error('Send email error:', err);
    res.status(500).json({ success: false, msg: 'Failed to send email' });
  }
});

/**
 * Admin: List campaigns
 */
router.get('/campaigns', adminAuth, async (_req, res) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM email_campaigns ORDER BY created_at DESC`);
    res.json(rows);
  } catch (err) {
    console.error('campaigns list error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/**
 * Cancel campaign
 */
router.delete('/campaigns/:id', adminAuth, async (req, res) => {
  try {
    await pool.query(`DELETE FROM email_campaigns WHERE id=$1`, [req.params.id]);
    res.json({ success: true, msg: 'Campaign deleted' });
  } catch (err) {
    console.error('campaigns delete error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
