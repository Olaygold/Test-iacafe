// routes/webhooks.airtime.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const crypto = require('crypto');

// Normalize phone into 11-digit local (Nigerian)
function normalizePhone(input) {
  if (!input) return null;
  const d = String(input).replace(/\D/g, '');
  if (d.startsWith('234') && d.length >= 13) return '0' + d.slice(3, 13);
  if (d.length >= 11) return d.slice(-11);
  if (d.length === 10) return '0' + d;
  return d || null;
}

// Parse MTN SMS (Yello...)
function parseMtnMessage(text) {
  const msg = String(text || '');
  // Typical: "Yello, you have received N250 from 2349064767251 ..."
  const re = /received\s+N?\s*([\d,]+(?:\.\d{1,2})?)\s+from\s+(\d{10,14})/i;
  const m = msg.match(re);
  if (m) {
    const amt = Number(m[1].replace(/,/g, '')) || 0;
    const sender = normalizePhone(m[2]);
    return { amount: amt, sender, network: 'MTN' };
  }
  return { amount: null, sender: null, network: null };
}

// New SMSFW content parser
// Content example:
// "Forwarded using https://... From: 09043767251 To: +234... When: 2025-02-10 12:34\nYello, you have received N250 from 2349064767251 ..."
function parseSmsfwContent(content) {
  const text = String(content || '');
  const lines = text.split(/\r?\n/);
  // First line contains From/To/When
  const header = lines[0] || '';
  // The rest is the original SMS body (may be 1+ lines; join back)
  const body = lines.slice(1).join('\n').trim();

  // Try to extract From: ... To: ... When: ...
  // Tolerant regex
  const fromRe = /From:\s*([+\d][\d\s()+-]*)/i;
  const toRe = /To:\s*([^\n]+?)(?:\s+When:|$)/i;
  const whenRe = /When:\s*([^\n]+)$/i;

  const fromMatch = header.match(fromRe);
  const toMatch = header.match(toRe);
  const whenMatch = header.match(whenRe);

  const senderRaw = fromMatch ? fromMatch[1].trim() : '';
  const sender = normalizePhone(senderRaw);
  const to = toMatch ? toMatch[1].trim() : '';
  const when = whenMatch ? whenMatch[1].trim() : '';

  return {
    senderRaw,
    sender,
    to,
    when,
    body, // original SMS content we need to parse amount/“from” number from
  };
}

// Insert unmatched SMS for manual review
async function saveUnmatched({ senderRaw, body, sim, timeStr, amount, network }) {
  const hash = crypto.createHash('sha1').update(`${senderRaw}|${body}|${timeStr}`).digest('hex');
  await pool.query(
    `INSERT INTO sms_inbox (hash, sender, body, sim, message_time, parsed_amount, network, matched, received_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE,NOW())
     ON CONFLICT (hash) DO NOTHING`,
    [
      hash,
      normalizePhone(senderRaw) || '',
      body,
      sim || null,
      timeStr ? new Date(timeStr) : null,
      amount || null,
      network || null,
    ],
  );
}

