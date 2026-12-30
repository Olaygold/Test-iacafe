// server/tokens.admin.js
const express = require('express');
const { pool } = require('../db');
const { getVtuToken, refreshVtuToken } = require('./token.service');
const router = express.Router();

function requireAdmin(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// Status (masked)
router.get('/vtu', requireAdmin, async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT provider, left(token, 4) || repeat('*', greatest(length(token)-4, 0)) AS token_masked,
              expires_at, updated_at
         FROM public.provider_tokens
        WHERE provider='VTU'`
    );
    res.json({ success: true, data: rows[0] || null });
  } catch (e) {
    res.status(500).json({ success: false, msg: e.message });
  }
});

// Force refresh now
router.post('/vtu/refresh', requireAdmin, async (_req, res) => {
  try {
    const token = await refreshVtuToken();
    const { rows } = await pool.query(
      `SELECT provider, expires_at, updated_at FROM public.provider_tokens WHERE provider='VTU'`
    );
    res.json({
      success: true,
      token_preview: token.slice(0, 4) + '***',
      status: rows[0] || null
    });
  } catch (e) {
    res.status(500).json({ success: false, msg: e.message });
  }
});

module.exports = router;
