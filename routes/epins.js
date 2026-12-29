const fulfillment = require('../lib/fulfillment');

/**
 * ePINs Route Handler
 * Professional PDF Generation with Card-Style Layout
 * Version: 3.0
 */

const express = require('express');
const router = express.Router();
const axios = require('axios');
const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const bcrypt = require('bcrypt');
const { pool } = require('../db');
const { Resend } = require('resend');

// ============================================
// CONFIGURATION
// ============================================

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

const API247_BASE = 'https://247api.com.ng/api';
const API247_KEY =
  process.env.API247_KEY ||
  process.env.A247_API_KEY ||
  process.env.API_247_KEY ||
  process.env.API247_TOKEN;

if (!API247_KEY) {
  console.warn('⚠️  WARNING: API247_KEY is not set');
}

const EMAIL_FROM = process.env.MAIL_FROM || process.env.MAIL_USER || 'no-reply@iacafe.ng';
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'IA Café';
const DENOMS_ALLOWED = [100, 200, 500, 1000];
const MAX_QUANTITY = 200;
const MIN_QUANTITY = 1;

// Network configurations with all details
const NETWORK_CONFIG = {
  mtn: {
    id: 1,
    name: 'MTN Nigeria',
    shortName: 'MTN',
    tagline: 'Everywhere You Go',
    primaryColor: '#FFCC00',
    secondaryColor: '#000000',
    textOnPrimary: '#000000',
    loadCode: '*311*PIN#',
    checkBalance: '*310#',
    customerCare: '300 or 08031000180',
    website: 'www.mtn.ng',
    plans: { 100: 1010, 200: 1011, 500: 1012, 1000: 1013 },
  },
  airtel: {
    id: 4,
    name: 'Airtel Nigeria',
    shortName: 'AIRTEL',
    tagline: 'The Smartphone Network',
    primaryColor: '#ED1C24',
    secondaryColor: '#FFFFFF',
    textOnPrimary: '#FFFFFF',
    loadCode: '*311*PIN#',
    checkBalance: '*310#',
    customerCare: '300 or 08028110111',
    website: 'www.airtel.com.ng',
    plans: { 100: 1040, 200: 1041, 500: 1042, 1000: 1043 },
  },
  glo: {
    id: 2,
    name: 'Globacom Nigeria',
    shortName: 'GLO',
    tagline: 'Rule Your World',
    primaryColor: '#00A651',
    secondaryColor: '#FFFFFF',
    textOnPrimary: '#FFFFFF',
    loadCode: '*311*PIN#',
    checkBalance: '*310*1#',
    customerCare: '300 or 08050020121',
    website: 'www.gloworld.com',
    plans: { 100: 1020, 200: 1021, 500: 1022, 1000: 1023 },
  },
  '9mobile': {
    id: 3,
    name: '9mobile Nigeria',
    shortName: '9MOBILE',
    tagline: 'Here For You',
    primaryColor: '#006B53',
    secondaryColor: '#8CC63F',
    textOnPrimary: '#FFFFFF',
    loadCode: '*311*PIN#',
    checkBalance: '*31p#',
    customerCare: '300 or 08090000200',
    website: 'www.9mobile.com.ng',
    plans: { 100: 1030, 200: 1031, 500: 1032, 1000: 1033 },
  },
};

// ============================================
// HELPER FUNCTIONS
// ============================================

const toMoney = (n) => {
  const x = parseFloat(n);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0;
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const clampId = (s) => (s && s.length > 100 ? s.slice(0, 100) : s);

const isValidPin = (p) => /^\d{4}$/.test(String(p || ''));

const isValidEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim());

const formatMoney = (amount) => {
  return '₦' + Number(amount || 0).toLocaleString('en-NG');
};

