
// routes/fund.js
const express = require('express');
const router = express.Router();
const fetch = require('node-fetch'); // npm i node-fetch@2
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../db');

// Auth middleware
function authMiddleware(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ status: false, message: 'Unauthorized' });
  next();
}

// Fee bump for provider percentage fees (decimal). Default +0.10% (0.001)
const EXTRA_PCT = Number(process.env.ASPFIY_FEE_BUMP || 0.001);

// 1) Fee meta for UI
router.get('/fee-meta', authMiddleware, async (_req, res) => {
  try {
    const pagaPct = (0.01 + EXTRA_PCT) * 100;
    const palmpayPct = (0.01 + EXTRA_PCT) * 100;
    const safehavenPct = (0.008 + EXTRA_PCT) * 100;
    
    res.json({
      status: true,
      bump: EXTRA_PCT,
      paga_pct: Number(pagaPct.toFixed(2)),
      palmpay_pct: Number(palmpayPct.toFixed(2)),
      safehaven_pct: Number(safehavenPct.toFixed(2))
    });
  } catch (e) {
    res.json({ status: false, message: 'Fee meta error' });
  }
});

// FIXED: Helper to extract VA fields from Aspfiy response
// Aspfiy returns: { status, message, data: { reference, account: { account_number, account_name, bank_name }, meta, webhook_url } }
function pickAspfiyVAFields(apiResp, fallbackBankName) {
  const d = apiResp?.data || apiResp || {};
  
  // Check if account is nested inside data.account (Aspfiy structure)
  const acc = d.account || d;
  
  return {
    account_number: acc.account_number || acc.accountNumber || d.account_number || d.accountNumber || null,
    account_name: acc.account_name || acc.accountName || d.account_name || d.accountName || null,
    bank_name: acc.bank_name || acc.bankName || d.bank_name || d.bankName || fallbackBankName || null,
    account_reference: d.reference || acc.reference || d.account_reference || null,
  };
}

// 2) Get all existing VAs (Paga + PalmPay only)
router.get('/get-va', authMiddleware, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { rows } = await pool.query(
      `SELECT account_number, account_name, bank_name, account_reference 
       FROM virtual_accounts 
       WHERE uid=$1 AND bank_name IN ('Paga', 'PalmPay') 
       ORDER BY bank_name ASC`,
      [uid]
    );
    res.json({ status: true, accounts: rows || [] });
  } catch (err) {
    console.error('Get VA error:', err);
    res.json({ status: false, accounts: [] });
  }
});

// 3) Paga VA — via Aspfiy API
router.post('/paga', authMiddleware, async (req, res) => {
  try {
    const uid = req.session.user.uid;

    // Check if exists
    const existing = await pool.query(
      'SELECT account_number, account_name, bank_name, account_reference FROM virtual_accounts WHERE uid=$1 AND bank_name=$2 LIMIT 1',
      [uid, 'Paga']
    );
    if (existing.rows.length > 0) {
      return res.json({ status: true, account: existing.rows[0], message: 'Paga virtual account already exists' });
    }

    // Read from DB
    const u = await pool.query('SELECT full_name, email, phone FROM users WHERE uid=$1', [uid]);
    if (!u.rows.length) return res.status(400).json({ status: false, message: 'User not found' });
    
    const full_name = (u.rows[0].full_name || '').trim();
    const email = (u.rows[0].email || '').trim();
    const phone = (u.rows[0].phone || '').trim();
    
    if (!full_name || !email || !phone) {
      return res.status(400).json({ status: false, message: 'Missing user info in profile (name, email, phone)' });
    }

    // Split full_name into firstName and lastName
    const nameParts = full_name.split(' ').filter(Boolean);
    const firstName = nameParts[0] || '';
    const lastName = nameParts.slice(1).join(' ') || firstName;

    // Generate unique reference
    const reference = `paga_${uid}_${Date.now()}`;

    // Call Aspfiy Reserve Paga API
    const resp = await fetch('https://api-v1.aspfiy.com/reserve-paga/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.ASPFIY_API_KEY}`
      },
      body: JSON.stringify({
        email,
        reference,
        firstName,
        lastName,
        webhookUrl: process.env.ASPFIY_WEBHOOK_URL,
        phone
      })
    });
    
    const data = await resp.json();
    console.log('Aspfiy Paga response:', JSON.stringify(data, null, 2));
    
    if (!data?.status && !data?.success) {
      return res.status(400).json({ status: false, message: data?.message || data?.error || 'Paga API error' });
    }

    const va = pickAspfiyVAFields(data, 'Paga');
    console.log('Extracted Paga VA:', va);
    
    if (!va.account_number || !va.account_name) {
      return res.status(400).json({ status: false, message: 'Invalid Paga response - missing account details' });
    }

    const ref = va.account_reference || reference;
    await pool.query(
      'INSERT INTO virtual_accounts (uid, account_number, account_name, bank_name, account_reference) VALUES ($1,$2,$3,$4,$5)',
      [uid, va.account_number, va.account_name, 'Paga', ref]
    );

    res.json({
      status: true,
      account: {
        uid,
        account_number: va.account_number,
        account_name: va.account_name,
        bank_name: 'Paga',
        account_reference: ref
      },
      message: 'Paga virtual account generated successfully'
    });
  } catch (err) {
    console.error('Paga VA error:', err);
    res.status(500).json({ status: false, message: 'Server error' });
  }
});

