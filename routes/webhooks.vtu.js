// routes/webhooks.vtu.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const crypto = require('crypto');

/* Secrets */
const WEBHOOK_PIN = process.env.VTU_WEBHOOK_PIN || process.env.VTU_USER_PIN || process.env.VTU_PIN;
if (!WEBHOOK_PIN)
  console.warn('⚠️ VTU webhook PIN not set (VTU_WEBHOOK_PIN). Webhook verification will fail.');

const EPINS_KEY_HEX = process.env.EPINS_KEY || '';
const EPINS_KEY_BUF = /^[0-9a-fA-F]{64}$/.test(EPINS_KEY_HEX) ? Buffer.from(EPINS_KEY_HEX, 'hex') : null;

/* Helpers */
const toMoney = (n) => {
  const x = parseFloat(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
};
function safeJsonParse(buf) {
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
}
function timingSafeEqHex(a, b) {
  try {
    const A = Buffer.from(String(a), 'hex');
    const B = Buffer.from(String(b), 'hex');
    if (A.length !== B.length) return false;
    return crypto.timingSafeEqual(A, B);
  } catch {
    return false;
  }
}
async function settleWebhook(rawBody, signature) {
  if (!WEBHOOK_PIN) throw new Error('Webhook PIN not set');
  // Verify HMAC over raw body (as-is)
  const computed = crypto.createHmac('sha256', WEBHOOK_PIN).update(rawBody).digest('hex');
  if (!timingSafeEqHex(signature || '', computed)) {
    throw new Error('Invalid signature');
  }

  const payload = safeJsonParse(rawBody);
  if (!payload || !payload.request_id) throw new Error('Invalid payload');

  const request_id = String(payload.request_id);
  await require('../server/dispatch/intake').wake(request_id, null, 'VTU 1');
  return { code: 200, msg: 'Received for independent history verification' };
}
router.post('/', async (req, res) => {
  try {
    const raw = req.body; // Buffer
    if (!Buffer.isBuffer(raw)) {
      return res
        .status(400)
        .json({ success: false, message: 'Raw body required (mount with express.raw())' });
    }
    const sig = req.get('X-Signature') || req.get('x-signature') || '';
    const result = await settleWebhook(raw, sig);
    return res.status(result.code).json({ success: result.code === 200, message: result.msg });
  } catch (e) {
    console.error('VTU webhook endpoint error:', e.message);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});

module.exports = router;