router.post(
  '/',
  express.json({ limit: '1mb' }),
  express.urlencoded({ extended: true }),
  async (req, res) => {
    try {
      // We support BOTH:
      // 1) Old format: { subject, message: '{"sender":"...","message":"...","sim":"...","time":"..."}' }
      // 2) New SMSFW format: { subject: 'SMSFW New text message ...', content: 'Forwarded using... From: ...\n<original sms>' }
      const body = req.body || {};

      let subject = body.subject || '';
      let sim = body.sim || ''; // may not exist in new format
      let timeStr = body.time || '';
      let senderRaw = body.sender || '';
      let messageText = '';

      // Case A: new SMSFW format
      if (body.content) {
        const parsed = parseSmsfwContent(body.content);
        senderRaw = parsed.senderRaw || parsed.sender || '';
        messageText = parsed.body || '';
        // sim may be embedded in subject: "SMSFW New text message INBOX SIM1"
        const simMatch = String(subject).match(/smsfw.*?\s([\w-]+)$/i);
        if (simMatch) sim = simMatch[1];
        timeStr = parsed.when || timeStr;
      }
      // Case B: old format with JSON in message
      else if (typeof body.message === 'string') {
        try {
          const payload = JSON.parse(body.message);
          senderRaw = payload.sender || '';
          messageText = payload.message || '';
          sim = payload.sim || sim;
          timeStr = payload.time || timeStr;
        } catch {
          // Plain message text
          messageText = String(body.message);
        }
      }
      // Case C: app posts fields directly
      else if (typeof body.message === 'object' && body.message) {
        const payload = body.message;
        senderRaw = payload.sender || '';
        messageText = payload.message || '';
        sim = payload.sim || sim;
        timeStr = payload.time || timeStr;
      } else {
        // Last resort: subject-only webhook with content in some field
        messageText = body.raw || JSON.stringify(body);
      }

      // Parse the MTN "received" body
      const { amount, sender, network } = parseMtnMessage(messageText);

      const sources = String(process.env.SMS_VERIFIED_SENDERS || '')
        .split(',')
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean);
      const sentAt = Date.parse(timeStr);
      if (!Number.isFinite(sentAt)) timeStr = '';
      if (
        !sender ||
        !amount ||
        !Number.isFinite(amount) ||
        !sources.includes(String(senderRaw).toLowerCase()) ||
        !timeStr ||
        sentAt > Date.now() + 60000
      ) {
        await saveUnmatched({ senderRaw, body: messageText, sim, timeStr, amount, network });
        return res.json({ error_code: 0 });
      }

      // Insert sms_inbox row (dedupe by hash)
      const hash = crypto
        .createHash('sha1')
        .update(`${senderRaw}|${messageText}|${timeStr}`)
        .digest('hex');
      const ins = await pool.query(
        `INSERT INTO sms_inbox (hash, sender, body, sim, message_time, parsed_amount, network, matched, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE,NOW())
       ON CONFLICT (hash) DO NOTHING
       RETURNING id`,
        [
          hash,
          normalizePhone(senderRaw) || sender,
          messageText,
          sim || null,
          timeStr ? new Date(timeStr) : null,
          amount,
          network || 'MTN',
        ],
      );
      const smsId =
        ins.rows[0]?.id ||
        (await pool.query('SELECT id FROM sms_inbox WHERE hash=$1 AND matched IS NOT TRUE', [hash]))
          .rows[0]?.id;
      if (!smsId) return res.json({ error_code: 0 });

      // Try auto-match to a pending sale (same sender, amount, network), recent (default 120 min)
      const matchWindowMin = Number(process.env.AIRCASH_MATCH_WINDOW_MIN || 120);
      const match = await pool.query(
        `SELECT *
       FROM airtime_sales
       WHERE status IN ('awaiting_transfer','user_sent','verifying')
         AND matched_sms_id IS NULL AND network=$1
         AND expected_sender=$2
         AND expected_amount=$3
         AND created_at > NOW() - ($4 || ' minutes')::interval
         AND created_at <= $5
       LIMIT 2`,
        [network || 'MTN', sender, amount, matchWindowMin, new Date(sentAt)],
      );

      if (match.rows.length !== 1) {
        // Keep unmatched SMS for admin linking
        return res.json({ error_code: 0 });
      }

      let sale = match.rows[0];

      // Credit user and complete sale atomically
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const open = await client.query(
          "SELECT * FROM airtime_sales WHERE id=$1 AND network=$2 AND expected_sender=$3 AND expected_amount=$4 AND matched_sms_id IS NULL AND status IN ('awaiting_transfer','user_sent','verifying') FOR UPDATE",
          [sale.id, network, sender, amount],
        );
        const unused = await client.query(
          'SELECT id FROM sms_inbox WHERE id=$1 AND matched IS NOT TRUE FOR UPDATE',
          [smsId],
        );
        if (!open.rowCount || !unused.rowCount) {
          await client.query('ROLLBACK');
          return res.json({ error_code: 0 });
        }
        sale = open.rows[0];
        if (!(Number(sale.payout_amount) > 0 && Number(sale.payout_amount) <= amount))
          throw Error('Invalid payout');
        // Complete sale
        await client.query(
          `UPDATE airtime_sales
         SET status='completed', matched_sms_id=$1, message='Auto-matched & credited', completed_at=NOW(), updated_at=NOW()
         WHERE id=$2`,
          [smsId, sale.id],
        );

        const u = await client.query(`SELECT balance FROM users WHERE uid=$1 FOR UPDATE`, [
          sale.uid,
        ]);
        if (u.rowCount !== 1) throw Error('Wallet unavailable');
        const before = Number(u.rows[0].balance);
        const after = +(before + Number(sale.payout_amount)).toFixed(2);
        await client.query(`UPDATE users SET balance=$1 WHERE uid=$2`, [after, sale.uid]);

        const fee = Math.max(0, Number(sale.expected_amount) - Number(sale.payout_amount));
        await client.query(
          `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee, balance_before, balance_after,
          product, phone, transaction_ref, message, created_at)
         VALUES ($1,$2,'airtime_cash','success',$3,$4,$5,$6,
                 $7,$8,$9,$10,NOW())`,
          [
            sale.request_id,
            sale.uid,
            sale.payout_amount,
            fee,
            before,
            after,
            `Airtime→Cash ${sale.network} ₦${Number(sale.expected_amount).toLocaleString()}`,
            sale.expected_sender,
            smsId ? `SMS${smsId}` : sale.request_id,
            'Auto credit via SMS match',
          ],
        );

        if (smsId) {
          await client.query(`UPDATE sms_inbox SET matched=TRUE WHERE id=$1`, [smsId]);
        }

        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }

      return res.json({ error_code: 0 });
    } catch (e) {
      console.error(
        'SMS credit requires reconciliation',
        e.code,
        process.env.NODE_ENV === 'test' ? e.message : '',
      );
      return res.status(503).json({ error_code: 1 });
    }
  },
);

module.exports = router;
