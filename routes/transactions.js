// routes/transactions.js
const express = require('express');
const router = express.Router();
const { pool } = require('../db');

const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const { sendEmail } = require('../email/email');

/* Auth */
function auth(req, res, next) {
  if (!req.session?.user?.uid) return res.status(401).json({ success: false, message: 'Unauthorized' });
  next();
}

/* Helpers */
const SORT_MAP = {
  id: 'id',
  created_at: 'created_at',
  amount: 'amount',
  amount_charged: 'amount_charged',
};
const toMoney = (n) => {
  const x = parseFloat(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
};
const EMAIL_FROM = process.env.MAIL_USER;

// ePIN decrypt support (for reprint)
function getEpinKey() {
  const hex = process.env.EPINS_KEY || '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('EPINS_KEY must be 32-byte hex (64 chars)');
  return Buffer.from(hex, 'hex');
}
function decryptPin(cipherBuf, ivBuf, tagBuf) {
  const key = getEpinKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, ivBuf);
  decipher.setAuthTag(tagBuf);
  const dec = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
  return dec.toString('utf8');
}
async function fetchDecryptedEpins(uid, request_id) {
  const { rows } = await pool.query(
    `SELECT network AS service_id, service_name, value, serial, instruction, pin_cipher, pin_iv, pin_tag
     FROM epin_vouchers WHERE uid=$1 AND request_id=$2 AND coalesce(service_type,'') <> 'exampin' ORDER BY id ASC`,
    [uid, request_id],
  );
  return rows.map((r) => ({
    service_id: r.service_id,
    service_name: r.service_name,
    value: r.value,
    serial: r.serial,
    instruction: r.instruction,
    pin: decryptPin(r.pin_cipher, r.pin_iv, r.pin_tag),
  }));
}

// Generate ePIN PDF
async function generateEpinPDF({
  businessName,
  serviceName,
  value,
  epins,
  layout = 'A4',
  pinsPerSheet = 10,
}) {
  const size = ['A4', 'A5', 'A6'].includes(layout) ? layout : 'A4';
  const doc = new PDFDocument({ size, margin: 36 });
  const chunks = [];
  doc.on('data', (d) => chunks.push(d));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const width = doc.page.width;
  const height = doc.page.height;
  const margin = 36;
  const cols = size === 'A4' ? 2 : size === 'A5' ? 2 : 1;
  const gutter = 16;
  const cardWidth = (width - margin * 2 - gutter * (cols - 1)) / cols;
  const rows = Math.max(1, Math.ceil(pinsPerSheet / cols));
  const cardHeight = (height - margin * 2 - gutter * (rows - 1)) / rows;

  const title = businessName ? `${businessName} — ePINs` : 'ePINs';
  const header = `${serviceName || ''} ${value ? `(${value})` : ''}`.trim();

  epins.forEach((item, i) => {
    if (i > 0 && i % pinsPerSheet === 0) doc.addPage({ size, margin });
    const idx = i % pinsPerSheet;
    const row = Math.floor(idx / cols);
    const col = idx % cols;

    const x = margin + col * (cardWidth + gutter);
    const y = margin + row * (cardHeight + gutter);

    doc.roundedRect(x, y, cardWidth, cardHeight, 8).strokeColor('#999').lineWidth(0.8).stroke();
    doc
      .fontSize(12)
      .fillColor('#000')
      .text(title, x + 12, y + 10, { width: cardWidth - 24, align: 'left' });
    doc
      .fontSize(10)
      .fillColor('#333')
      .text(header, { width: cardWidth - 24, align: 'left' });

    doc.moveDown(0.5);
    doc
      .font('Courier')
      .fontSize(14)
      .fillColor('#111')
      .text(`PIN: ${item.pin}`, { width: cardWidth - 24, align: 'left' });
    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor('#333')
      .text(`Serial: ${item.serial}`, { width: cardWidth - 24 });
    if (item.instruction) {
      doc.moveDown(0.3);
      doc
        .fontSize(9)
        .fillColor('#444')
        .text(item.instruction, { width: cardWidth - 24 });
    }
  });

  doc.switchToPage(0);
  doc.fontSize(11).fillColor('#000').text(title, margin, 12);
  doc.end();
  return done;
}