const formatDate = (date) => {
  return new Date(date).toLocaleDateString('en-NG', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const formatDateShort = (date) => {
  return new Date(date).toLocaleDateString('en-NG', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

// ============================================
// ENCRYPTION (AES-256-GCM)
// ============================================

function getEpinKey() {
  const hex = process.env.EPINS_KEY || '';
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('EPINS_KEY must be a 32-byte hex string (64 hex characters)');
  }
  return Buffer.from(hex, 'hex');
}

function ensureEpinKeyAvailable() {
  getEpinKey();
}

function encryptPin(plain) {
  const key = getEpinKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { cipher: enc, iv, tag };
}

function decryptPin(cipherBuf, ivBuf, tagBuf) {
  const key = getEpinKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, ivBuf);
  decipher.setAuthTag(tagBuf);
  const dec = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
  return dec.toString('utf8');
}

// ============================================
// DATABASE HELPERS
// ============================================

let EPIN_VOUCHER_COLS = null;

async function getVoucherCols(db = pool) {
  if (EPIN_VOUCHER_COLS) return EPIN_VOUCHER_COLS;

  const { rows } = await db.query(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'epin_vouchers'
  `);

  EPIN_VOUCHER_COLS = new Set(rows.map((r) => r.column_name));
  return EPIN_VOUCHER_COLS;
}

// ============================================
// PROFESSIONAL PDF GENERATION - CARD STYLE
// ============================================

/**
 * Generate professional ePIN cards PDF
 * Each card looks like a real recharge voucher with:
 * - Network logo/branding
 * - Network name
 * - Card value
 * - PIN (large & prominent)
 * - Serial number
 * - How to load instructions
 * - Customer care info
 * - Date
 */
async function generateCardStylePDF(options) {
  const {
    businessName = BUSINESS_NAME,
    network,
    networkConfig,
    value,
    epins,
    layout = 'A4',
    pinsPerSheet = 40,
    requestId,
    generatedAt = new Date(),
  } = options;

  // Validate pins per sheet (max 80)
  const perSheet = Math.max(1, Math.min(80, pinsPerSheet));

  // Page dimensions
  const pageSizes = {
    A4: { width: 595.28, height: 841.89 },
    A5: { width: 419.53, height: 595.28 },
    A6: { width: 297.64, height: 419.53 },
  };

  const pageSize = pageSizes[layout] || pageSizes['A4'];
  const margin = 20;

  // Calculate grid layout
  let cols, rows;
  if (perSheet <= 8) {
    cols = 2;
    rows = 4;
  } else if (perSheet <= 12) {
    cols = 3;
    rows = 4;
  } else if (perSheet <= 20) {
    cols = 4;
    rows = 5;
  } else if (perSheet <= 30) {
    cols = 5;
    rows = 6;
  } else if (perSheet <= 40) {
    cols = 5;
    rows = 8;
  } else if (perSheet <= 60) {
    cols = 6;
    rows = 10;
  } else {
    cols = 8;
    rows = 10;
  }

  const cardGap = 8;
  const contentWidth = pageSize.width - margin * 2;
  const contentHeight = pageSize.height - margin * 2;
  const cardWidth = (contentWidth - cardGap * (cols - 1)) / cols;
  const cardHeight = (contentHeight - cardGap * (rows - 1)) / rows;
  const actualPerSheet = cols * rows;

  // Create PDF
  const doc = new PDFDocument({
    size: [pageSize.width, pageSize.height],
    margin: 0,
    info: {
      Title: `${networkConfig.name} Recharge Cards - ${formatMoney(value)}`,
      Author: businessName,
      Subject: `ePIN Recharge Cards`,
      Creator: businessName,
    },
  });

  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const finished = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  // Helper: Draw network logo (stylized text logo)
  function drawNetworkLogo(x, y, width, height) {
    // Logo background
    doc.roundedRect(x, y, width, height, 4).fill(networkConfig.primaryColor);

    // Logo text
    const logoFontSize = Math.min(width / 4, height / 2);
    doc
      .fontSize(logoFontSize)
      .font('Helvetica-Bold')
      .fillColor(networkConfig.textOnPrimary)
      .text(networkConfig.shortName, x, y + (height - logoFontSize) / 2, {
        width: width,
        align: 'center',
      });
  }

  // Helper: Draw a single recharge card
  function drawRechargeCard(epin, index, x, y) {
    const cardNum = index + 1;
    const radius = 6;
    const padding = 6;

    // Card outer border
    doc
      .roundedRect(x, y, cardWidth, cardHeight, radius)
      .lineWidth(1.5)
      .strokeColor(networkConfig.primaryColor)
      .stroke();

    // Network color strip at top
    const stripHeight = Math.min(18, cardHeight * 0.15);
    doc.rect(x, y, cardWidth, stripHeight).fill(networkConfig.primaryColor);

    // Round the top corners of the strip
    doc.roundedRect(x, y, cardWidth, stripHeight + 5, radius).fill(networkConfig.primaryColor);
    doc.rect(x, y + stripHeight - 5, cardWidth, 10).fill(networkConfig.primaryColor);

    // Network name on strip

    // Value badge on strip (right side)
    const valueBadgeWidth = Math.min(45, cardWidth / 3);
    const valueBadgeHeight = stripHeight - 4;
    const valueBadgeX = x + cardWidth - valueBadgeWidth - 4;
    const valueBadgeY = y + 2;

    doc.roundedRect(valueBadgeX, valueBadgeY, valueBadgeWidth, valueBadgeHeight, 3).fill('#FFFFFF');

    doc
      .fontSize(Math.min(8, valueBadgeWidth / 5))
      .font('Helvetica-Bold')
      .fillColor(networkConfig.primaryColor)
      .text(formatMoney(value), valueBadgeX, valueBadgeY + 2, {
        width: valueBadgeWidth,
        align: 'center',
      });

    // Content area
    const contentY = y + stripHeight + 4;
    const contentAreaHeight = cardHeight - stripHeight - 8;

    // Network logo (small, left side)
    const logoSize = Math.min(28, cardWidth / 4, contentAreaHeight / 4);
    drawNetworkLogo(x + padding, contentY, logoSize, logoSize);

    // Card number
    doc
      .fontSize(6)
      .font('Helvetica')
      .fillColor('#888888')
      .text('#' + cardNum, x + padding + logoSize + 4, contentY + 2);

    // PIN Section (Main focus)
    const pinY = contentY + logoSize + 6;
    const pinSectionHeight = Math.min(35, contentAreaHeight * 0.35);

    // PIN background
    doc.roundedRect(x + padding, pinY, cardWidth - padding * 2, pinSectionHeight, 4).fill('#F5F5F5');

    // PIN label
    doc
      .fontSize(6)
      .font('Helvetica')
      .fillColor('#666666')
      .text('RECHARGE PIN', x + padding + 4, pinY + 2);

    // PIN value (large, bold, monospace style)
    const pinFontSize = Math.min(12, (cardWidth - padding * 2) / 10, pinSectionHeight / 2.5);
    doc
      .fontSize(pinFontSize)
      .font('Courier-Bold')
      .fillColor('#000000')
      .text(epin.pin, x + padding, pinY + 10, {
        width: cardWidth - padding * 2,
        align: 'center',
      });

    // Serial number
    const serialY = pinY + pinSectionHeight + 4;
    doc
      .fontSize(5)
      .font('Helvetica')
      .fillColor('#888888')
      .text('S/N: ' + (epin.serial || 'N/A'), x + padding, serialY, {
        width: cardWidth - padding * 2,
      });

    // Instructions section
    const instrY = serialY + 10;
    const instrHeight = cardHeight - (instrY - y) - padding - 2;

    if (instrHeight > 20) {
      // How to load
      doc
        .fontSize(5)
        .font('Helvetica-Bold')
        .fillColor('#333333')
        .text('TO LOAD:', x + padding, instrY);

      doc
        .fontSize(5)
        .font('Helvetica')
        .fillColor('#444444')
        .text('Dial ' + networkConfig.loadCode, x + padding + 28, instrY);

      // Check balance
      if (instrHeight > 30) {
        doc
          .fontSize(5)
          .font('Helvetica-Bold')
          .fillColor('#333333')
          .text('BALANCE:', x + padding, instrY + 8);

        doc
          .fontSize(5)
          .font('Helvetica')
          .fillColor('#444444')
          .text('Dial ' + networkConfig.checkBalance, x + padding + 28, instrY + 8);
      }

      // Customer care
      if (instrHeight > 40) {
        doc
          .fontSize(5)
          .font('Helvetica-Bold')
          .fillColor('#333333')
          .text('HELP:', x + padding, instrY + 16);

        doc
          .fontSize(5)
          .font('Helvetica')
          .fillColor('#444444')
          .text(networkConfig.customerCare, x + padding + 28, instrY + 16, {
            width: cardWidth - padding - 32,
          });
      }
    }

    // Bottom: Date and business name
    const bottomY = y + cardHeight - 10;
    doc
      .fontSize(4)
      .font('Helvetica')
      .fillColor('#AAAAAA')
      .text(formatDateShort(generatedAt), x + padding, bottomY);

    if (businessName) {
      doc.fontSize(4).text(businessName, x + cardWidth - padding - 50, bottomY, {
        width: 50,
        align: 'right',
      });
    }
  }

  // Calculate total pages needed
  const totalPages = Math.ceil(epins.length / actualPerSheet);

  // Generate pages
  for (let page = 0; page < totalPages; page++) {
    if (page > 0) doc.addPage();

    const startIdx = page * actualPerSheet;
    const endIdx = Math.min(startIdx + actualPerSheet, epins.length);
    const pageEpins = epins.slice(startIdx, endIdx);

    pageEpins.forEach((epin, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = margin + col * (cardWidth + cardGap);
      const y = margin + row * (cardHeight + cardGap);

      drawRechargeCard(epin, startIdx + idx, x, y);
    });
  }

  doc.end();
  return finished;
}

// ============================================
// ROUTES
// ============================================

/**
 * POST /api/epins/purchase
 */
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.use(['/purchase', '/config'], (req, res, next) =>
  API247_KEY && fulfillment.ready() ? next() : require('../lib/unavailable')(req, res),
);
router.get('/config', async (req, res) => {
  const rate = await require('../lib/rates')
    .get(pool, 'epins.web')
    .catch(() => null);
  if (rate === null) return require('../lib/unavailable')(req, res);
  res.set('Cache-Control', 'no-store').json({ rate });
});
router.post('/purchase', async (req, res) => {
  let client = null,
    reserved = null;

  try {
    if (!req.session?.user) {
      return res.status(401).json({ success: false, msg: 'Please log in to purchase ePINs' });
    }

    const DISCOUNT_PCT = await require('../lib/rates').get(pool, 'epins.web');
    if (req.body.quoted_rate !== DISCOUNT_PCT)
      return res
        .status(409)
        .json({ success: false, msg: 'Price changed. Refresh to review the new price.' });
    const uid = req.session.user.uid;
    let {
      service_id,
      value,
      plan_type,
      quantity,
      card_name,
      pin,
      email,
      business_name,
      layout,
      pins_per_sheet,
    } = req.body || {};

    // Normalize inputs
    const network = String(service_id || '')
      .toLowerCase()
      .trim();
    const denom = Number(value);
    quantity = Number(quantity);
    plan_type = Number(plan_type);
    card_name = String(card_name || '')
      .trim()
      .slice(0, 64);
    email = String(email || '').trim();
    business_name = String(business_name || '')
      .trim()
      .slice(0, 64);
    layout = ['A4', 'A5', 'A6'].includes(layout) ? layout : 'A4';
    pins_per_sheet = Math.max(1, Math.min(80, Number(pins_per_sheet) || 40));

    // Validation
    const networkConfig = NETWORK_CONFIG[network];
    if (!networkConfig) {
      return res.status(400).json({ success: false, msg: 'Please select a valid network provider' });
    }

    if (!DENOMS_ALLOWED.includes(denom)) {
      return res
        .status(400)
        .json({
          success: false,
          msg: `Invalid denomination. Choose from: ${DENOMS_ALLOWED.map((d) => formatMoney(d)).join(', ')}`,
        });
    }

    if (!Number.isInteger(quantity) || quantity < MIN_QUANTITY || quantity > MAX_QUANTITY) {
      return res
        .status(400)
        .json({ success: false, msg: `Quantity must be between ${MIN_QUANTITY} and ${MAX_QUANTITY}` });
    }

    if (!isValidPin(pin)) {
      return res.status(400).json({ success: false, msg: 'Please enter your 4-digit wallet PIN' });
    }

    if (email && !isValidEmail(email)) {
      return res.status(400).json({ success: false, msg: 'Please enter a valid email address' });
    }

    try {
      ensureEpinKeyAvailable();
    } catch (e) {
      console.error('EPINS_KEY error:');
      return res.status(500).json({ success: false, msg: 'Service temporarily unavailable' });
    }

    const requestId = fulfillment.reference('epin', uid, req.body.request_id);
    const resolvedPlanType = networkConfig.plans?.[denom];
    if (!requestId || (plan_type && plan_type !== resolvedPlanType))
      return res
        .status(400)
        .json({ success: false, msg: 'Refresh your order and check the selected plan.' });
    if (!resolvedPlanType) {
      return res
        .status(400)
        .json({
          success: false,
          msg: `${formatMoney(denom)} cards not available for ${networkConfig.name}`,
        });
    }

    const holdAmount = toMoney(denom * quantity);

    // Database transaction
    client = await pool.connect();
    await client.query('BEGIN');

    const userResult = await client.query(
      'SELECT uid, balance, pin, is_locked, email as user_email FROM users WHERE uid = $1 FOR UPDATE',
      [uid],
    );

    const user = userResult.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, msg: 'Account not found' });
    }

    if (user.is_locked) {
      await client.query('ROLLBACK');
      return res.status(423).json({ success: false, msg: 'Account is locked. Contact support.' });
    }

    const pinValid = await bcrypt.compare(pin, user.pin || '');
    if (!pinValid) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, msg: 'Incorrect wallet PIN' });
    }

    if ((await client.query('SELECT 1 FROM transactions WHERE request_id=$1', [requestId])).rowCount) {
      await client.query('ROLLBACK');
      return res
        .status(409)
        .json({
          success: false,
          request_id: requestId,
          msg: 'Already submitted. Check your ePIN history.',
        });
    }
    const cols = await getVoucherCols(client);
    if (
      !['request_id', 'uid', 'voucher_code', 'pin_cipher', 'pin_iv', 'pin_tag', 'serial', 'id'].every(
        (k) => cols.has(k),
      )
    )
      throw Error('Voucher schema unavailable');
    const balanceBefore = toMoney(user.balance);
    if (balanceBefore < holdAmount) {
      await client.query('ROLLBACK');
      return res
        .status(402)
        .json({
          success: false,
          msg: `Insufficient balance. Need ${formatMoney(holdAmount - balanceBefore)} more.`,
        });
    }

    const balanceAfterHold = toMoney(balanceBefore - holdAmount);
    await client.query('UPDATE users SET balance = $1 WHERE uid = $2', [balanceAfterHold, uid]);

    await client.query(
      `
      INSERT INTO transactions (
        request_id, uid, provider, type, status,
        amount, amount_charged, discount,
        balance_before, balance_after, product, service_id, reference,
        message, value, quantity, created_at
      ) VALUES (
        $1, $2, 'vmVtu 2', 'epin', 'processing',
        $3, $4, 0,
        $5, $6, $7, $8, $9,
        'Processing...', $10, $11, NOW()
      )
    `,
      [
        requestId,
        uid,
        holdAmount,
        holdAmount,
        balanceBefore,
        balanceAfterHold,
        `${networkConfig.name} Recharge Card`,
        network,
        requestId,
        denom,
        quantity,
      ],
    );

    reserved = requestId;
    await client.query('COMMIT');
    client.release();
    client = null;

    // Call provider API
    let apiResponse;
    try {
      const apiResult = await axios.post(
        `${API247_BASE}/recharge_card`,
        {
          network: networkConfig.id,
          plan_type: resolvedPlanType,
          quantity,
          card_name: business_name,
          'request-id': requestId,
        },
        {
          headers: {
            Authorization: `Bearer ${API247_KEY}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          maxRedirects: 0,
          timeout: 30000,
        },
      );

      apiResponse = fulfillment.parse(apiResult.data, quantity, requestId, apiResult.status);
    } catch {
      return fulfillment.pending(res, requestId);
    }
    if (!apiResponse) return fulfillment.pending(res, requestId);
    await fulfillment.store(pool, 'retail', uid, requestId, apiResponse);
    const providerQty = quantity,
      providerRef = requestId,
      pinsArray = apiResponse.map((v) => v.pin),
      serialsArray = apiResponse.map((v) => v.serial);
    const unitDiscount = round2((denom * DISCOUNT_PCT) / 100);
    const unitChargeUser = toMoney(denom - unitDiscount);

    // Store vouchers
    client = await pool.connect();
    await client.query('BEGIN');

    const txResult = await client.query(
      "SELECT id FROM transactions WHERE uid = $1 AND request_id = $2 AND type = $3 AND status='processing' FOR UPDATE",
      [uid, requestId, 'epin'],
    );
    if (txResult.rowCount !== 1) throw Error('Order already closed');

    const colsSet = await getVoucherCols(client);
    let insertedCount = 0;

    for (let i = 0; i < providerQty && i < pinsArray.length; i++) {
      const pinValue = pinsArray[i];
      const serialValue = serialsArray[i] || serialsArray[serialsArray.length - 1] || '';

      const voucherCode = crypto
        .createHash('sha256')
        .update([networkConfig.name, String(denom), pinValue, serialValue].join('|'))
        .digest('hex');

      const encrypted = encryptPin(pinValue);

      const fields = [
        'request_id',
        'voucher_code',
        'amount',
        'status',
        'uid',
        'network',
        'service_name',
        'value',
        'serial',
        'instruction',
        'load_pin',
        'check_balance',
        'pin_cipher',
        'pin_iv',
        'pin_tag',
      ].filter((col) => colsSet.has(col));

      const valuesObj = {
        request_id: requestId,
        voucher_code: voucherCode,
        amount: unitChargeUser,
        status: 'unused',
        uid,
        network: String(networkConfig.id),
        service_name: networkConfig.name,
        value: denom,
        serial: serialValue,
        instruction: networkConfig.loadCode,
        load_pin: networkConfig.loadCode,
        check_balance: networkConfig.checkBalance,
        pin_cipher: encrypted.cipher,
        pin_iv: encrypted.iv,
        pin_tag: encrypted.tag,
      };

      const values = fields.map((f) => valuesObj[f]);
      const placeholders = fields.map((_, idx) => `$${idx + 1}`);

      const insertResult = await client.query(
        `
        INSERT INTO epin_vouchers (${fields.join(',')})
        VALUES (${placeholders.join(',')})
        ON CONFLICT (voucher_code) DO NOTHING
        RETURNING id
      `,
        values,
      );

      if (insertResult.rows.length > 0) insertedCount++;
    }

    if (insertedCount !== quantity) throw Error('Incomplete delivery');
    const amountGross = toMoney(denom * insertedCount);
    const totalDiscount = round2(unitDiscount * insertedCount);
    const finalAmount = toMoney(unitChargeUser * insertedCount);
    const diffRefund = toMoney(holdAmount - finalAmount);

    if (diffRefund < 0) throw Error('Invalid checkout quote');
    // Other wallet entries can commit while waiting for the provider.
    const settlement = await client.query(
      'UPDATE users SET balance = balance + $1 WHERE uid = $2 RETURNING balance',
      [diffRefund, uid],
    );
    if (settlement.rowCount !== 1) throw Error('Wallet unavailable');
    const finalBalanceAfter = toMoney(settlement.rows[0].balance);

    await client.query(
      `
      UPDATE transactions
      SET status = 'success', amount = $1, amount_charged = $2, discount = $3,
          reference = $4, product = $5, message = $6, service_id = $7, quantity = $8, balance_after = $9
      WHERE uid = $10 AND request_id = $11 AND type = 'epin'
    `,
      [
        amountGross,
        finalAmount,
        totalDiscount,
        providerRef,
        `${networkConfig.name} Recharge Card`,
        `Purchased ${insertedCount} × ${formatMoney(denom)} ePINs`,
        network,
        insertedCount,
        finalBalanceAfter,
        uid,
        requestId,
      ],
    );

    await client.query('COMMIT');
    client.release();
    client = null;

    // Send email if requested
    let emailSent = false;
    const recipientEmail = req.body.email_copy === false ? '' : user.user_email;

    if (recipientEmail && isValidEmail(recipientEmail) && process.env.RESEND_API_KEY) {
      try {
        const vouchersResult = await pool.query(
          `
          SELECT serial, pin_cipher, pin_iv, pin_tag
          FROM epin_vouchers WHERE uid = $1 AND request_id = $2 AND coalesce(service_type,'') <> 'exampin' ORDER BY id ASC
        `,
          [uid, requestId],
        );

        const epinsData = vouchersResult.rows.map((row) => ({
          pin: decryptPin(row.pin_cipher, row.pin_iv, row.pin_tag),
          serial: row.serial,
        }));

        const pdfBuffer = await generateCardStylePDF({
          businessName: business_name || BUSINESS_NAME,
          network,
          networkConfig,
          value: denom,
          epins: epinsData,
          layout,
          pinsPerSheet: pins_per_sheet,
          requestId,
          generatedAt: new Date(),
        });

        const delivery = await resend.emails.send({
          from: `${BUSINESS_NAME} <${EMAIL_FROM}>`,
          to: recipientEmail,
          subject: `Your ${networkConfig.name} ePINs - ${formatMoney(denom)} × ${insertedCount}`,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
              <div style="background: ${networkConfig.primaryColor}; color: ${networkConfig.textOnPrimary}; padding: 25px; text-align: center; border-radius: 8px 8px 0 0;">
                <h1 style="margin: 0; font-size: 24px;">${networkConfig.name}</h1>
                <p style="margin: 5px 0 0; opacity: 0.9;">${networkConfig.tagline}</p>
              </div>
              <div style="padding: 25px; background: #f8f9fa; border-radius: 0 0 8px 8px;">
                <h2 style="color: #333; margin-top: 0;">Your ePINs are Ready! 🎉</h2>
                <p>Your recharge card PINs are attached as a PDF. Print them out for your customers!</p>
                
                <div style="background: white; border-radius: 8px; padding: 20px; margin: 20px 0; border: 1px solid #e0e0e0;">
                  <h3 style="margin-top: 0; color: #333;">Order Summary</h3>
                  <table style="width: 100%;">
                    <tr><td style="padding: 8px 0; color: #666;">Order ID:</td><td style="font-weight: bold;">${requestId}</td></tr>
                    <tr><td style="padding: 8px 0; color: #666;">Network:</td><td>${networkConfig.name}</td></tr>
                    <tr><td style="padding: 8px 0; color: #666;">Value:</td><td>${formatMoney(denom)} each</td></tr>
                    <tr><td style="padding: 8px 0; color: #666;">Quantity:</td><td>${insertedCount} cards</td></tr>
                    <tr><td style="padding: 8px 0; color: #666;">Total:</td><td style="font-weight: bold; color: ${networkConfig.primaryColor};">${formatMoney(finalAmount)}</td></tr>
                  </table>
                </div>
                
                <div style="background: #e8f5e9; border-radius: 8px; padding: 15px; margin: 20px 0;">
                  <h4 style="margin: 0 0 10px; color: #2e7d32;">Quick Usage Guide</h4>
                  <p style="margin: 5px 0;"><strong>To Load:</strong> Dial ${networkConfig.loadCode}</p>
                  <p style="margin: 5px 0;"><strong>Check Balance:</strong> Dial ${networkConfig.checkBalance}</p>
                  <p style="margin: 5px 0;"><strong>Customer Care:</strong> ${networkConfig.customerCare}</p>
                </div>
                
                <p style="color: #666; font-size: 14px; margin-top: 25px;">
                  Thank you for using ${BUSINESS_NAME}!
                </p>
              </div>
            </div>
          `,
          attachments: [
            {
              filename: `${networkConfig.shortName}_ePINs_${formatMoney(denom)}_x${insertedCount}.pdf`,
              content: pdfBuffer.toString('base64'),
              contentType: 'application/pdf',
            },
          ],
        });

        emailSent = Boolean(delivery?.data?.id && !delivery.error);
      } catch (emailErr) {
        console.error('Email error:');
      }
    }

    return res.json({
      success: true,
      msg: `Successfully purchased ${insertedCount} ePINs!`,
      emailed: emailSent,
      trx: {
        request_id: requestId,
        status: 'success',
        value: denom,
        quantity: insertedCount,
        amount_gross: amountGross,
        discount: totalDiscount,
        amount_charged: finalAmount,
      },
    });
  } catch (err) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch {
        client.release(true);
        client = null;
      }
    }
    if (reserved) return fulfillment.pending(res, reserved);
    return res
      .status(503)
      .json({ success: false, msg: 'Unable to confirm purchase. Check your history first.' });
  } finally {
    if (client) client.release();
  }
});

/**
 * GET /api/epins/transactions
 */
router.get('/transactions', async (req, res) => {
  try {
    if (!req.session?.user) {
      return res.status(401).json({ success: false, msg: 'Please log in' });
    }

    const uid = req.session.user.uid;
    const limit = Math.min(Math.max(parseInt(req.query.limit || '10', 10), 1), 100);
    const offset = Math.max(parseInt(req.query.offset || '0', 10), 0);

    const result = await pool.query(
      `
      SELECT request_id, status, amount, amount_charged, discount,
             product, service_id, provider, value, quantity, created_at
      FROM transactions WHERE uid = $1 AND type = 'epin'
      ORDER BY id DESC LIMIT $2 OFFSET $3
    `,
      [uid, limit, offset],
    );

    res.json({ success: true, transactions: result.rows, count: result.rows.length, offset });
  } catch (err) {
    console.error('Transactions error:');
    res.status(500).json({ success: false, msg: 'Failed to load transactions' });
  }
});

/**
 * GET /api/epins/request/:request_id
 */
router.get('/request/:request_id', async (req, res) => {
  try {
    if (!req.session?.user) {
      return res.status(401).json({ success: false, msg: 'Please log in' });
    }

    const uid = req.session.user.uid;
    const requestId = String(req.params.request_id || '').trim();

    if (!requestId) {
      return res.status(400).json({ success: false, msg: 'Request ID required' });
    }

    const headResult = await pool.query(
      `
      SELECT request_id, product, value, quantity, created_at, status, service_id
      FROM transactions WHERE uid = $1 AND type = 'epin' AND request_id = $2 LIMIT 1
    `,
      [uid, requestId],
    );

    if (!headResult.rows.length) {
      return res.status(404).json({ success: false, msg: 'Order not found' });
    }

    const vouchersResult = await pool.query(
      `
      SELECT id, serial, load_pin, check_balance
      FROM epin_vouchers WHERE uid = $1 AND request_id = $2 AND coalesce(service_type,'') <> 'exampin' ORDER BY id ASC
    `,
      [uid, requestId],
    );

    res.json({
      success: true,
      head: headResult.rows[0],
      vouchers: vouchersResult.rows.map((v) => ({
        id: v.id,
        serial: v.serial,
        pin_tail: '••••••••',
        load_pin: v.load_pin,
        check_balance: v.check_balance,
      })),
    });
  } catch (err) {
    console.error('Request error:');
    res.status(500).json({ success: false, msg: 'Failed to load order' });
  }
});

/**
 * POST /api/epins/reveal
 */
router.post('/reveal', async (req, res) => {
  try {
    if (!req.session?.user) {
      return res.status(401).json({ success: false, msg: 'Please log in' });
    }

    const uid = req.session.user.uid;
    const { voucher_id, pin } = req.body || {};

    if (!voucher_id || !isValidPin(pin)) {
      return res.status(400).json({ success: false, msg: 'Voucher ID and 4-digit PIN required' });
    }

    const userResult = await pool.query('SELECT pin FROM users WHERE uid = $1 AND NOT coalesce(is_locked,false)', [uid]);
    const pinValid = await bcrypt.compare(pin, userResult.rows[0]?.pin || '');

    if (!pinValid) {
      return res.status(400).json({ success: false, msg: 'Incorrect PIN' });
    }

    const voucherResult = await pool.query(
      `
      SELECT serial, load_pin, check_balance, pin_cipher, pin_iv, pin_tag
      FROM epin_vouchers v WHERE id = $1 AND uid = $2 AND coalesce(v.service_type,'') <> 'exampin' AND EXISTS (SELECT 1 FROM transactions t WHERE t.uid=v.uid AND t.request_id=v.request_id AND t.type='epin' AND lower(t.status) IN ('success','successful','completed','delivered')) LIMIT 1
    `,
      [Number(voucher_id), uid],
    );

    if (!voucherResult.rows.length) {
      return res.status(404).json({ success: false, msg: 'Voucher not found' });
    }

    const row = voucherResult.rows[0];
    const decryptedPin = decryptPin(row.pin_cipher, row.pin_iv, row.pin_tag);

    res.json({
      success: true,
      pin: decryptedPin,
      serial: row.serial,
      load_pin: row.load_pin,
      check_balance: row.check_balance,
    });
  } catch (err) {
    console.error('Reveal error:');
    res.status(500).json({ success: false, msg: 'Failed to reveal PIN' });
  }
});

/**
 * POST /api/epins/pdf
 */
router.post('/pdf', async (req, res) => {
  try {
    if (!req.session?.user) {
      return res.status(401).json({ success: false, msg: 'Please log in' });
    }

    const uid = req.session.user.uid;
    const { request_id, layout, per_sheet, pin, business_name } = req.body || {};

    if (!request_id || !isValidPin(pin)) {
      return res.status(400).json({ success: false, msg: 'Request ID and 4-digit PIN required' });
    }

    const userResult = await pool.query('SELECT pin FROM users WHERE uid = $1 AND NOT coalesce(is_locked,false)', [uid]);
    const pinValid = await bcrypt.compare(pin, userResult.rows[0]?.pin || '');

    if (!pinValid) {
      return res.status(400).json({ success: false, msg: 'Incorrect PIN' });
    }

    const headResult = await pool.query(
      `
      SELECT product, value, service_id, created_at
      FROM transactions WHERE uid = $1 AND request_id = $2 AND type = 'epin' AND lower(status) IN ('success','successful','completed','delivered') LIMIT 1
    `,
      [uid, request_id],
    );

    if (!headResult.rows.length) {
      return res.status(404).json({ success: false, msg: 'Order not found' });
    }

    const head = headResult.rows[0];
    const network = String(head.service_id || '').toLowerCase();
    const networkConfig = NETWORK_CONFIG[network] || NETWORK_CONFIG.mtn;

    const vouchersResult = await pool.query(
      `
      SELECT serial, pin_cipher, pin_iv, pin_tag
      FROM epin_vouchers WHERE uid = $1 AND request_id = $2 AND coalesce(service_type,'') <> 'exampin' ORDER BY id ASC
    `,
      [uid, request_id],
    );

    const epinsData = vouchersResult.rows.map((row) => ({
      pin: decryptPin(row.pin_cipher, row.pin_iv, row.pin_tag),
      serial: row.serial,
    }));

    const pdfBuffer = await generateCardStylePDF({
      businessName: business_name || BUSINESS_NAME,
      network,
      networkConfig,
      value: head.value,
      epins: epinsData,
      layout: layout || 'A4',
      pinsPerSheet: Math.max(1, Math.min(80, Number(per_sheet) || 40)),
      requestId: request_id,
      generatedAt: new Date(head.created_at),
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${networkConfig.shortName}_ePINs_${request_id}.pdf"`,
    );
    res.setHeader('Content-Length', pdfBuffer.length);
    res.send(pdfBuffer);
  } catch (err) {
    console.error('PDF error:');
    res.status(500).json({ success: false, msg: 'Failed to generate PDF' });
  }
});

/**
 * POST /api/epins/email
 */
router.post('/email', async (req, res) => {
  try {
    if (!req.session?.user) {
      return res.status(401).json({ success: false, msg: 'Please log in' });
    }

    if (!process.env.RESEND_API_KEY) {
      return res.status(500).json({ success: false, msg: 'Email service not configured' });
    }

    const uid = req.session.user.uid;
    const { request_id, layout, per_sheet, pin, to, business_name } = req.body || {};

    if (!request_id || !isValidPin(pin)) {
      return res.status(400).json({ success: false, msg: 'Request ID and 4-digit PIN required' });
    }

    const userResult = await pool.query('SELECT pin, email FROM users WHERE uid = $1 AND NOT coalesce(is_locked,false)', [uid]);
    const user = userResult.rows[0];
    const pinValid = await bcrypt.compare(pin, user?.pin || '');

    if (!pinValid) {
      return res.status(400).json({ success: false, msg: 'Incorrect PIN' });
    }

    const recipientEmail = String(user?.email || '').trim();
    if (to && String(to).trim().toLowerCase() !== recipientEmail.toLowerCase()) return res.status(400).json({success:false,msg:'Use your account email.'});
    if (!recipientEmail || !isValidEmail(recipientEmail)) {
      return res.status(400).json({ success: false, msg: 'Valid email address required' });
    }

    const headResult = await pool.query(
      `
      SELECT product, value, service_id, created_at, quantity
      FROM transactions WHERE uid = $1 AND request_id = $2 AND type = 'epin' AND lower(status) IN ('success','successful','completed','delivered') LIMIT 1
    `,
      [uid, request_id],
    );

    if (!headResult.rows.length) {
      return res.status(404).json({ success: false, msg: 'Order not found' });
    }

    const head = headResult.rows[0];
    const network = String(head.service_id || '').toLowerCase();
    const networkConfig = NETWORK_CONFIG[network] || NETWORK_CONFIG.mtn;

    const vouchersResult = await pool.query(
      `
      SELECT serial, pin_cipher, pin_iv, pin_tag
      FROM epin_vouchers WHERE uid = $1 AND request_id = $2 AND coalesce(service_type,'') <> 'exampin' ORDER BY id ASC
    `,
      [uid, request_id],
    );

    const epinsData = vouchersResult.rows.map((row) => ({
      pin: decryptPin(row.pin_cipher, row.pin_iv, row.pin_tag),
      serial: row.serial,
    }));

    const pdfBuffer = await generateCardStylePDF({
      businessName: business_name || BUSINESS_NAME,
      network,
      networkConfig,
      value: head.value,
      epins: epinsData,
      layout: layout || 'A4',
      pinsPerSheet: Math.max(1, Math.min(80, Number(per_sheet) || 40)),
      requestId: request_id,
      generatedAt: new Date(head.created_at),
    });

    const delivery = await resend.emails.send({
      from: `${BUSINESS_NAME} <${EMAIL_FROM}>`,
      to: recipientEmail,
      subject: `Your ${networkConfig.name} ePINs - ${formatMoney(head.value)} × ${head.quantity}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <div style="background: ${networkConfig.primaryColor}; color: ${networkConfig.textOnPrimary}; padding: 25px; text-align: center; border-radius: 8px 8px 0 0;">
            <h1 style="margin: 0;">${networkConfig.name} ePINs</h1>
            <p style="margin: 5px 0 0; opacity: 0.9;">${networkConfig.tagline}</p>
          </div>
          <div style="padding: 25px; background: #f8f9fa; border-radius: 0 0 8px 8px;">
            <p>Your recharge card PINs are attached as a PDF.</p>
            
            <div style="background: white; border-radius: 8px; padding: 15px; margin: 15px 0; border: 1px solid #ddd;">
              <p style="margin: 5px 0;"><strong>Order:</strong> ${request_id}</p>
              <p style="margin: 5px 0;"><strong>Value:</strong> ${formatMoney(head.value)} × ${head.quantity}</p>
              <p style="margin: 5px 0;"><strong>Date:</strong> ${formatDate(head.created_at)}</p>
            </div>
            
            <div style="background: #e8f5e9; border-radius: 8px; padding: 15px;">
              <p style="margin: 5px 0;"><strong>To Load:</strong> ${networkConfig.loadCode}</p>
              <p style="margin: 5px 0;"><strong>Balance:</strong> ${networkConfig.checkBalance}</p>
              <p style="margin: 5px 0;"><strong>Help:</strong> ${networkConfig.customerCare}</p>
            </div>
            
            <p style="color: #888; font-size: 12px; margin-top: 20px;">Thank you for using ${BUSINESS_NAME}!</p>
          </div>
        </div>
      `,
      attachments: [
        {
          filename: `${networkConfig.shortName}_ePINs_${formatMoney(head.value)}_x${head.quantity}.pdf`,
          content: pdfBuffer.toString('base64'),
          contentType: 'application/pdf',
        },
      ],
    });

    if (!delivery?.data?.id || delivery.error)
      return res.status(502).json({ success: false, msg: 'Email delivery not confirmed' });
    res.json({ success: true, msg: 'PDF accepted for email delivery' });
  } catch (err) {
    console.error('Email error:');
    res.status(500).json({ success: false, msg: 'Failed to send email' });
  }
});

router.readIssued = decryptPin;
module.exports = router;
