// /routes/transfer.js
// Transfer system — internal + QR + saved recipients + external (Phase 2)

const express = require('express');
const router  = express.Router();
const { pool } = require('../db');
const bcrypt   = require('bcrypt');
const crypto   = require('crypto');
const QRCode   = require('qrcode');

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────────────────────────────────────

const MIN_AMOUNT  = Number(process.env.TRANSFER_MIN          ?? 50);
const MAX_AMOUNT  = Number(process.env.TRANSFER_MAX          ?? 100000);

// External sites config
const EXTERNAL_SITES = [
  {
    key:       'wealth_trading',
    name:      'Wealth Trading',
    url:       process.env.WEALTH_TRADING_URL || 'https://wealth.iacafe.com.ng',
    api_key:   process.env.WEALTH_TRADING_API_KEY || '',
    icon:      'bi-graph-up-arrow',
    color:     '#059669',
    enabled:   !!process.env.WEALTH_TRADING_API_KEY&&/^https:\/\//i.test(process.env.WEALTH_TRADING_URL||'https://wealth.iacafe.com.ng')
  }
  // Add more sites here later
];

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

function generateRef(prefix = 'TRF') {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

async function calculateFee(amount) {
  const FEE_PERCENT=await require('../lib/rates').get(pool,'transfer.web.fee');
  const fee   = Number((amount * FEE_PERCENT / 100).toFixed(2));
  const total = Number((amount + fee).toFixed(2));
  return { feePercent: FEE_PERCENT, fee, total };
}

// ═════════════════════════════════════════════════════════════════════════════
// CONFIG
// ═════════════════════════════════════════════════════════════════════════════

router.get('/config',async(req,res)=>{
 const FEE_PERCENT=await require('../lib/rates').get(pool,'transfer.web.fee').catch(()=>null);
 if(FEE_PERCENT===null)return require('../lib/unavailable')(req,res);
  res.json({
    success: true,
    data: {
      fee_percent: FEE_PERCENT,
      min_amount:  MIN_AMOUNT,
      max_amount:  MAX_AMOUNT,
      note: FEE_PERCENT > 0
        ? `${FEE_PERCENT}% transfer fee applies.`
        : 'Free transfers — no fee charged.',
      external_sites: EXTERNAL_SITES.map(s => ({
        key:     s.key,
        name:    s.name,
        icon:    s.icon,
        color:   s.color,
        enabled: s.enabled
      }))
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// VERIFY RECIPIENT
// ═════════════════════════════════════════════════════════════════════════════

router.post('/verify', auth, async (req, res) => {
  try {
    const senderUid = req.session.user.uid;
    const { recipient } = req.body || {};

    if (!recipient || !String(recipient).trim()) {
      return res.status(400).json({
        success: false,
        msg: 'Enter recipient UID, email, or phone number'
      });
    }

    const q = String(recipient).trim();

    const { rows } = await pool.query(
      `SELECT uid, full_name, email, phone
       FROM users
       WHERE uid = $1 OR email = $1 OR phone = $1
       LIMIT 1`,
      [q]
    );

    if (!rows.length) {
      return res.status(404).json({
        success: false,
        msg: 'Recipient not found. Check the UID, email or phone.'
      });
    }

    const user = rows[0];

    if (user.uid === senderUid) {
      return res.status(400).json({
        success: false,
        msg: 'You cannot transfer to yourself.'
      });
    }

    // Mask for privacy
    const maskedEmail = user.email
      ? user.email.replace(/(.{2}).*(@.*)/, '$1***$2')
      : null;
    const maskedPhone = user.phone
      ? user.phone.replace(/(\d{4})\d+(\d{2})/, '$1****$2')
      : null;

    res.json({
      success: true,
      data: {
        uid:       user.uid,
        full_name: user.full_name,
        email:     maskedEmail,
        phone:     maskedPhone
      }
    });

  } catch (err) {
    console.error('[Transfer] Verify error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// SEND TRANSFER (Internal)
// ═════════════════════════════════════════════════════════════════════════════

router.post('/send', auth, async (req, res) => {
  try {
    const senderUid = req.session.user.uid;
    const { recipient_uid, amount, pin, note } = req.body || {};

    // Validate
    if (!recipient_uid) {
      return res.status(400).json({ success: false, msg: 'Recipient is required.' });
    }
    if (!pin || !/^\d{4}$/.test(String(pin).trim())) {
      return res.status(400).json({ success: false, msg: 'Enter your 4-digit PIN.' });
    }

    const amt = Number(amount);
    if (!/^\d+(?:\.\d{1,2})?$/.test(String(amount))||!Number.isFinite(amt) || amt < MIN_AMOUNT) {
      return res.status(400).json({
        success: false,
        msg: `Minimum is ₦${MIN_AMOUNT.toLocaleString()}`
      });
    }
    if (amt > MAX_AMOUNT) {
      return res.status(400).json({
        success: false,
        msg: `Maximum is ₦${MAX_AMOUNT.toLocaleString()}`
      });
    }
    if (String(recipient_uid).trim() === String(senderUid)) {
      return res.status(400).json({ success: false, msg: 'Cannot transfer to yourself.' });
    }

    const { feePercent, fee, total } = await calculateFee(amt);
    if(req.body.quoted_percent!==feePercent)return res.status(409).json({success:false,msg:'Transfer fee changed. Reload before continuing.'});
    if(typeof req.body.request_id!=='string'||!/^[-a-f0-9]{36}$/i.test(req.body.request_id))return res.status(400).json({success:false,msg:'Refresh to get a transfer reference'});
    const reference='TRF_'+crypto.createHash('sha256').update(senderUid+':'+req.body.request_id).digest('hex').slice(0,30);

    // Atomic transfer
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const locked=await client.query('SELECT uid FROM users WHERE uid IN ($1,$2) AND is_locked IS NOT TRUE ORDER BY uid FOR UPDATE',[senderUid,recipient_uid]);
      if(locked.rowCount!==2||(await client.query('SELECT 1 FROM transactions WHERE request_id=$1',[reference])).rowCount){await client.query('ROLLBACK');return res.status(409).json({success:false,msg:'Transfer already recorded or account unavailable. Check history.'});}
      // Lock sender
      const sRes = await client.query(
        'SELECT uid, full_name, balance, pin FROM users WHERE uid = $1 AND is_locked IS NOT TRUE FOR UPDATE',
        [senderUid]
      );
      if (!sRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, msg: 'Sender not found' });
      }
      const sender = sRes.rows[0];

      // Verify PIN
      if (!sender.pin) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          success: false,
          msg: 'No PIN set. Go to Profile to create one.'
        });
      }
      const pinOk = await bcrypt.compare(String(pin).trim(), sender.pin);
      if (!pinOk) {
        await client.query('ROLLBACK');
        return res.status(403).json({ success: false, msg: 'Incorrect PIN.' });
      }

      // Check balance
      const senderBal = Number(sender.balance || 0);
      if (senderBal < total) {
        await client.query('ROLLBACK');
        return res.status(402).json({
          success: false,
          msg: `Insufficient balance. Need ₦${total.toLocaleString()} but have ₦${senderBal.toLocaleString()}.`
        });
      }

      // Lock recipient
      const rRes = await client.query(
        'SELECT uid, full_name, balance FROM users WHERE uid = $1 FOR UPDATE',
        [recipient_uid]
      );
      if (!rRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, msg: 'Recipient not found' });
      }
      const recipient  = rRes.rows[0];
      const recipBal   = Number(recipient.balance || 0);

      // Calculate
      const senderBefore = senderBal;
      const senderAfter  = Number((senderBal - total).toFixed(2));
      const recipBefore  = recipBal;
      const recipAfter   = Number((recipBal + amt).toFixed(2));

      // Debit sender
      await client.query('UPDATE users SET balance = $1 WHERE uid = $2', [senderAfter, senderUid]);

      // Credit recipient
      await client.query('UPDATE users SET balance = $1 WHERE uid = $2', [recipAfter, recipient_uid]);

      // Log sender tx
      await client.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee,
          balance_before, balance_after,
          product, phone, transaction_ref, message, created_at)
         VALUES ($1,$2,'transfer_out','success',$3,$4,$5,$6,$7,$8,$9,$10,NOW())`,
        [
          reference, senderUid, amt, fee, senderBefore, senderAfter,
          `Transfer to ${recipient.full_name}`,
          recipient_uid, reference,
          note ? `To ${recipient.full_name}: ${note}` : `Sent ₦${amt.toLocaleString()} to ${recipient.full_name}`
        ]
      );

      // Log recipient tx
      await client.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee,
          balance_before, balance_after,
          product, phone, transaction_ref, message, created_at)
         VALUES ($1,$2,'transfer_in','success',$3,0,$4,$5,$6,$7,$8,$9,NOW())`,
        [
          `${reference}_IN`, recipient_uid, amt, recipBefore, recipAfter,
          `Transfer from ${sender.full_name}`,
          senderUid, reference,
          note ? `From ${sender.full_name}: ${note}` : `Received ₦${amt.toLocaleString()} from ${sender.full_name}`
        ]
      );

      await client.query('COMMIT');

      // Notification (non-blocking)
      try {
        await client.query(
          `INSERT INTO notifications (uid, title, body, created_at)
           VALUES ($1, $2, $3, NOW())`,
          [
            recipient_uid,
            '💰 Transfer Received!',
            `${sender.full_name} sent you ₦${amt.toLocaleString()}${note ? ' — "' + note + '"' : ''}. New balance: ₦${recipAfter.toLocaleString()}.`
          ]
        );
      } catch (e) { console.warn('[Transfer] Notif error:', e.message); }

      req.session.user.balance = senderAfter;

      return res.json({
        success: true,
        msg: `₦${amt.toLocaleString()} sent to ${recipient.full_name}!`,
        data: {
          reference,
          recipient_name: recipient.full_name,
          recipient_uid,
          amount: amt,
          fee, fee_percent: feePercent,
          total_deducted: total,
          balance_before: senderBefore,
          balance_after:  senderAfter,
          note: note || null,
          status: 'success'
        }
      });

    } catch (dbErr) {
      await client.query('ROLLBACK');
      throw dbErr;
    } finally {
      client.release();
    }

  } catch (err) {
    console.error('[Transfer] Send error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// SEND TO EXTERNAL SITE
// ═════════════════════════════════════════════════════════════════════════════

router.post('/send-external', auth, async (req, res) => {
  try {
    const senderUid = req.session.user.uid;
    const { site_key, account_id, amount, pin, note } = req.body || {};

    // Find site
    const site = EXTERNAL_SITES.find(s => s.key === site_key);
    if (!site) {
      return res.status(400).json({ success: false, msg: 'Unknown external site' });
    }
    if (!site.enabled || !site.api_key) {
      return res.status(503).json({
        success: false,
        msg: `${site.name} transfers are not available yet. Coming soon!`
      });
    }

    if (!account_id?.trim()) {
      return res.status(400).json({ success: false, msg: 'Enter recipient account ID' });
    }
    if (!pin || !/^\d{4}$/.test(String(pin).trim())) {
      return res.status(400).json({ success: false, msg: 'Enter your 4-digit PIN.' });
    }

    const amt = Number(amount);
    if (!/^\d+(?:\.\d{1,2})?$/.test(String(amount))||!Number.isFinite(amt) || amt < MIN_AMOUNT) {
      return res.status(400).json({ success: false, msg: `Minimum is ₦${MIN_AMOUNT}` });
    }
    if (amt > MAX_AMOUNT) {
      return res.status(400).json({ success: false, msg: `Maximum is ₦${MAX_AMOUNT.toLocaleString()}` });
    }

    const { feePercent, fee, total } = await calculateFee(amt);
    if(req.body.quoted_percent!==feePercent)return res.status(409).json({success:false,msg:'Transfer fee changed. Reload before continuing.'});
    if(typeof req.body.request_id!=='string'||!/^[-a-f0-9]{36}$/i.test(req.body.request_id))return res.status(400).json({success:false,msg:'Refresh for a reference'});
    const reference='EXT_'+crypto.createHash('sha256').update(senderUid+':'+req.body.request_id).digest('hex').slice(0,30);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Lock sender
      const sRes = await client.query(
        'SELECT uid, full_name, balance, pin FROM users WHERE uid = $1 AND is_locked IS NOT TRUE FOR UPDATE',
        [senderUid]
      );
      if (!sRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, msg: 'User not found' });
      }
      const sender = sRes.rows[0];

      // Verify PIN
      if (!sender.pin) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, msg: 'No PIN set.' });
      }
      const pinOk = await bcrypt.compare(String(pin).trim(), sender.pin);
      if (!pinOk) {
        await client.query('ROLLBACK');
        return res.status(403).json({ success: false, msg: 'Incorrect PIN.' });
      }

      // Check balance
      const bal = Number(sender.balance || 0);
      if (bal < total) {
        await client.query('ROLLBACK');
        return res.status(402).json({ success: false, msg: 'Insufficient balance.' });
      }

      const balBefore = bal;
      const balAfter  = Number((bal - total).toFixed(2));

      if((await client.query('SELECT 1 FROM transactions WHERE request_id=$1',[reference])).rowCount){await client.query('ROLLBACK');return res.status(409).json({success:false,msg:'Already submitted. Check transaction history.'});}
      // Debit sender
      await client.query('UPDATE users SET balance = $1 WHERE uid = $2', [balAfter, senderUid]);

      // Log transaction
      await client.query(
        `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee,
          balance_before, balance_after,
          product, phone, transaction_ref, message, created_at)
         VALUES ($1,$2,'transfer_external','processing',$3,$4,$5,$6,$7,$8,$9,$10,NOW())`,
        [
          reference, senderUid, amt, fee, balBefore, balAfter,
          `Transfer to ${site.name} (${account_id.trim()})`,
          account_id.trim(), reference,
          note ? `To ${site.name}: ${note}` : `Pending verification with ${site.name}`
        ]
      );

      await client.query('COMMIT');

      // Call external API
      let extResponse;
      try {
        const fetch=require('node-fetch');
        const r = await fetch(`${site.url}/api/external/receive`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${site.api_key}`,
            'X-Source': 'iacafe'
          },
          body: JSON.stringify({
            account_id: account_id.trim(),
            amount: amt,
            sender_name: sender.full_name,
            reference,
            note: note || ''
          }),
          redirect:'error',timeout:20000
        });
        extResponse = await r.json();

        if(!r.ok||r.status===202||extResponse.success!==true||extResponse.reference!==reference||!['completed','success'].includes(String(extResponse.status).toLowerCase())||Number(extResponse.amount)!==amt)throw Error('Unconfirmed');
        if(!(await client.query("UPDATE transactions SET status='success',message='Transfer confirmed' WHERE uid=$1 AND request_id=$2 AND status='processing'",[senderUid,reference])).rowCount)throw Error('Review');
      }catch{return res.status(202).json({success:false,status:'processing',reference,msg:'Funds reserved. Check history or contact support before retrying.'});}
      req.session.user.balance = balAfter;

      return res.json({
        success: true,
        msg: `₦${amt.toLocaleString()} sent to ${site.name} account ${account_id.trim()}!`,
        data: {
          reference,
          site_name: site.name,
          account_id: account_id.trim(),
          amount: amt, fee, fee_percent: feePercent,
          total_deducted: total,
          balance_before: balBefore,
          balance_after: balAfter,
          status: 'success'
        }
      });

    } catch (dbErr) {
      await client.query('ROLLBACK');
      throw dbErr;
    } finally {
      client.release();
    }

  } catch (err) {
    console.error('[Transfer] External error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// QR CODE — Generate for current user
// ═════════════════════════════════════════════════════════════════════════════

router.get('/qr', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;

    const { rows } = await pool.query(
      'SELECT uid, full_name FROM users WHERE uid = $1',
      [uid]
    );
    if (!rows.length) {
      return res.status(404).json({ success: false, msg: 'User not found' });
    }

    const user = rows[0];

    const qrData = JSON.stringify({
      type: 'iacafe_transfer',
      uid:  user.uid,
      name: user.full_name,
      ts:   Date.now()
    });

    const qrImage = await QRCode.toDataURL(qrData, {
      width:  300,
      margin: 2,
      color: {
        dark:  '#065f46',
        light: '#ffffff'
      }
    });

    res.json({
      success: true,
      data: {
        qr_image:  qrImage,
        uid:       user.uid,
        full_name: user.full_name
      }
    });

  } catch (err) {
    console.error('[Transfer] QR error:', err);
    res.status(500).json({ success: false, msg: 'Failed to generate QR code' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// SAVED RECIPIENTS — List
// ═════════════════════════════════════════════════════════════════════════════

router.get('/saved', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;

    const { rows } = await pool.query(
      `SELECT sr.id, sr.recipient_uid, sr.label, sr.created_at,
              u.full_name, u.email, u.phone
       FROM saved_recipients sr
       JOIN users u ON u.uid = sr.recipient_uid
       WHERE sr.uid = $1
       ORDER BY sr.created_at DESC`,
      [uid]
    );

    const data = rows.map(r => ({
      id:            r.id,
      recipient_uid: r.recipient_uid,
      full_name:     r.full_name,
      label:         r.label,
      email:         r.email ? r.email.replace(/(.{2}).*(@.*)/, '$1***$2') : null,
      phone:         r.phone ? r.phone.replace(/(\d{4})\d+(\d{2})/, '$1****$2') : null,
      created_at:    r.created_at
    }));

    res.json({ success: true, data });

  } catch (err) {
    console.error('[Transfer] Saved list error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// SAVED RECIPIENTS — Add
// ═════════════════════════════════════════════════════════════════════════════

router.post('/saved', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { recipient_uid, label } = req.body || {};

    if (!recipient_uid) {
      return res.status(400).json({ success: false, msg: 'recipient_uid required' });
    }
    if (recipient_uid === uid) {
      return res.status(400).json({ success: false, msg: 'Cannot save yourself' });
    }

    // Verify recipient exists
    const { rows: check } = await pool.query(
      'SELECT uid, full_name FROM users WHERE uid = $1',
      [recipient_uid]
    );
    if (!check.length) {
      return res.status(404).json({ success: false, msg: 'User not found' });
    }

    await pool.query(
      `INSERT INTO saved_recipients (uid, recipient_uid, label)
       VALUES ($1, $2, $3)
       ON CONFLICT (uid, recipient_uid) DO UPDATE SET label = $3`,
      [uid, recipient_uid, label || check[0].full_name]
    );

    res.json({
      success: true,
      msg: `${check[0].full_name} saved to frequent recipients`
    });

  } catch (err) {
    console.error('[Transfer] Save recipient error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// SAVED RECIPIENTS — Delete
// ═════════════════════════════════════════════════════════════════════════════

router.delete('/saved/:id', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const id  = req.params.id;

    await pool.query(
      'DELETE FROM saved_recipients WHERE id = $1 AND uid = $2',
      [id, uid]
    );

    res.json({ success: true, msg: 'Recipient removed' });

  } catch (err) {
    console.error('[Transfer] Delete saved error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// CONNECTED EXTERNAL ACCOUNTS — List
// ═════════════════════════════════════════════════════════════════════════════

router.get('/connected', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;

    const { rows } = await pool.query(
      `SELECT id, site_key, site_name, account_id, label, verified, created_at
       FROM connected_accounts
       WHERE uid = $1
       ORDER BY created_at DESC`,
      [uid]
    );

    res.json({ success: true, data: rows });

  } catch (err) {
    console.error('[Transfer] Connected list error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// CONNECTED EXTERNAL ACCOUNTS — Add
// ═════════════════════════════════════════════════════════════════════════════

router.post('/connected', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    const { site_key, account_id, label } = req.body || {};

    if (!site_key || !account_id) {
      return res.status(400).json({ success: false, msg: 'site_key and account_id required' });
    }

    const site = EXTERNAL_SITES.find(s => s.key === site_key);
    if (!site) {
      return res.status(400).json({ success: false, msg: 'Unknown site' });
    }

    await pool.query(
      `INSERT INTO connected_accounts (uid, site_key, site_name, account_id, label)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (uid, site_key, account_id)
       DO UPDATE SET label = COALESCE($5, connected_accounts.label)`,
      [uid, site_key, site.name, account_id.trim(), label || null]
    );

    res.json({ success: true, msg: `${site.name} account saved` });

  } catch (err) {
    console.error('[Transfer] Connect account error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// CONNECTED EXTERNAL ACCOUNTS — Delete
// ═════════════════════════════════════════════════════════════════════════════

router.delete('/connected/:id', auth, async (req, res) => {
  try {
    const uid = req.session.user.uid;
    await pool.query(
      'DELETE FROM connected_accounts WHERE id = $1 AND uid = $2',
      [req.params.id, uid]
    );
    res.json({ success: true, msg: 'Account removed' });
  } catch (err) {
    console.error('[Transfer] Delete connected error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// RECENT TRANSFERS
// ═════════════════════════════════════════════════════════════════════════════

router.get('/recent', auth, async (req, res) => {
  try {
    const uid   = req.session.user.uid;
    const limit = Math.min(parseInt(req.query.limit || '10', 10), 50);

    const { rows } = await pool.query(
      `SELECT id, request_id, type, status, amount, fee,
              balance_before, balance_after,
              product, phone AS counterpart,
              transaction_ref, message, created_at
       FROM transactions
       WHERE uid = $1
         AND type IN ('transfer_out', 'transfer_in', 'transfer_external')
       ORDER BY created_at DESC
       LIMIT $2`,
      [uid, limit]
    );

    res.json({ success: true, data: rows });

  } catch (err) {
    console.error('[Transfer] Recent error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

module.exports = router;
