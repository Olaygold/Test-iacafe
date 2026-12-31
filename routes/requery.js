// routes/requery.js  (polls airtime/betting/electricity/tv/data/epins for provider=vtu)
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
router.post('/manual', async (req, res) => {
  try {
    const uid = req.api?.uid || req.user?.uid || req.session?.user?.uid;
    const { request_id } = req.body || {};
    if (!uid) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!request_id) return res.status(400).json({ success: false, message: 'request_id required' });

    const row = (
      await pool.query(
        'SELECT request_id,status,type,amount,created_at FROM transactions WHERE uid=$1 AND request_id=$2 LIMIT 1',
        [uid, request_id],
      )
    ).rows[0];
    const queued = row && (await require('../server/dispatch/intake').wake(request_id, uid));
    const result = {
      ok: !!row,
      tx: row,
      msg: row ? (queued ? 'Check requested' : 'Current order status') : 'Order not found',
    };
    if (!result?.ok) {
      return res.status(400).json({ success: false, message: result?.msg || 'Failed' });
    }

    // You can make this shape mimic VTU's if you want; for now keep simple
    return res.json({
      success: true,
      message: result.msg,
      tx: result.tx,
    });
  } catch (e) {
    console.error('manual requery error', e);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

module.exports = router;