// 4) PalmPay VA — via Aspfiy API
router.post('/palmpay', authMiddleware, async (req, res) => {
  try {
    const uid = req.session.user.uid;

    // Check if exists
    const existing = await pool.query(
      'SELECT account_number, account_name, bank_name, account_reference FROM virtual_accounts WHERE uid=$1 AND bank_name=$2 LIMIT 1',
      [uid, 'PalmPay']
    );
    if (existing.rows.length > 0) {
      return res.json({ status: true, account: existing.rows[0], message: 'PalmPay virtual account already exists' });
    }

    // Read from DB
    const u = await pool.query('SELECT full_name, email, phone FROM users WHERE uid=$1', [uid]);
    if (!u.rows.length) return res.status(400).json({ status: false, message: 'User not found' });
    
    const full_name = (u.rows[0].full_name || '').trim();
    const email = (u.rows[0].email || '').trim();
    const phone = (u.rows[0].phone || '').trim();
    
    if (!full_name || !email || !phone) {
      return res.status(400).json({ status: false, message: 'Missing user info in profile (name, email, phone)' });
    }

    // Split full_name into firstName and lastName
    const nameParts = full_name.split(' ').filter(Boolean);
    const firstName = nameParts[0] || '';
    const lastName = nameParts.slice(1).join(' ') || firstName;

    // Generate unique reference
    const reference = `pp_${uid}_${Date.now()}`;

    // Call Aspfiy Reserve PalmPay API
    const resp = await fetch('https://api-v1.aspfiy.com/reserve-palmpay/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.ASPFIY_API_KEY}`
      },
      body: JSON.stringify({
        email,
        reference,
        firstName,
        lastName,
        webhookUrl: process.env.ASPFIY_WEBHOOK_URL,
        phone
      })
    });
    
    const data = await resp.json();
    console.log('Aspfiy PalmPay response:', JSON.stringify(data, null, 2));
    
    if (!data?.status && !data?.success) {
      return res.status(400).json({ status: false, message: data?.message || data?.error || 'PalmPay API error' });
    }

    const va = pickAspfiyVAFields(data, 'PalmPay');
    console.log('Extracted PalmPay VA:', va);
    
    if (!va.account_number || !va.account_name) {
      return res.status(400).json({ status: false, message: 'Invalid PalmPay response - missing account details' });
    }

    const ref = va.account_reference || reference;
    await pool.query(
      'INSERT INTO virtual_accounts (uid, account_number, account_name, bank_name, account_reference) VALUES ($1,$2,$3,$4,$5)',
      [uid, va.account_number, va.account_name, 'PalmPay', ref]
    );

    res.json({
      status: true,
      account: {
        uid,
        account_number: va.account_number,
        account_name: va.account_name,
        bank_name: 'PalmPay',
        account_reference: ref
      },
      message: 'PalmPay virtual account generated successfully'
    });
  } catch (err) {
    console.error('PalmPay VA error:', err);
    res.status(500).json({ status: false, message: 'Server error' });
  }
});

// 5) SafeHaven Dynamic Account — via Aspfiy API (one-time use, requires amount)
router.post('/safehaven', authMiddleware, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { amount } = req.body;

    // Validate amount
    if (!amount || isNaN(amount) || Number(amount) < 100) {
      return res.status(400).json({ status: false, message: 'Please enter a valid amount (minimum ₦100)' });
    }

    // Read from DB
    const u = await pool.query('SELECT full_name, email, phone FROM users WHERE uid=$1', [uid]);
    if (!u.rows.length) return res.status(400).json({ status: false, message: 'User not found' });
    
    const full_name = (u.rows[0].full_name || '').trim();
    const email = (u.rows[0].email || '').trim();
    const phone = (u.rows[0].phone || '').trim();
    
    if (!full_name || !email || !phone) {
      return res.status(400).json({ status: false, message: 'Missing user info in profile (name, email, phone)' });
    }

    // Split full_name into firstName and lastName
    const nameParts = full_name.split(' ').filter(Boolean);
    const firstName = nameParts[0] || '';
    const lastName = nameParts.slice(1).join(' ') || firstName;

    // Generate unique reference
    const reference = `sh_${uid}_${Date.now()}`;

    // Call Aspfiy Dynamic Account API
    const resp = await fetch('https://api-v1.aspfiy.com/reserve-dynamic-account/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.ASPFIY_API_KEY}`
      },
      body: JSON.stringify({
        reference,
        phone,
        email,
        lastName,
        firstName,
        webhookUrl: process.env.ASPFIY_WEBHOOK_URL,
        amount: String(amount)
      })
    });
    
    const data = await resp.json();
    console.log('Aspfiy SafeHaven response:', JSON.stringify(data, null, 2));
    
    if (!data?.status && !data?.success) {
      return res.status(400).json({ status: false, message: data?.message || data?.error || 'SafeHaven API error' });
    }

    const va = pickAspfiyVAFields(data, 'SafeHaven');
    console.log('Extracted SafeHaven VA:', va);
    
    if (!va.account_number || !va.account_name) {
      return res.status(400).json({ status: false, message: 'Invalid SafeHaven response - missing account details' });
    }

    // Log dynamic accounts for tracking (don't save as permanent)
    await pool.query(
      `INSERT INTO dynamic_accounts (uid, account_number, account_name, bank_name, account_reference, amount, created_at, status) 
       VALUES ($1,$2,$3,$4,$5,$6,NOW(),'pending')`,
      [uid, va.account_number, va.account_name, va.bank_name || 'SafeHaven', reference, Number(amount)]
    );

    res.json({
      status: true,
      account: {
        uid,
        account_number: va.account_number,
        account_name: va.account_name,
        bank_name: va.bank_name || 'SafeHaven',
        account_reference: reference,
        amount: Number(amount),
        expires_in: '30 minutes',
        is_onetime: true
      },
      message: `One-time account generated for ₦${Number(amount).toLocaleString()}. Pay exact amount within 30 minutes.`
    });
  } catch (err) {
    console.error('SafeHaven VA error:', err);
    res.status(500).json({ status: false, message: 'Server error' });
  }
});

module.exports = router;