/* ---------------------------
   GET /api/transactions/list
--------------------------- */
router.get(['/', '/list'], auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const {
      q = '',
      type = '',
      status = '',
      provider = '',
      date_from = '',
      date_to = '',
      sortBy = 'created_at',
      order = 'desc',
      page = '1',
      limit = '10',
    } = req.query;

    const sortField = Object.hasOwn(SORT_MAP, sortBy) ? SORT_MAP[sortBy] : 'created_at';
    const sortOrder = order?.toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const pageSize = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 50);
    const offset = (pageNum - 1) * pageSize;

    const where = ['uid = $1'];
    const params = [uid];
    let p = params.length;

    if (q) {
      p++;
      where.push(`(
        LOWER(COALESCE(type,'')) LIKE $${p} OR
        LOWER(COALESCE(status,'')) LIKE $${p} OR
        LOWER(COALESCE(product,'')) LIKE $${p} OR
        LOWER(COALESCE(service_id,'')) LIKE $${p} OR
        LOWER(COALESCE(package_name,'')) LIKE $${p} OR
        LOWER(COALESCE(customer_name,'')) LIKE $${p} OR
        LOWER(COALESCE(request_id,'')) LIKE $${p} OR
        LOWER(COALESCE(reference,'')) LIKE $${p} OR
        LOWER(COALESCE(transaction_ref,'')) LIKE $${p} OR
        CAST(id AS TEXT) LIKE $${p}
      )`);
      params.push(`%${q.toLowerCase()}%`);
    }
    if (type) {
      p++;
      where.push(`lower(type)=lower($${p})`);
      params.push(type);
    }
    if (status) {
      p++;
      const states=require('../lib/paymentState');where.push(`${states.sql()} = $${p}`);
      params.push(states.filter(status));
    }
    if (provider) {
      p++;
      where.push(`provider = $${p}`);
      params.push(provider);
    }
    if (date_from) {
      p++;
      where.push(`created_at >= $${p}`);
      params.push(new Date(date_from));
    }
    if (date_to) {
      p++;
      where.push(`created_at <= $${p}`);
      params.push(new Date(date_to));
    }

    const whereSQL = `WHERE ${where.join(' AND ')}`;

    const cols = `
      id, request_id, uid, provider, type, status,
      amount, amount_charged, discount,
      balance_before, balance_after,
      product, service_id, phone, customer_id, customer_name,
      message, token, units, customer_address, band,
      variation_id, package_name, subscription_type,
      value, quantity,
      reference, order_id, transaction_ref, extra,
      gross_amount, fee, net_amount,
      created_at
    `;

    const sql = `
      SELECT ${cols}
      FROM transactions
      ${whereSQL}
      ORDER BY ${sortField} ${sortOrder}, id ${sortOrder}
      LIMIT $${p + 1} OFFSET $${p + 2}
    `;
    const countSQL = `SELECT COUNT(*)::int AS count FROM transactions ${whereSQL}`;

    const [listRes, countRes] = await Promise.all([
      pool.query(sql, [...params, pageSize, offset]),
      pool.query(countSQL, params),
    ]);

    res.json({
      success: true,
      data: listRes.rows.map(({extra,...tx})=>({...tx,outcome:require('../lib/paymentState').state(tx.status)})),
      page: pageNum,
      limit: pageSize,
      total: countRes.rows[0].count,
      hasMore: offset + listRes.rows.length < countRes.rows[0].count,
    });
  } catch (err) {
    console.error('List transactions error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

/* ---------------------------
   GET /api/transactions/:id
--------------------------- */
router.get('/:id', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ success: false, message: 'Invalid id' });

    const { rows } = await pool.query(
      `SELECT
        id, request_id, uid, provider, type, status,
        amount, amount_charged, discount, gross_amount, fee, net_amount,
        balance_before, balance_after,
        product, service_id, phone, customer_id, customer_name, customer_address,
        token, units, band, variation_id, package_name, subscription_type,
        value, quantity,
        reference, order_id, transaction_ref, message, extra,
        created_at
       FROM transactions
       WHERE id = $1 AND uid = $2
       LIMIT 1`,
      [id, uid],
    );
    if(rows[0]){rows[0].outcome=require('../lib/paymentState').state(rows[0].status);delete rows[0].extra;}
    if (!rows[0]) return res.status(404).json({ success: false, message: 'Not found' });

    const userRes = await pool.query('SELECT uid, full_name, email FROM users WHERE uid=$1 LIMIT 1', [
      uid,
    ]);
    let epinCount = null;
    if (rows[0].type === 'epin') {
      const c = await pool.query(
        'SELECT COUNT(*)::int AS cnt FROM epin_vouchers WHERE uid=$1 AND request_id=$2',
        [uid, rows[0].request_id],
      );
      epinCount = c.rows[0]?.cnt || 0;
    }

    res.json({ success: true, tx: rows[0], user: userRes.rows[0] || null, epinCount });
  } catch (err) {
    console.error('Get transaction error:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

/* ---------------------------
   GET /api/transactions/summary/by-type (optional)
--------------------------- */
router.get('/summary/by-type', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { rows } = await pool.query(
      `SELECT type, COUNT(*)::int AS count
       FROM transactions WHERE uid=$1 GROUP BY type ORDER BY count DESC`,
      [uid],
    );
    res.json({ success: true, summary: rows });
  } catch (e) {
    console.error('summary error', e);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

/* ---------------------------
   POST /api/transactions/:id/email
   body: { email?, include_epins?, business_name?, layout?, pins_per_sheet? }
   Renders only non-empty rows in email
--------------------------- */
router.post('/:id/email', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ success: false, message: 'Invalid id' });

    const txRes = await pool.query(
      `SELECT
        id, request_id, uid, provider, type, status,
        amount, amount_charged, discount, gross_amount, fee, net_amount,
        balance_before, balance_after,
        product, service_id, phone, customer_id, customer_name, customer_address,
        token, units, band, variation_id, package_name, subscription_type,
        value, quantity,
        reference, order_id, transaction_ref, message, extra,
        created_at
       FROM transactions
       WHERE id=$1 AND uid=$2
       LIMIT 1`,
      [id, uid],
    );
    const tx = txRes.rows[0];
    if (!tx) return res.status(404).json({ success: false, message: 'Transaction not found' });

    const userRes = await pool.query('SELECT full_name, email FROM users WHERE uid=$1 LIMIT 1', [uid]);
    const fullName = userRes.rows[0]?.full_name || 'Customer';
    const accountEmail = userRes.rows[0]?.email;
    if (tx.type === 'epin' && req.body?.include_epins) {
      if(!/^(success|successful|completed|delivered)$/i.test(tx.status))return res.status(409).json({success:false,msg:'Delivery is not confirmed.'});
      const row = (await pool.query('SELECT pin FROM users WHERE uid=$1 AND NOT is_locked', [uid]))
        .rows[0];
      if (
        !row?.pin ||
        !/^\d{4}$/.test(String(req.body.pin)) ||
        !(await require('bcrypt').compare(String(req.body.pin), row.pin))
      )
        return res
          .status(400)
          .json({ success: false, message: 'Enter the correct wallet PIN to reprint cards.' });
    }
    const toEmail = (req.body?.email || accountEmail || '').trim();
    if (!toEmail)
      return res.status(400).json({ success: false, message: 'No destination email provided' });

    // row helpers
    const present = (v) => v !== null && v !== undefined && String(v).trim() !== '';
    const presentMoney = (v) => Number(v || 0) > 0;
    const money = (n) => '₦' + Number(n || 0).toLocaleString();
    const esc = (s = '') =>
      String(s).replace(
        /[&<>"']/g,
        (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m],
      );

    // Build rows dynamically (only non-empty)
    const rows = [];
    const add = (label, value, opt = {}) => {
      if (opt.money) {
        if (presentMoney(value)) rows.push([label, money(value)]);
      } else if (present(value)) rows.push([label, esc(value)]);
    };

    // Header rows
    add('ID', tx.id);
    add('Request ID', tx.request_id);
    add('Type', tx.type);
    add('Provider', tx.provider);
    add('Status', tx.status);

    // Product rows
    add('Product', tx.product);
    add('Service', tx.service_id);
    add('Package', tx.package_name || tx.variation_id);
    add('Subscription', tx.subscription_type);

    // Customer rows
    add('Customer', tx.customer_name || tx.customer_id);
    add('Phone', tx.phone);
    add('Address', tx.customer_address);

    // Electricity specific
    if (tx.type === 'electricity') {
      add('Token', tx.token);
      add('Units', tx.units);
      add('Band', tx.band);
    }
    // ePIN specific
    if (tx.type === 'epin') {
      add('Value', tx.value);
      add('Quantity', tx.quantity);
    }

    // Message
    add('Message', tx.message);

    // Amount rows (only > 0 show)
    add('Gross Amount', tx.gross_amount, { money: true });
    add('Discount', tx.discount, { money: true });
    add('Fee', tx.fee, { money: true });
    add('Amount Charged', tx.amount_charged, { money: true });
    add('Net Amount', tx.net_amount, { money: true });

    // Wallet row (if any present)
    if (present(tx.balance_before) || present(tx.balance_after)) {
      rows.push(['Wallet', `${money(tx.balance_before)} → ${money(tx.balance_after)}`]);
    }

    // Date
    add('Created', tx.created_at ? new Date(tx.created_at).toLocaleString() : '');

    // Extra JSON (like spin)
    try {
      const ex = typeof tx.extra === 'string' ? JSON.parse(tx.extra) : tx.extra;
      if (ex && typeof ex === 'object') {
        Object.entries(ex).forEach(([k, v]) => {
          if (present(v)) rows.push([esc(k), esc(v)]);
        });
      }
    } catch {}

    // Build email HTML
    // replace your snippet with this
    // Build email HTML
    const tableRowsHtml = rows.length
      ? rows
          .map(
            ([k, v]) =>
              `<tr><td style="padding:8px 0;font-weight:600">${k}</td><td style="padding:8px 0">${v}</td></tr>`,
          )
          .join('')
      : '<tr><td style="padding:8px 0" colspan="2">No details</td></tr>';

    const html = `
  <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:760px;margin:auto;background:#ffffff;border-radius:16px;border:1px solid #eee;overflow:hidden">
    <div style="padding:22px;background:linear-gradient(135deg,#7f00ff,#e100ff);color:#fff">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>
          <div style="font-size:22px;font-weight:800;letter-spacing:.5px">IA Café – Receipt</div>
          <div style="opacity:.9">Confidential</div>
        </div>
        <div style="text-align:right">
          <div style="font-weight:700">${esc(tx.transaction_ref || tx.reference || tx.request_id || '')}</div>
          <div style="opacity:.9">${tx.created_at ? new Date(tx.created_at).toLocaleString() : ''}</div>
        </div>
      </div>
    </div>
    <div style="padding:22px;color:#222">
      <p>Hi ${esc(fullName)},</p>
      <p>Here is your transaction receipt.</p>

      <table style="width:100%;border-collapse:collapse">
        <tbody>${tableRowsHtml}</tbody>
      </table>

      <p style="font-size:12px;color:#666;margin-top:20px">
        This email contains confidential information intended only for the recipient.
        © ${new Date().getFullYear()} IA Café.
      </p>
    </div>
  </div>
`;

    const mail = {
      from: process.env.EMAIL_FROM || 'IA Café <support@iacafe.com.ng>',
      to: toEmail,
      subject: `Receipt • ${tx.type || ''} • ${tx.transaction_ref || tx.reference || tx.request_id || tx.id}`,
      html,
      tags: ['receipt', tx.type || 'unknown'],
    };

    // ePIN reprint (optional attachment)
    if (tx.type === 'epin' && req.body?.include_epins) {
      if (!accountEmail || toEmail.toLowerCase() !== accountEmail.toLowerCase())
        return res
          .status(400)
          .json({ success: false, message: 'Send PIN attachments only to your account email.' });
      try {
        const epins = await fetchDecryptedEpins(uid, tx.request_id);
        if (epins.length) {
          const pdf = await generateEpinPDF({
            businessName: req.body?.business_name || 'IA Café',
            serviceName: tx.service_id?.toUpperCase(),
            value: tx.value || undefined,
            epins,
            layout: req.body?.layout || 'A4',
            pinsPerSheet: Math.min(Math.max(parseInt(req.body?.pins_per_sheet || '10', 10), 1), 20),
          });
          mail.attachments = [{ filename: `epins_${tx.request_id}.pdf`, content: pdf }];
        }
      } catch (e) {
        return res
          .status(503)
          .json({ success: false, message: 'Could not generate the requested PIN attachment.' });
      }
    }

    if (tx.type === 'epin' && req.body?.include_epins && !mail.attachments?.length)
      return res.status(409).json({ success: false, message: 'No PINs available for reprint.' });
    await sendEmail(mail);
    res.json({ success: true, message: `Receipt accepted for delivery to ${toEmail}` });
  } catch (err) {
    console.error('Receipt email unavailable');
    res.status(500).json({ success: false, message: 'Failed to send receipt' });
  }
});

module.exports = router;
