// server/jossyfey-refund.admin.js — Admin manual refund for Jossyfey data purchases
require('dotenv').config();
const express = require('express');
const { pool } = require('../db');
const { types } = require('pg');
const router = express.Router();

types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));



function requireAdmin(req, res, next) {
  if (!req.session?.admin || req.session.admin.role !== 'admin') {
    return res.status(401).json({ success: false, msg: 'Unauthorized' });
  }
  next();
}

// POST /api/admin/jossyfey/refund/:request_id
router.post('/refund/:request_id',requireAdmin,(_,res)=>res.status(409).json({msg:'Unverified refunds blocked. Open Operations → Transactions to log the provider case.'}));
module.exports = router;
