/* routes/spin.js */
const express = require('express');
const router = express.Router();
const { pool } = require('../db');

/**
 * WHEEL SEGMENTS - amounts and weights (weights determine probability)
 * Larger amounts should be rarer -> give them smaller weights.
 * Adjust weights to tune odds. Sum of weights can be any positive number.
 */
const WHEEL_SEGMENTS = [
  { amount: 10, weight: 30 },
  { amount: 20, weight: 25 },
  { amount: 50, weight: 18 },
  { amount: 100, weight: 10 },
  { amount: 200, weight: 2 },
  { amount: 500, weight: 0.1 }, // rare
  { amount: 1500, weight: 0 }, // Not available at this weight.
].filter((segment) => segment.weight > 0);

// Helper: pick weighted index
function pickWeightedIndex(segments) {
  const total = segments.reduce((s, x) => s + x.weight, 0);
  let r = (require('node:crypto').randomInt(1000000) / 1000000) * total;
  for (let i = 0; i < segments.length; i++) {
    r -= segments[i].weight;
    if (r <= 0) return i;
  }
  return segments.length - 1;
}

// Ensure spin columns exist (safe to call multiple times)
// Provisioned by migrations/002_platform.sql.

/* -----------------------------------
   GET /spin/status
   - Returns spin chances, recent wins, wheel segments for frontend
------------------------------------ */
router.get('/status', async (req, res) => {
  try {
    if (!req.session || !req.session.user)
      return res.status(401).json({ success: false, msg: 'Unauthorized' });
    const uid = req.session.user.uid;


    // Read user chances + balance
    const userQ = await pool.query('SELECT spin_chances, balance FROM users WHERE uid=$1', [uid]);
    if (!userQ.rows[0]) return res.status(404).json({ success: false, msg: 'User not found' });

    const chances = Number(userQ.rows[0].spin_chances || 0);

    // Recent wins (type spinwin)
    const txQ = await pool.query(
      `SELECT amount, status, created_at
       FROM transactions
       WHERE uid=$1 AND type='spinwin'
       ORDER BY created_at DESC
       LIMIT 10`,
      [uid],
    );

    res.json({
      success: true,
      unitPrice: await require('../lib/rates').get(pool, 'spin.web.chance'),
      chances,
      recent_wins: txQ.rows.map((r) => ({
        amount: Number(r.amount),
        status: r.status,
        created_at: r.created_at,
      })),
      wheel: {
        segments: WHEEL_SEGMENTS.map((s) => s.amount),
        weights: WHEEL_SEGMENTS.map((s) => s.weight),
      },
      message: 'OK',
    });
  } catch (err) {
    console.error('Spin status error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* -----------------------------------
   POST /spin/spin
   - Consumes 1 chance
   - Picks prize server-side (weighted)
   - Credits user immediately
   - Logs transaction type='spinwin'
------------------------------------ */
router.post('/spin', async (req, res) => {
  const client = await pool.connect();
  try {
    if (!req.session || !req.session.user) {
      client.release();
      return res.status(401).json({ success: false, msg: 'Unauthorized' });
    }
    const uid = req.session.user.uid;

    await client.query('BEGIN');

    // Lock user row for safety
    const ures = await client.query(
      'SELECT balance, spin_chances FROM users WHERE uid=$1 FOR UPDATE',
      [uid],
    );
    if (!ures.rows[0]) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(404).json({ success: false, msg: 'User not found' });
    }

    let chances = Number(ures.rows[0].spin_chances || 0);
    const balanceBefore = Number(ures.rows[0].balance || 0);

    if (chances <= 0) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(400).json({ success: false, msg: 'no_chances_left' });
    }

    const ref = req.body?.requestId;
    if (
      !/^[-a-f0-9]{36}$/i.test(ref || '') ||
      (await client.query('SELECT 1 FROM transactions WHERE request_id=$1', ['spin_' + ref]))
        .rowCount
    ) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(409).json({ success: false, msg: 'Refresh to check your previous spin.' });
    }
    // Pick weighted index and prize
    const index = pickWeightedIndex(WHEEL_SEGMENTS);
    const prize = WHEEL_SEGMENTS[index].amount;

    // Consume chance and add prize to balance
    chances -= 1;
    const balanceAfter = balanceBefore + prize;

    await client.query('UPDATE users SET spin_chances=$1, balance=$2 WHERE uid=$3', [
      chances,
      balanceAfter,
      uid,
    ]);

    // Insert transaction record (type spinwin)
    await client.query(
      `INSERT INTO transactions
         (request_id, uid, type, status, amount, fee, balance_before, balance_after,
          customer_id, service_id, reference, order_id, message, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())`,
      [
        'spin_' + ref,
        uid,
        'spinwin',
        'success',
        prize,
        0,
        balanceBefore,
        balanceAfter,
        null,
        null,
        null,
        null,
        JSON.stringify({ reason: 'Spin & Win prize' }),
      ],
    );

    await client.query('COMMIT');
    client.release();

    // Return prize and index so frontend animates correctly
    res.json({
      success: true,
      prize,
      segmentIndex: index,
      chances_left: chances,
      msg: `You won ₦${prize.toLocaleString()}!`,
    });
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    client.release();
    console.error('Spin spin error:', err);
    res.status(500).json({ success: false, msg: 'Server error' });
  }
});

/* -----------------------------------
   POST /spin/buy
   - Purchase 1 spin chance for ₦50
------------------------------------ */
router.post('/buy', async (req, res) => {
  const uid = req.session?.user?.uid;
  if (!uid) return res.sendStatus(401);
  const { quantity, requestId, unitPrice, pin } = req.body || {};
  if (
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > 10 ||
    !/^[-a-f0-9]{36}$/i.test(requestId || '')
  )
    return res
      .status(400)
      .json({ success: false, msg: 'Select 1–10 chances and refresh your quote.' });
  const ref =
    'SPIN_' +
    require('crypto')
      .createHash('sha256')
      .update(uid + ':' + requestId)
      .digest('hex')
      .slice(0, 32);
  try {
    const outcome = await require('../lib/settle').atomic(pool, async (c) => {
      const user = (
        await c.query(
          'SELECT balance,pin,spin_chances FROM users WHERE uid=$1 AND is_locked IS NOT TRUE FOR UPDATE',
          [uid],
        )
      ).rows[0];
      if (
        !user?.pin ||
        typeof pin !== 'string' ||
        !/^\d{4}$/.test(pin) ||
        !(await require('bcrypt').compare(pin, user.pin))
      )
        return [403, 'Invalid PIN'];
      if ((await c.query('SELECT 1 FROM transactions WHERE request_id=$1', [ref])).rowCount)
        return [409, 'Already processed. Check history.'];
      const rate = await require('../lib/rates').get(c, 'spin.web.chance');
      if (!rate || rate !== unitPrice) return [409, 'Price changed. Refresh the page.'];
      const price = Number((rate * quantity).toFixed(2));
      if (Number(user.balance) < price) return [402, 'Insufficient balance'];
      const { balance, spin_chances } = (
        await c.query(
          'UPDATE users SET balance=balance-$1,spin_chances=coalesce(spin_chances,0)+$2 WHERE uid=$3 RETURNING balance,spin_chances',
          [price, quantity, uid],
        )
      ).rows[0];
      await c.query(
        "INSERT INTO transactions(request_id,uid,type,status,amount,fee,balance_before,balance_after,message,created_at) VALUES($1,$2,'buy_spin','success',$3,0,$4,$5,$6,now())",
        [ref, uid, price, user.balance, balance, `Purchased ${quantity} spin chances`],
      );
      return [200, { success: true, chances: spin_chances, balance, requestId: ref }];
    });
    const [status, result] = outcome;
    res.status(status).json(status === 200 ? result : { success: false, msg: result });
  } catch {
    res.status(503).json({ success: false, msg: 'Check transaction history before retrying.' });
  }
});
module.exports = router;
