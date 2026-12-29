// routes/forgot.js
const express = require('express');
const { admin } = require('../fire');
const transporter = require('../mailer');
const router = express.Router();

router.post('/', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) throw new Error('Email required');

    const link = await admin.auth().generatePasswordResetLink(email);

    const html = `
      <h2>IA Café VTU – Password Reset</h2>
      <p>Click the link below to reset your password (expires in 1 hour).</p>
      <p><a href="${link}" style="background:#7e22ce;color:#fff;padding:8px 16px;border-radius:6px;text-decoration:none;">Reset Password</a></p>
      <p>If you did not request this, please ignore this email.</p>
    `;

    await transporter.sendMail({
      to: email,
      from: process.env.MAIL_FROM,
      subject: 'IA Café – Reset your password',
      html
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Forgot error:', err);
    res.status(400).json({ ok: false, error: err.message });
  }
});

module.exports = router;
